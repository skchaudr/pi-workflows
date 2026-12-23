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
import type { StartCommandIo } from "./start-command.js";

const CHECK_USAGE = `Usage:
  pi-workflows check [workflow file or name] [--all] [--cwd <dir>] [--json] [--paths] [--mermaid]
                     [--strict] [--max-gates <n>] [--max-loops <n>] [--no-manual-effects]
                     [--run <n1,n2,...>] [--input <json>] [--max-paths <n>]`;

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
): Promise<WorkflowInspection> {
  const resolved = await resolve(ref, { cwd: parsed.cwd }, builtinWorkflowCatalog);
  const hasInput = Object.hasOwn(parsed, "input");
  const probe =
    parsed.runNodes !== undefined || hasInput
      ? await runWorkflowProbe(resolved.definition, {
          nodeIds: parsed.runNodes ?? [],
          ...(hasInput ? { input: parsed.input } : {}),
        })
      : undefined;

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
  let incomplete = false;
  for (const inspection of inspections) {
    if (inspection.verdict === "UNFIT TO RUN") return 1;
    if (strict && inspection.findings.some((f) => f.severity === "warn")) return 1;
    if (inspection.verdict === "INCOMPLETE") incomplete = true;
  }
  return incomplete ? 3 : 0;
}

/**
 * `pi-workflows check [workflow file or name]` — offline static + state-machine
 * path validator with optional on-demand live probe (`--run`).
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
        inspections.push(await checkSingleRef(wf.ref, parsed, resolve, loadApprovals));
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

    const inspection = await checkSingleRef(targetRef, parsed, resolve, loadApprovals);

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

  lines.push(`Verdict:  ${inspection.verdict} — ${inspection.verdictDetail}`);
  lines.push(`Workflow: ${inspection.name}${inspection.title ? ` — ${inspection.title}` : ""}`);
  lines.push(
    `Graph:    ${inspection.nodeCount} nodes (${typeSummary}), ${inspection.edgeCount} edges, start=${inspection.startAt}${inspection.maxSteps === undefined ? "" : `, maxSteps=${inspection.maxSteps}`}`,
  );
  lines.push(
    `Paths:    ${inspection.paths.completionPaths.length} completion, ${inspection.paths.hardstopPaths.length} hardstop${inspection.paths.truncated ? " (truncated)" : ""}, ${inspection.paths.cycles.length} loop(s), terminals=[${inspection.paths.terminalNodes.join(", ")}]`,
  );
  if (inspection.paths.chokepoints.length > 0) {
    lines.push(`Chokepoints (every completion path): ${inspection.paths.chokepoints.join(" -> ")}`);
  }

  // Enforcement & Retries Inventory
  lines.push("");
  lines.push("Enforcement & Retries:");
  if (inspection.enforcement.retryLoops.length === 0) {
    lines.push("  Loops:    (none)");
  } else {
    for (const loop of inspection.enforcement.retryLoops) {
      lines.push(`  Loop:     ${loop.nodes.join(" -> ")}${loop.hasExit ? "" : " [NO EXIT]"}`);
    }
  }
  if (inspection.enforcement.judges.length === 0) {
    lines.push("  Judges:   (none)");
  } else {
    for (const j of inspection.enforcement.judges) {
      lines.push(`  Judge:    ${j.nodeId} (${j.kind}: ${j.detail})`);
    }
  }
  lines.push(
    `  Manual:   ${inspection.enforcement.manualHardstops.length > 0 ? inspection.enforcement.manualHardstops.join(", ") : "(none)"}`,
  );

  // Known-failure scoreboard (applicable vs inapplicable probes)
  const applicableChecks = inspection.registry.filter((e) => e.status !== "NOT APPLICABLE");
  const inapplicableChecks = inspection.registry.filter((e) => e.status === "NOT APPLICABLE");
  lines.push("");
  lines.push("Known-Failure Checks:");
  for (const entry of applicableChecks) {
    lines.push(
      `  [${entry.status.padEnd(14)}] ${entry.id.padEnd(11)} (${entry.class.padEnd(11)}) ${entry.title} — ${entry.detail}`,
    );
  }
  if (inapplicableChecks.length > 0) {
    lines.push("");
    lines.push("Inapplicable Probes:");
    for (const entry of inapplicableChecks) {
      lines.push(
        `  [${entry.status.padEnd(14)}] ${entry.id.padEnd(11)} (${entry.class.padEnd(11)}) ${entry.title} — ${entry.detail}`,
      );
    }
  }

  // Live probe trace (when --run was passed)
  if (inspection.probe) {
    lines.push("");
    lines.push(`Live Probe (input=${inspection.probe.inputValid ? "ok" : "FAILED"}):`);
    if (!inspection.probe.inputValid) {
      lines.push(`  input error: ${inspection.probe.inputError ?? "invalid"}`);
    }
    for (const step of inspection.probe.steps) {
      const next = step.nextNode === undefined ? "" : ` -> ${step.nextNode ?? "(end)"}`;
      const err = step.error ? ` | ${step.error}` : "";
      lines.push(
        `  - ${step.nodeId}: ${step.outcome} (${step.durationMs}ms, json=${step.jsonRoundTrip}${next})${err}`,
      );
    }
  }

  // Gates
  lines.push("");
  lines.push(`Gates (${inspection.gates.length}):`);
  if (inspection.gates.length === 0) {
    lines.push("  (none)");
  } else {
    for (const gate of inspection.gates) {
      const timeoutLabel = gate.hasTimeout ? "timeout=yes" : "timeout=NONE";
      const audienceLabel = gate.audience ? ` audience=${gate.audience}` : "";
      const choicesLabel =
        gate.choices.length > 0
          ? ` choices=[${gate.choices.map((c) => `${c}->${gate.choiceTargets[c] ?? "MISSING"}`).join(", ")}]`
          : "";
      lines.push(
        `  - ${gate.nodeId} (${gate.kind}${audienceLabel}, ${timeoutLabel}${choicesLabel})`,
      );
    }
  }

  // Effects
  lines.push("");
  lines.push(`Effects & Actions (${inspection.effects.length}):`);
  if (inspection.effects.length === 0) {
    lines.push("  (none)");
  } else {
    for (const eff of inspection.effects) {
      const effectDesc =
        eff.recovery === "none" ? "no effect" : `${eff.recovery}Effect("${eff.effectType ?? ""}")`;
      const safety = eff.handlesFailure
        ? eff.handlesTimeout
          ? "failed+timed_out routed"
          : "failed routed"
        : "hardstop on error";
      lines.push(`  - ${eff.nodeId} (${eff.actionKind}, ${effectDesc}, ${safety})`);
    }
  }

  // Agents
  lines.push("");
  lines.push(`Agents (${inspection.agents.length}):`);
  if (inspection.agents.length === 0) {
    lines.push("  (none)");
  } else {
    for (const ag of inspection.agents) {
      const model = ag.model ? `/${ag.model}` : "";
      const tools =
        ag.allowedTools === undefined ? "tools=default" : `tools=[${ag.allowedTools.join(",")}]`;
      const validate = ag.hasValidate ? "validate=yes" : "validate=none";
      const safety = ag.handlesFailure ? "failed routed" : "hardstop on error";
      const remote = ag.remoteHost ? ` remote=${ag.remoteHost}` : "";
      lines.push(
        `  - ${ag.nodeId}: ${ag.agent}${model}${remote} (${tools}, ${validate}, ${safety})`,
      );
    }
  }

  // Explicit throws
  lines.push("");
  lines.push(`Explicit Throws (${inspection.throws.length}):`);
  if (inspection.throws.length === 0) {
    lines.push("  (none detected)");
  } else {
    for (const t of inspection.throws) {
      lines.push(`  - ${t.nodeId}.${t.callback}: ${t.snippet}`);
    }
  }

  // Findings
  const errors = inspection.findings.filter((f) => f.severity === "error");
  const warns = inspection.findings.filter((f) => f.severity === "warn");
  const infos = inspection.findings.filter((f) => f.severity === "info");
  lines.push("");
  lines.push(
    `Findings: ${errors.length} blocker(s), ${warns.length} warning(s), ${infos.length} info`,
  );
  for (const finding of [...errors, ...warns, ...infos]) {
    lines.push(formatFinding(finding));
  }

  // Optional exhaustive paths
  if (options.showPaths) {
    lines.push("");
    lines.push(`Completion Paths (${inspection.paths.completionPaths.length}):`);
    for (const [idx, p] of inspection.paths.completionPaths.entries()) {
      lines.push(`  ${idx + 1}. ${formatPath(p.steps)}`);
    }
    lines.push("");
    lines.push(`Hardstop Paths (${inspection.paths.hardstopPaths.length}):`);
    for (const [idx, p] of inspection.paths.hardstopPaths.entries()) {
      lines.push(`  ${idx + 1}. ${formatPath(p.steps)}  [${p.hardstopReason ?? "hardstop"}]`);
    }
  }

  return lines.join("\n");
}

function formatFinding(f: InspectionFinding): string {
  const tag = f.severity === "error" ? "BLOCK" : f.severity === "warn" ? "WARN " : "INFO ";
  return `  [${tag}] (${f.code}) ${f.message}`;
}

function formatPath(steps: Array<{ nodeId: string; via?: string }>): string {
  return steps
    .map((s, idx) => (idx === 0 ? s.nodeId : `--[${s.via ?? "ok"}]--> ${s.nodeId}`))
    .join(" ");
}
