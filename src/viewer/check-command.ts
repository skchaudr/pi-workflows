import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { builtinWorkflowCatalog } from "../builtins/catalog.js";
import { errorMessage } from "../workflows/errors.js";
import {
  inspectWorkflow,
  renderInspectionMermaid,
  runWorkflowProbe,
  type InspectionFinding,
  type WorkflowApprovalExceptions,
  type WorkflowInspection,
} from "../workflows/inspect.js";
import { discoverWorkflows, resolveWorkflowRef } from "../workflows/loader.js";
import { readWorkflowRun, type LoadedWorkflowRun } from "../workflows/store.js";
import type { StartCommandIo } from "./start-command.js";

const CHECK_USAGE = `Usage:
  pi-workflows check [workflow file or name] [--all] [--cwd <dir>] [--json] [--paths] [--mermaid]
                     [--strict] [--max-gates <n>] [--max-loops <n>] [--no-manual-effects]
                     [--run <n1,n2,...>] [--input <json>] [--outputs <json>] [--from-run <runId>]
                     [--max-paths <n>]`;

export type ParsedCheckArgs = {
  workflowRef?: string;
  all: boolean;
  cwd: string;
  json: boolean;
  paths: boolean;
  mermaid: boolean;
  strict: boolean;
  maxGates?: number;
  maxLoops?: number;
  noManualEffects: boolean;
  runNodes?: string[];
  input?: unknown;
  outputs?: Record<string, unknown>;
  fromRun?: string;
  maxPaths?: number;
};

export type CheckCommandDeps = {
  resolve?: typeof resolveWorkflowRef;
  discover?: typeof discoverWorkflows;
  prompt?: (question: string) => Promise<string>;
  isTty?: boolean;
  loadApprovals?: (
    workflowName: string,
    searchDirs: string[],
  ) => WorkflowApprovalExceptions | undefined;
  loadRun?: (runId: string) => LoadedWorkflowRun | null;
};

export function parseCheckArgs(argv: string[]): ParsedCheckArgs {
  let workflowRef: string | undefined;
  let all = false;
  let cwd: string | undefined;
  let json = false;
  let paths = false;
  let mermaid = false;
  let strict = false;
  let maxGates: number | undefined;
  let maxLoops: number | undefined;
  let noManualEffects = false;
  let runNodes: string[] | undefined;
  let input: unknown;
  let hasInput = false;
  let outputs: Record<string, unknown> | undefined;
  let fromRun: string | undefined;
  let maxPaths: number | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--json") {
      json = true;
    } else if (arg === "--all") {
      all = true;
    } else if (arg === "--paths") {
      paths = true;
    } else if (arg === "--mermaid") {
      mermaid = true;
    } else if (arg === "--strict") {
      strict = true;
    } else if (arg === "--no-manual-effects") {
      noManualEffects = true;
    } else if (arg === "--cwd") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) throw new Error(`Missing value for --cwd\n${CHECK_USAGE}`);
      cwd = val;
    } else if (arg === "--max-gates") {
      const val = argv[++i];
      if (val === undefined || !/^\d+$/.test(val)) {
        throw new Error(`--max-gates requires a non-negative integer\n${CHECK_USAGE}`);
      }
      maxGates = Number(val);
    } else if (arg === "--max-loops") {
      const val = argv[++i];
      if (val === undefined || !/^\d+$/.test(val)) {
        throw new Error(`--max-loops requires a non-negative integer\n${CHECK_USAGE}`);
      }
      maxLoops = Number(val);
    } else if (arg === "--max-paths") {
      const val = argv[++i];
      if (val === undefined || !/^\d+$/.test(val) || Number(val) < 1) {
        throw new Error(`--max-paths requires a positive integer\n${CHECK_USAGE}`);
      }
      maxPaths = Number(val);
    } else if (arg === "--run") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error(`--run requires a comma-separated list of node ids\n${CHECK_USAGE}`);
      }
      runNodes = val
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (runNodes.length === 0) {
        throw new Error(`--run requires at least one node id\n${CHECK_USAGE}`);
      }
    } else if (arg === "--input") {
      const val = argv[++i];
      if (val === undefined) throw new Error(`Missing JSON value for --input\n${CHECK_USAGE}`);
      try {
        input = JSON.parse(val);
        hasInput = true;
      } catch (err) {
        throw new Error(`Invalid JSON for --input: ${errorMessage(err)}\n${CHECK_USAGE}`);
      }
    } else if (arg === "--outputs") {
      const val = argv[++i];
      if (val === undefined) throw new Error(`Missing JSON value for --outputs\n${CHECK_USAGE}`);
      let parsedOutputs: unknown;
      try {
        parsedOutputs = JSON.parse(val);
      } catch (err) {
        throw new Error(`Invalid JSON for --outputs: ${errorMessage(err)}\n${CHECK_USAGE}`);
      }
      if (!parsedOutputs || typeof parsedOutputs !== "object" || Array.isArray(parsedOutputs)) {
        throw new Error(`--outputs must be a JSON object mapping nodeId -> output\n${CHECK_USAGE}`);
      }
      outputs = parsedOutputs as Record<string, unknown>;
    } else if (arg === "--from-run") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error(`Missing run id for --from-run\n${CHECK_USAGE}`);
      }
      fromRun = val;
    } else if (arg === "--help" || arg === "-h") {
      throw new Error(CHECK_USAGE);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}\n${CHECK_USAGE}`);
    } else {
      if (workflowRef !== undefined) {
        throw new Error(`Unexpected argument: ${arg}\n${CHECK_USAGE}`);
      }
      workflowRef = arg;
    }
  }

  return {
    ...(workflowRef === undefined ? {} : { workflowRef }),
    all,
    cwd: path.resolve(cwd ?? process.cwd()),
    json,
    paths,
    mermaid,
    strict,
    ...(maxGates === undefined ? {} : { maxGates }),
    ...(maxLoops === undefined ? {} : { maxLoops }),
    noManualEffects,
    ...(runNodes === undefined ? {} : { runNodes }),
    ...(hasInput ? { input } : {}),
    ...(outputs === undefined ? {} : { outputs }),
    ...(fromRun === undefined ? {} : { fromRun }),
    ...(maxPaths === undefined ? {} : { maxPaths }),
  };
}

async function defaultPrompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function loadCommittedApprovals(
  workflowName: string,
  searchDirs: string[],
): WorkflowApprovalExceptions | undefined {
  for (const dir of searchDirs) {
    const candidate = path.join(dir, ".pi", "workflow-approvals.json");
    if (!fs.existsSync(candidate)) continue;

    // Exceptions must be committed in git so an agent cannot self-approve by editing locally.
    let committedClean = false;
    try {
      const tracked = execFileSync("git", ["ls-files", "--error-unmatch", candidate], {
        cwd: dir,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      }).trim();
      const dirty = execFileSync("git", ["status", "--porcelain", "--", candidate], {
        cwd: dir,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      }).trim();
      committedClean = tracked.length > 0 && dirty.length === 0;
    } catch {
      committedClean = false;
    }

    if (!committedClean) {
      return {
        allowFindings: [],
        sourcePath: candidate,
        uncommittedWarning: `Ignoring uncommitted or untracked approval file (${candidate}) — exceptions must be committed in git.`,
      };
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as {
        workflows?: Record<string, { allowFindings?: unknown; reason?: unknown }>;
      };
      const entry = parsed.workflows?.[workflowName];
      if (!entry || !Array.isArray(entry.allowFindings)) return undefined;
      return {
        allowFindings: entry.allowFindings.filter((v): v is string => typeof v === "string"),
        ...(typeof entry.reason === "string" ? { reason: entry.reason } : {}),
        sourcePath: candidate,
      };
    } catch (err) {
      return {
        allowFindings: [],
        sourcePath: candidate,
        uncommittedWarning: `Invalid JSON in ${candidate}: ${errorMessage(err)}`,
      };
    }
  }
  return undefined;
}

async function checkSingleRef(
  ref: string,
  parsed: ParsedCheckArgs,
  resolve: typeof resolveWorkflowRef,
  loadApprovals: (
    workflowName: string,
    searchDirs: string[],
  ) => WorkflowApprovalExceptions | undefined,
  loadRun: (runId: string) => LoadedWorkflowRun | null,
): Promise<WorkflowInspection> {
  const resolved = await resolve(ref, { cwd: parsed.cwd }, builtinWorkflowCatalog);
  const hasInput = Object.hasOwn(parsed, "input");
  const shouldProbe =
    parsed.runNodes !== undefined ||
    hasInput ||
    parsed.outputs !== undefined ||
    parsed.fromRun !== undefined;

  let probe: Awaited<ReturnType<typeof runWorkflowProbe>> | undefined;
  if (shouldProbe) {
    let seededInput = parsed.input;
    let hasSeededInput = hasInput;
    let seededOutputs: Record<string, unknown> = {};
    let seededResults: LoadedWorkflowRun["state"]["results"] | undefined;

    if (parsed.fromRun !== undefined) {
      const prior = loadRun(parsed.fromRun);
      if (!prior) {
        throw new Error(`Run "${parsed.fromRun}" not found in local workflow state.`);
      }
      if (!hasSeededInput && prior.state.input !== undefined) {
        seededInput = prior.state.input;
        hasSeededInput = true;
      }
      seededOutputs = { ...prior.state.outputs };
      seededResults = { ...prior.state.results };
    }

    if (parsed.outputs) {
      seededOutputs = { ...seededOutputs, ...parsed.outputs };
    }

    probe = await runWorkflowProbe(resolved.definition, {
      nodeIds: parsed.runNodes ?? [],
      ...(hasSeededInput ? { input: seededInput } : {}),
      ...(Object.keys(seededOutputs).length > 0 ? { outputs: seededOutputs } : {}),
      ...(seededResults ? { results: seededResults } : {}),
    });
  }

  const searchDirs = [parsed.cwd];
  if (resolved.source.kind === "file") {
    const wfRoot = path.resolve(path.dirname(resolved.source.path), "..", "..");
    if (!searchDirs.includes(wfRoot)) searchDirs.push(wfRoot);
  }
  const approvals = loadApprovals(resolved.definition.name, searchDirs);

  return inspectWorkflow(resolved.definition, {
    ...(parsed.maxGates === undefined ? {} : { maxGates: parsed.maxGates }),
    ...(parsed.maxLoops === undefined ? {} : { maxLoops: parsed.maxLoops }),
    noManualEffects: parsed.noManualEffects,
    ...(parsed.maxPaths === undefined ? {} : { maxPaths: parsed.maxPaths }),
    ...(probe === undefined ? {} : { probe }),
    ...(approvals === undefined ? {} : { approvals }),
  });
}

function exitCodeForInspections(inspections: WorkflowInspection[], strict: boolean): number {
  for (const inspection of inspections) {
    if (inspection.verdict === "BLOCKED") return 1;
    if (strict && inspection.findings.some((f) => f.severity === "warn")) return 1;
  }
  return 0;
}

/**
 * `pi-workflows check [workflow file or name]` — offline static + state-machine
 * path validator with optional `--run` execution (seedable via `--outputs` / `--from-run`).
 * Returns 0 on pass, 1 on load/blocker/policy/strict failure, 2 on bad usage.
 */
export async function runCheckCommand(
  argv: string[],
  io: StartCommandIo,
  deps: CheckCommandDeps = {},
): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    io.stdout(`${CHECK_USAGE}\n`);
    return 0;
  }

  let parsed: ParsedCheckArgs;
  try {
    parsed = parseCheckArgs(argv);
  } catch (error) {
    io.stderr(`${errorMessage(error)}\n`);
    return 2;
  }

  const resolve = deps.resolve ?? resolveWorkflowRef;
  const discover = deps.discover ?? discoverWorkflows;
  const loadApprovals = deps.loadApprovals ?? loadCommittedApprovals;
  const loadRun = deps.loadRun ?? ((runId: string) => readWorkflowRun(runId));

  try {
    if (parsed.all) {
      const discovered = (await discover({ cwd: parsed.cwd }, builtinWorkflowCatalog)).filter(
        (w) => w.source !== "builtin",
      );
      if (discovered.length === 0) {
        io.stderr(`No local or global workflows found from ${parsed.cwd}\n`);
        return 1;
      }
      const inspections: WorkflowInspection[] = [];
      for (const wf of discovered) {
        inspections.push(await checkSingleRef(wf.ref, parsed, resolve, loadApprovals, loadRun));
      }
      if (parsed.json) {
        io.stdout(`${JSON.stringify(inspections, null, 2)}\n`);
      } else {
        io.stdout(
          `${inspections.map((i) => formatInspectionReport(i, { showPaths: parsed.paths })).join("\n\n---\n\n")}\n`,
        );
      }
      return exitCodeForInspections(inspections, parsed.strict);
    }

    let targetRef = parsed.workflowRef;
    if (!targetRef) {
      const discovered = await discover({ cwd: parsed.cwd }, builtinWorkflowCatalog);
      const isTty = deps.isTty ?? Boolean(process.stdin.isTTY && process.stderr.isTTY);
      if (!isTty) {
        if (discovered.length === 0) {
          io.stderr(`No workflows found from ${parsed.cwd}\n`);
          return 1;
        }
        io.stdout(
          `${discovered.map((w, idx) => `${idx + 1}. ${w.name} [${w.source}] (${w.ref})`).join("\n")}\n`,
        );
        return 0;
      }
      io.stderr("Available workflows:\n");
      for (const [idx, wf] of discovered.entries()) {
        io.stderr(`  ${idx + 1}. ${wf.name} [${wf.source}]\n`);
      }
      const prompt = deps.prompt ?? defaultPrompt;
      const answer = await prompt("Pick a number, or enter a workflow name/path (q to quit): ");
      if (!answer || answer.toLowerCase() === "q") return 0;
      const num = /^\d+$/.test(answer) ? Number(answer) : NaN;
      const picked =
        Number.isInteger(num) && num >= 1 && num <= discovered.length
          ? discovered[num - 1]?.ref
          : answer;
      if (!picked) return 0;
      targetRef = picked;
    }

    const inspection = await checkSingleRef(targetRef, parsed, resolve, loadApprovals, loadRun);

    if (parsed.mermaid) {
      io.stdout(`${renderInspectionMermaid(inspection)}\n`);
    } else if (parsed.json) {
      io.stdout(`${JSON.stringify(inspection, null, 2)}\n`);
    } else {
      io.stdout(`${formatInspectionReport(inspection, { showPaths: parsed.paths })}\n`);
    }

    return exitCodeForInspections([inspection], parsed.strict);
  } catch (error) {
    io.stderr(`Workflow check failed: ${errorMessage(error)}\n`);
    return 1;
  }
}

export function formatInspectionReport(
  inspection: WorkflowInspection,
  options: { showPaths?: boolean } = {},
): string {
  const lines: string[] = [];
  const typeSummary = Object.entries(inspection.nodeTypes)
    .map(([k, v]) => `${v} ${k}`)
    .join(", ");
  const titleSuffix = inspection.title ? ` — ${inspection.title}` : "";
  const statusLabel = inspection.verdict === "PASS" ? "Pass" : "Blocked";

  lines.push(`# ${inspection.name}${titleSuffix}`);
  lines.push("");
  lines.push(`**Status:** ${statusLabel} — ${inspection.verdictDetail}`);
  lines.push("");
  lines.push(
    `- **Graph:** ${inspection.nodeCount} nodes (${typeSummary}), ${inspection.edgeCount} edges, start \`${inspection.startAt}\`${inspection.maxSteps === undefined ? "" : `, maxSteps \`${inspection.maxSteps}\``}`,
  );
  lines.push(
    `- **Paths:** ${inspection.paths.completionPaths.length} completion, ${inspection.paths.hardstopPaths.length} hardstop${inspection.paths.truncated ? " (truncated)" : ""}, ${inspection.paths.cycles.length} loop(s), terminals: ${inspection.paths.terminalNodes.map((n) => `\`${n}\``).join(", ") || "none"}`,
  );
  if (inspection.paths.chokepoints.length > 0) {
    lines.push(
      `- **Chokepoints:** ${inspection.paths.chokepoints.map((n) => `\`${n}\``).join(" → ")}`,
    );
  }

  // Findings first so blockers are immediately visible
  const errors = inspection.findings.filter((f) => f.severity === "error");
  const warns = inspection.findings.filter((f) => f.severity === "warn");
  const infos = inspection.findings.filter((f) => f.severity === "info");

  lines.push("");
  lines.push("## Findings");
  if (errors.length === 0 && warns.length === 0 && infos.length === 0) {
    lines.push("");
    lines.push("No issues detected.");
  } else {
    if (errors.length > 0) {
      lines.push("");
      lines.push(`### Blockers (${errors.length})`);
      for (const finding of errors) {
        lines.push(formatFinding(finding));
      }
    }
    if (warns.length > 0) {
      lines.push("");
      lines.push(`### Warnings (${warns.length})`);
      for (const finding of warns) {
        lines.push(formatFinding(finding));
      }
    }
    if (infos.length > 0) {
      lines.push("");
      lines.push(`### Notes (${infos.length})`);
      for (const finding of infos) {
        lines.push(formatFinding(finding));
      }
    }
  }

  // Probe trace (only when --run / --input / --outputs / --from-run was used)
  if (inspection.probe) {
    lines.push("");
    lines.push("## Probe");
    lines.push("");
    lines.push(
      `- **Input:** ${inspection.probe.inputValid ? "valid" : `failed (${inspection.probe.inputError ?? "invalid"})`}`,
    );
    for (const step of inspection.probe.steps) {
      const next =
        step.nextNode === undefined ? "" : ` → ${step.nextNode ? `\`${step.nextNode}\`` : "(end)"}`;
      const err = step.error ? ` — ${step.error}` : "";
      lines.push(
        `- \`${step.nodeId}\`: ${step.outcome} (${step.durationMs}ms, json=${step.jsonRoundTrip}${next})${err}`,
      );
    }
  }

  // Enforcement & Retries
  if (
    inspection.enforcement.retryLoops.length > 0 ||
    inspection.enforcement.judges.length > 0 ||
    inspection.enforcement.manualHardstops.length > 0
  ) {
    lines.push("");
    lines.push("## Enforcement & Retries");
    lines.push("");
    for (const loop of inspection.enforcement.retryLoops) {
      const suffix = loop.hasExit ? "" : " **(no exit)**";
      lines.push(`- **Loop:** ${loop.nodes.map((n) => `\`${n}\``).join(" → ")}${suffix}`);
    }
    for (const j of inspection.enforcement.judges) {
      lines.push(`- **Judge:** \`${j.nodeId}\` (${j.kind}: ${j.detail})`);
    }
    if (inspection.enforcement.manualHardstops.length > 0) {
      lines.push(
        `- **Manual effects:** ${inspection.enforcement.manualHardstops.map((n) => `\`${n}\``).join(", ")}`,
      );
    }
  }

  // Gates
  if (inspection.gates.length > 0) {
    lines.push("");
    lines.push(`## Gates (${inspection.gates.length})`);
    lines.push("");
    for (const gate of inspection.gates) {
      const timeoutLabel = gate.hasTimeout ? "timeout set" : "no timeout";
      const audienceLabel = gate.audience ? `, audience \`${gate.audience}\`` : "";
      const choicesLabel =
        gate.choices.length > 0
          ? `, choices: ${gate.choices.map((c) => `\`${c}\` → ${gate.choiceTargets[c] ? `\`${gate.choiceTargets[c]}\`` : "**missing**"}`).join(", ")}`
          : "";
      lines.push(
        `- \`${gate.nodeId}\` (${gate.kind}${audienceLabel}, ${timeoutLabel}${choicesLabel})`,
      );
    }
  }

  // Effects & Actions
  if (inspection.effects.length > 0) {
    lines.push("");
    lines.push(`## Effects & Actions (${inspection.effects.length})`);
    lines.push("");
    for (const eff of inspection.effects) {
      const effectDesc =
        eff.recovery === "none" ? "no effect" : `${eff.recovery}Effect("${eff.effectType ?? ""}")`;
      const safety = eff.handlesFailure
        ? eff.handlesTimeout
          ? "failed + timed_out routed"
          : "failed routed"
        : "hardstop on error";
      lines.push(`- \`${eff.nodeId}\` (${eff.actionKind}, ${effectDesc}, ${safety})`);
    }
  }

  // Agents
  if (inspection.agents.length > 0) {
    lines.push("");
    lines.push(`## Agents (${inspection.agents.length})`);
    lines.push("");
    for (const ag of inspection.agents) {
      const model = ag.model ? `/${ag.model}` : "";
      const tools =
        ag.allowedTools === undefined ? "default tools" : `tools: [${ag.allowedTools.join(", ")}]`;
      const validate = ag.hasValidate ? "validate" : "no validate";
      const safety = ag.handlesFailure ? "failed routed" : "hardstop on error";
      const remote = ag.remoteHost ? ` @ ${ag.remoteHost}` : "";
      lines.push(
        `- \`${ag.nodeId}\`: ${ag.agent}${model}${remote} (${tools}, ${validate}, ${safety})`,
      );
    }
  }

  // Explicit throws
  if (inspection.throws.length > 0) {
    lines.push("");
    lines.push(`## Explicit Throws (${inspection.throws.length})`);
    lines.push("");
    for (const t of inspection.throws) {
      lines.push(`- \`${t.nodeId}.${t.callback}\`: \`${t.snippet}\``);
    }
  }

  // Optional exhaustive paths
  if (options.showPaths) {
    lines.push("");
    lines.push(`## Completion Paths (${inspection.paths.completionPaths.length})`);
    lines.push("");
    for (const [idx, p] of inspection.paths.completionPaths.entries()) {
      lines.push(`${idx + 1}. ${formatPath(p.steps)}`);
    }
    if (inspection.paths.hardstopPaths.length > 0) {
      lines.push("");
      lines.push(`## Hardstop Paths (${inspection.paths.hardstopPaths.length})`);
      lines.push("");
      for (const [idx, p] of inspection.paths.hardstopPaths.entries()) {
        lines.push(`${idx + 1}. ${formatPath(p.steps)} — *${p.hardstopReason ?? "hardstop"}*`);
      }
    }
  }

  return lines.join("\n");
}

function formatFinding(f: InspectionFinding): string {
  return `- \`${f.code}\`: ${f.message}`;
}

function formatPath(steps: Array<{ nodeId: string; via?: string }>): string {
  return steps
    .map((s, idx) => (idx === 0 ? `\`${s.nodeId}\`` : `—[${s.via ?? "ok"}]→ \`${s.nodeId}\``))
    .join(" ");
}
