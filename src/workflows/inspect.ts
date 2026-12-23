import { compileWorkflowDefinition, isCompiledWorkflow } from "./composition.js";
import { assertJsonSerializable } from "./engine.js";
import { errorMessage } from "./errors.js";
import { resolveNext, validateWorkflowDefinition } from "./graph.js";
import { runShellAction } from "./shell.js";
import type {
  ActionNodeDefinition,
  AgentNodeDefinition,
  CheckpointNodeDefinition,
  ComputeNodeDefinition,
  WorkflowActionContext,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowEffectRecovery,
  WorkflowNodeContext,
  WorkflowNodeDefinition,
  WorkflowNodeResult,
  WorkflowRunState,
} from "./types.js";

export type InspectionSeverity = "error" | "warn" | "info";
export type InspectionVerdict = "UNFIT TO RUN" | "INCOMPLETE" | "NO BLOCKERS DETECTED";

export type InspectionFindingCode =
  | "gate-missing-choice-edge"
  | "gate-no-timeout"
  | "manual-effect-hardstop"
  | "untracked-action-effect"
  | "unhandled-failure"
  | "failure-no-fixer-turn"
  | "unhandled-timeout"
  | "explicit-throw"
  | "bare-return-undefined"
  | "unwelcomed-switch-route"
  | "json-roundtrip-undefined"
  | "fixer-cannot-edit"
  | "fixer-no-intent"
  | "agent-no-validate"
  | "agent-broad-tools"
  | "cycle-unbounded"
  | "approval-file-uncommitted"
  | "policy-max-gates"
  | "policy-max-loops"
  | "policy-no-manual-effects"
  | "probe-input-invalid"
  | "probe-node-failed"
  | "probe-json-roundtrip"
  | "probe-switch-unwelcomed"
  | "probe-check-failures";

export type InspectionFinding = {
  severity: InspectionSeverity;
  code: InspectionFindingCode;
  nodeId?: string;
  message: string;
};

export type GateInfo = {
  nodeId: string;
  kind: "humanDecision" | "checkpoint";
  audience?: string;
  choices: string[];
  hasTimeout: boolean;
  choiceTargets: Record<string, string | null>;
  missingChoiceEdges: string[];
};

export type EffectInfo = {
  nodeId: string;
  actionKind: "shell" | "function";
  effectType?: string;
  recovery: WorkflowEffectRecovery | "none";
  handlesFailure: boolean;
  handlesTimeout: boolean;
};

export type AgentInfo = {
  nodeId: string;
  agent: string;
  model?: string;
  allowedTools?: string[];
  remoteHost?: string;
  hasValidate: boolean;
  handlesFailure: boolean;
  handlesTimeout: boolean;
};

export type ThrowSite = {
  nodeId: string;
  callback: string;
  snippet: string;
};

export type EnforcementLoop = {
  nodes: string[];
  hasExit: boolean;
};

export type EnforcementJudge = {
  nodeId: string;
  kind: "gate" | "validate" | "throw" | "retry-switch";
  detail: string;
};

export type EnforcementInventory = {
  retryLoops: EnforcementLoop[];
  judges: EnforcementJudge[];
  manualHardstops: string[];
  terminals: string[];
};

export type RegistryCheckStatus =
  | "CHECKED (PASS)"
  | "CHECKED (FAIL)"
  | "NOT CHECKED"
  | "NOT APPLICABLE";

export type RegistryCheckEntry = {
  id: string;
  class: "STATIC" | "DRY-RUN" | "BASE-RUN" | "REAL-TARGET";
  title: string;
  status: RegistryCheckStatus;
  detail: string;
};

export type StateTransition = {
  from: string;
  event: string;
  to: string;
  kind: "normal" | "switch" | "failure" | "timeout";
};

export type WorkflowPath = {
  outcome: "complete" | "hardstop";
  steps: Array<{ nodeId: string; via?: string }>;
  gates: string[];
  hardstopReason?: string;
};

export type CycleInfo = {
  nodes: string[];
  hasExit: boolean;
};

export type PathAnalysis = {
  completionPaths: WorkflowPath[];
  hardstopPaths: WorkflowPath[];
  truncated: boolean;
  terminalNodes: string[];
  chokepoints: string[];
  cycles: CycleInfo[];
  transitions: StateTransition[];
};

export type ProbeStepReport = {
  nodeId: string;
  outcome: "ok" | "failed";
  durationMs: number;
  jsonRoundTrip: "ok" | "failed" | "skipped";
  nextNode?: string | null;
  error?: string;
};

export type ProbeReport = {
  inputValid: boolean;
  inputError?: string;
  steps: ProbeStepReport[];
};

export type WorkflowApprovalExceptions = {
  allowFindings: string[];
  reason?: string;
  sourcePath?: string;
  uncommittedWarning?: string;
};

export type WorkflowInspectionOptions = {
  maxGates?: number;
  maxLoops?: number;
  noManualEffects?: boolean;
  maxPaths?: number;
  probe?: ProbeReport;
  approvals?: WorkflowApprovalExceptions;
};

export type WorkflowInspection = {
  verdict: InspectionVerdict;
  verdictDetail: string;
  suggestedProbeNodes: string[];
  name: string;
  title?: string;
  startAt: string;
  maxSteps?: number;
  nodeCount: number;
  edgeCount: number;
  nodeTypes: Record<string, number>;
  enforcement: EnforcementInventory;
  registry: RegistryCheckEntry[];
  gates: GateInfo[];
  effects: EffectInfo[];
  agents: AgentInfo[];
  throws: ThrowSite[];
  findings: InspectionFinding[];
  paths: PathAnalysis;
  probe?: ProbeReport;
};

const HARDSTOP_STATE = "__HARDSTOP__";
const DEFAULT_MAX_PATHS = 250;
const BROAD_TOOLS = new Set(["Bash", "bash", "Shell", "shell", "Execute", "execute"]);
const EDIT_CAPABLE_TOOLS = new Set([
  "Edit",
  "edit",
  "Write",
  "write",
  "MultiEdit",
  "NotebookEdit",
  "Patch",
  "patch",
  "Bash",
  "bash",
  "Shell",
  "shell",
  "Execute",
  "execute",
]);
const FIXER_NAME_PATTERN = /\b(repair|fix|fixer|recover|remediate|heal|patch)\b/i;
const REVIEWER_NAME_PATTERN = /\b(review|scout|inspect|audit|judge|check|verify)\b/i;

/**
 * Validate and inspect a workflow definition:
 * - Enforcement & retry inventory (loops, judges, gates, manual hardstops)
 * - Code-level abort detectors (unwelcomed switch routes, throws, bare returns,
 *   and undefined fields that fail strict JSON round-trip)
 * - Exhaustive state-machine path analysis
 * - Compact 5-check registry scoreboard (CHECKED vs NOT CHECKED)
 */
export function inspectWorkflow(
  workflow: WorkflowDefinition,
  options: WorkflowInspectionOptions = {},
): WorkflowInspection {
  const executable = isCompiledWorkflow(workflow) ? workflow : compileWorkflowDefinition(workflow);
  validateWorkflowDefinition(executable);

  const edgeByFrom = new Map<string, WorkflowEdge>();
  for (const edge of executable.edges) {
    edgeByFrom.set(edge.from, edge);
  }

  const callbacksByNode = collectWorkflowCallbacks(workflow);
  const nodeTypes: Record<string, number> = {};
  const gates: GateInfo[] = [];
  const effects: EffectInfo[] = [];
  const agents: AgentInfo[] = [];
  const throws: ThrowSite[] = [];
  const findings: InspectionFinding[] = [];
  const judges: EnforcementJudge[] = [];

  for (const [nodeId, node] of Object.entries(executable.nodes)) {
    const kind = nodeDisplayKind(node);
    nodeTypes[kind] = (nodeTypes[kind] ?? 0) + 1;

    const callbacks = callbacksByNode.get(nodeId) ?? extractNodeCallbacks(node);
    const nodeThrows = scanThrowsFromCallbacks(nodeId, callbacks);
    throws.push(...nodeThrows);

    const edge = edgeByFrom.get(nodeId);
    const { handlesFailure, handlesTimeout } = outcomeHandling(edge);

    if (node.nodeType === "checkpoint") {
      inspectGateNode(nodeId, node, edge, gates, findings, judges);
    } else if (node.nodeType === "action") {
      inspectActionNode(nodeId, node, handlesFailure, handlesTimeout, effects, findings);
    } else if (node.nodeType === "agent") {
      inspectAgentNode(nodeId, node, handlesFailure, handlesTimeout, agents, findings, judges);
    } else if (node.nodeType === "compute") {
      if (nodeThrows.length > 0) {
        judges.push({
          nodeId,
          kind: "throw",
          detail: nodeThrows[0]?.snippet ?? "throw",
        });
        if (!handlesFailure) {
          findings.push({
            severity: "warn",
            code: "explicit-throw",
            nodeId,
            message: `Compute node "${nodeId}" can throw (${nodeThrows[0]?.snippet}) and has no $result.outcome failure edge.`,
          });
        }
      }
    }

    // Check bare `return;` / `return undefined;` in output-producing callbacks.
    checkBareUndefinedReturns(nodeId, callbacks, findings);

    // Check unwelcomed switch routes (guard returns a literal not in switch.cases).
    if (edge && "switch" in edge) {
      checkUnwelcomedSwitchRoutes(nodeId, edge, callbacks, findings);
    }
  }

  const paths = analyzePaths(executable, edgeByFrom, throws, options.maxPaths ?? DEFAULT_MAX_PATHS);

  // Path-aware strict JSON round-trip undefined-property audit.
  const optionalUpstreamByNode = computeOptionalUpstream(paths.completionPaths);
  for (const [nodeId, node] of Object.entries(executable.nodes)) {
    const callbacks = callbacksByNode.get(nodeId) ?? extractNodeCallbacks(node);
    const optionalUpstream = optionalUpstreamByNode.get(nodeId) ?? new Set<string>();
    checkUndefinedObjectReturns(nodeId, callbacks, optionalUpstream, findings);
  }

  // Record nodes feeding a cycle back-edge as retry-switch judges.
  const cycleNodeSet = new Set(paths.cycles.flatMap((c) => c.nodes));
  for (const [nodeId, edge] of edgeByFrom.entries()) {
    if ("switch" in edge && cycleNodeSet.has(nodeId)) {
      const targets = Object.entries(edge.switch.cases);
      const loopsBack = targets.filter(([, to]) => cycleNodeSet.has(to));
      const leavesLoop = targets.filter(([, to]) => !cycleNodeSet.has(to));
      if (loopsBack.length > 0 && leavesLoop.length > 0) {
        judges.push({
          nodeId,
          kind: "retry-switch",
          detail: `${edge.switch.on} -> loop:[${loopsBack.map(([k, v]) => `${k}=${v}`).join(", ")}]`,
        });
      }
    }
  }

  // Note $result.outcome = failed edges that end without a fixer agent turn (INFO, not blocking).
  for (const [nodeId, edge] of edgeByFrom.entries()) {
    if ("switch" in edge && edge.switch.on === "$result.outcome") {
      const failedTarget = edge.switch.cases.failed;
      if (failedTarget && !canReachAgent(executable, edgeByFrom, failedTarget)) {
        findings.push({
          severity: "info",
          code: "failure-no-fixer-turn",
          nodeId,
          message: `Node "${nodeId}" routes $result.outcome=failed to "${failedTarget}", which ends without any fixer agent turn.`,
        });
      }
    }
  }

  // Check fixer/repair agents: must have edit-capable tools and stated fix intent.
  const fixerNodes = identifyFixerAgents(executable, edgeByFrom, paths.cycles);
  for (const nodeId of fixerNodes) {
    const node = executable.nodes[nodeId];
    if (!node || node.nodeType !== "agent") continue;
    const tools = node.allowedTools;
    const canEdit =
      tools === undefined ||
      tools.some((tool) => {
        const base = tool.split("(")[0]?.trim() ?? tool;
        return EDIT_CAPABLE_TOOLS.has(base);
      });
    if (!canEdit) {
      findings.push({
        severity: "error",
        code: "fixer-cannot-edit",
        nodeId,
        message: `Fixer agent "${nodeId}" has no edit-capable tools (allowedTools=[${(tools ?? []).join(", ")}]) — it can only observe and cannot fix failures.`,
      });
    }

    const callbacks = callbacksByNode.get(nodeId) ?? extractNodeCallbacks(node);
    const promptCb = callbacks.find((c) => c.name === "prompt");
    if (promptCb && !promptHasFixIntent(promptCb.fn.toString())) {
      findings.push({
        severity: "error",
        code: "fixer-no-intent",
        nodeId,
        message: `Fixer agent "${nodeId}" prompt does not reference failure/error context or state what to fix.`,
      });
    }
  }

  for (const cycle of paths.cycles) {
    if (!cycle.hasExit) {
      findings.push({
        severity: "error",
        code: "cycle-unbounded",
        ...(cycle.nodes[0] === undefined ? {} : { nodeId: cycle.nodes[0] }),
        message: `Loop [${cycle.nodes.join(" -> ")}] has no outgoing exit edge.`,
      });
    } else if (executable.maxSteps === undefined) {
      findings.push({
        severity: "error",
        code: "cycle-unbounded",
        ...(cycle.nodes[0] === undefined ? {} : { nodeId: cycle.nodes[0] }),
        message: `Loop [${cycle.nodes.join(" -> ")}] has no cap — declare maxSteps on the workflow to bound retries.`,
      });
    }
  }

  // Policy caps (bounded retry loops are allowed by default; --max-loops is optional).
  if (options.maxGates !== undefined && gates.length > options.maxGates) {
    findings.push({
      severity: "error",
      code: "policy-max-gates",
      message: `Policy violation: workflow has ${gates.length} gate(s), exceeding --max-gates ${options.maxGates}.`,
    });
  }

  if (options.maxLoops !== undefined && paths.cycles.length > options.maxLoops) {
    const loopList = paths.cycles.map((c) => c.nodes.join(" -> ")).join("; ");
    findings.push({
      severity: "error",
      code: "policy-max-loops",
      message: `Policy violation: workflow has ${paths.cycles.length} retry loop(s) (${loopList}), exceeding --max-loops ${options.maxLoops}.`,
    });
  }

  if (options.noManualEffects) {
    for (const eff of effects) {
      if (eff.recovery === "manual") {
        findings.push({
          severity: "error",
          code: "policy-no-manual-effects",
          nodeId: eff.nodeId,
          message: `Policy violation: node "${eff.nodeId}" uses manualEffect("${eff.effectType ?? ""}") under --no-manual-effects.`,
        });
      }
    }
  }

  // Merge live probe findings if a probe ran.
  if (options.probe) {
    appendProbeFindings(options.probe, findings);
  }

  // Apply committed approval exceptions (never via CLI bypass flags).
  if (options.approvals?.uncommittedWarning) {
    findings.push({
      severity: "warn",
      code: "approval-file-uncommitted",
      message: options.approvals.uncommittedWarning,
    });
  } else if (options.approvals && options.approvals.allowFindings.length > 0) {
    applyCommittedApprovals(findings, options.approvals);
  }

  const enforcement: EnforcementInventory = {
    retryLoops: paths.cycles,
    judges,
    manualHardstops: effects.filter((e) => e.recovery === "manual").map((e) => e.nodeId),
    terminals: paths.terminalNodes,
  };

  const probePlan = buildProbePlan(executable, callbacksByNode);
  const registry = buildRegistryScoreboard(executable, findings, probePlan, options.probe);
  const blockers = findings.filter((f) => f.severity === "error");
  const applicableCount = registry.filter((r) => r.status !== "NOT APPLICABLE").length;
  const notRunCount = registry.filter((r) => r.status === "NOT CHECKED").length;
  const notApplicableCount = registry.length - applicableCount;
  const suggestedProbeNodes = probePlan.suggestedNodes;

  let verdict: InspectionVerdict;
  let verdictDetail: string;
  if (blockers.length > 0) {
    verdict = "UNFIT TO RUN";
    const first = blockers[0]?.message ?? "blocking finding(s)";
    const extra = blockers.length > 1 ? ` (+${blockers.length - 1} more)` : "";
    const uncheckedNote =
      notRunCount > 0 ? ` | ${notRunCount} of ${applicableCount} applicable checks not run` : "";
    verdictDetail = `${first}${extra}${uncheckedNote}`;
  } else if (notRunCount > 0) {
    verdict = "INCOMPLETE";
    const runHint = formatProbeRunHint(
      executable,
      suggestedProbeNodes,
      probePlan.suggestedUsesInput,
    );
    verdictDetail = `${notRunCount} of ${applicableCount} applicable checks NOT RUN (${runHint})`;
  } else {
    verdict = "NO BLOCKERS DETECTED";
    verdictDetail =
      notApplicableCount > 0
        ? `all ${applicableCount} applicable check(s) passed (${notApplicableCount} not applicable)`
        : `all ${applicableCount} known-failure checks passed`;
  }

  return {
    verdict,
    verdictDetail,
    suggestedProbeNodes,
    name: executable.name,
    ...(typeof executable.title === "string"
      ? { title: executable.title }
      : executable.title !== undefined
        ? { title: "<dynamic>" }
        : {}),
    startAt: executable.startAt,
    ...(executable.maxSteps === undefined ? {} : { maxSteps: executable.maxSteps }),
    nodeCount: Object.keys(executable.nodes).length,
    edgeCount: executable.edges.length,
    nodeTypes,
    enforcement,
    registry,
    gates,
    effects,
    agents,
    throws,
    findings,
    paths,
    ...(options.probe === undefined ? {} : { probe: options.probe }),
  };
}

/**
 * Execute an explicit list of deterministic nodes (`compute`, `action`, `shell`)
 * in order against the real worktree/target with strict JSON round-trip validation
 * on every returned output. Never runs LLM `agent` or `checkpoint` nodes.
 */
export async function runWorkflowProbe(
  workflow: WorkflowDefinition,
  options: { nodeIds: string[]; input?: unknown; signal?: AbortSignal },
): Promise<ProbeReport> {
  const executable = isCompiledWorkflow(workflow) ? workflow : compileWorkflowDefinition(workflow);
  validateWorkflowDefinition(executable);

  let normalizedInput: unknown = options.input;
  try {
    if (executable.input) {
      normalizedInput = await executable.input(options.input);
    }
    if (normalizedInput !== undefined) {
      assertJsonSerializable(normalizedInput, "Workflow input");
    }
  } catch (error) {
    return {
      inputValid: false,
      inputError: errorMessage(error),
      steps: [],
    };
  }

  const controller = new AbortController();
  const signal = options.signal ?? controller.signal;
  const outputs: Record<string, unknown> = {};
  const results: Record<string, WorkflowNodeResult> = {};
  const startedAt = new Date().toISOString();
  const runId = `probe-${Date.now()}`;
  const state: WorkflowRunState = {
    schema: "pi-workflows.run-state.v1",
    traceSeq: 0,
    runId,
    workflowName: executable.name,
    status: "running",
    currentNode: options.nodeIds[0] ?? executable.startAt,
    startedAt,
    updatedAt: startedAt,
    input: normalizedInput,
    outputs,
    results,
    steps: [],
  };

  const steps: ProbeStepReport[] = [];

  for (const nodeId of options.nodeIds) {
    const node = executable.nodes[nodeId];
    if (!node) {
      steps.push({
        nodeId,
        outcome: "failed",
        durationMs: 0,
        jsonRoundTrip: "skipped",
        error: `Unknown node in --run: ${nodeId}`,
      });
      break;
    }
    if (node.nodeType === "agent" || node.nodeType === "checkpoint") {
      steps.push({
        nodeId,
        outcome: "failed",
        durationMs: 0,
        jsonRoundTrip: "skipped",
        error: `Probe --run only executes compute/action/shell nodes; refusing "${nodeId}" (${node.nodeType}).`,
      });
      break;
    }

    state.currentNode = nodeId;
    const t0 = Date.now();
    const baseCtx: WorkflowNodeContext = {
      input: normalizedInput,
      outputs,
      results,
      state,
      signal,
    };

    try {
      let output: unknown;
      if (node.nodeType === "compute") {
        output = await node.run(baseCtx);
      } else if (node.nodeType === "notify") {
        output = await node.message(baseCtx);
      } else if (node.nodeType === "action") {
        const actionCtx: WorkflowActionContext = {
          ...baseCtx,
          effect: {
            type: node.effect?.type ?? `probe.${nodeId}`,
            idempotencyKey: `${runId}:${nodeId}`,
            recovery: node.effect?.recovery ?? "idempotent",
          },
          publishUpdate: async (u) => ({
            updateId: `probe-${Date.now()}`,
            seq: 1,
            at: new Date().toISOString(),
            type: u.type,
            key: u.key,
          }),
        };
        if ("exec" in node) {
          const spec = await node.exec(actionCtx);
          const shellRes = await runShellAction(spec, signal);
          output = node.parse ? await node.parse(shellRes, actionCtx) : shellRes;
        } else {
          output = await node.run(actionCtx);
        }
      }

      const durationMs = Date.now() - t0;

      // Check strict JSON round-trip using the engine's exact validator.
      try {
        assertJsonSerializable(output, `Node ${nodeId} output`);
      } catch (jsonErr) {
        steps.push({
          nodeId,
          outcome: "failed",
          durationMs,
          jsonRoundTrip: "failed",
          error: errorMessage(jsonErr),
        });
        break;
      }

      outputs[nodeId] = output;
      const resultRecord: WorkflowNodeResult = {
        attemptId: `${runId}:${nodeId}:1`,
        nodeId,
        nodeType: node.nodeType,
        outcome: "ok",
        output,
        startedAt: new Date(t0).toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs,
      };
      results[nodeId] = resultRecord;

      // Verify outgoing switch routing against the real output.
      let nextNode: string | null = null;
      try {
        nextNode = resolveNext(executable.edges, nodeId, output, resultRecord);
      } catch (switchErr) {
        steps.push({
          nodeId,
          outcome: "failed",
          durationMs,
          jsonRoundTrip: "ok",
          error: `Unwelcomed switch route: ${errorMessage(switchErr)}`,
        });
        break;
      }

      // Surface non-empty `failures: [...]` from check actions as a real probe failure.
      const reportedFailures = extractReportedFailures(output);
      if (reportedFailures.length > 0) {
        steps.push({
          nodeId,
          outcome: "failed",
          durationMs,
          jsonRoundTrip: "ok",
          nextNode,
          error: `Node "${nodeId}" reported ${reportedFailures.length} failure(s): ${reportedFailures[0]?.slice(0, 260)}`,
        });
        break;
      }

      steps.push({
        nodeId,
        outcome: "ok",
        durationMs,
        jsonRoundTrip: "ok",
        nextNode,
      });
    } catch (error) {
      const durationMs = Date.now() - t0;
      const message = errorMessage(error);
      results[nodeId] = {
        attemptId: `${runId}:${nodeId}:1`,
        nodeId,
        nodeType: node.nodeType,
        outcome: "failed",
        error: message,
        startedAt: new Date(t0).toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs,
      };
      steps.push({
        nodeId,
        outcome: "failed",
        durationMs,
        jsonRoundTrip: "skipped",
        error: message,
      });
      break;
    }
  }

  return { inputValid: true, steps };
}

function extractReportedFailures(output: unknown): string[] {
  if (!output || typeof output !== "object" || Array.isArray(output)) return [];
  const failures = (output as Record<string, unknown>).failures;
  if (!Array.isArray(failures)) return [];
  return failures.map((item) => String(item));
}

function appendProbeFindings(probe: ProbeReport, findings: InspectionFinding[]): void {
  if (!probe.inputValid) {
    findings.push({
      severity: "error",
      code: "probe-input-invalid",
      message: `Workflow input validation failed: ${probe.inputError ?? "invalid input"}`,
    });
    return;
  }
  for (const step of probe.steps) {
    if (step.jsonRoundTrip === "failed") {
      findings.push({
        severity: "error",
        code: "probe-json-roundtrip",
        nodeId: step.nodeId,
        message: step.error ?? `Node "${step.nodeId}" failed strict JSON round-trip.`,
      });
    } else if (step.outcome === "failed") {
      const isSwitch = step.error?.startsWith("Unwelcomed switch route:");
      const isCheckFailures = step.error?.includes("reported ");
      findings.push({
        severity: "error",
        code: isSwitch
          ? "probe-switch-unwelcomed"
          : isCheckFailures
            ? "probe-check-failures"
            : "probe-node-failed",
        nodeId: step.nodeId,
        message: `Live probe failed at "${step.nodeId}": ${step.error ?? "unknown error"}`,
      });
    }
  }
}

function formatProbeRunHint(
  workflow: WorkflowDefinition,
  suggestedNodes: string[],
  usesInput: boolean,
): string {
  const needsInput = typeof workflow.input === "function" || usesInput;
  if (suggestedNodes.length > 0 && needsInput) {
    return `run with --run ${suggestedNodes.join(",")} --input '{...}'`;
  }
  if (suggestedNodes.length > 0) {
    return `run with --run ${suggestedNodes.join(",")}`;
  }
  if (needsInput) {
    return `run with --input '{...}'`;
  }
  return "run with --run <nodes>";
}

function formatBlockedProbeReason(label: string, blocked: ProbeCandidateBlocked[]): string {
  const nodes = blocked.map((b) => b.nodeId).join(", ");
  const deps = [...new Set(blocked.flatMap((b) => b.missingDeps))].sort().join(", ");
  return `${label} [${nodes}] require upstream outputs (${deps}) not available to --run`;
}

function buildRegistryScoreboard(
  workflow: WorkflowDefinition,
  findings: InspectionFinding[],
  probePlan: ProbePlan,
  probe?: ProbeReport,
): RegistryCheckEntry[] {
  const hasCode = (code: InspectionFindingCode) => findings.some((f) => f.code === code);
  const probeRan = probe !== undefined;
  const hasInputParser = typeof workflow.input === "function";
  const probedStepsById = new Map<string, ProbeStepReport>();
  for (const step of probe?.steps ?? []) {
    probedStepsById.set(step.nodeId, step);
  }

  const ranCheckSteps = probePlan.probeableCheckNodes
    .map((id) => probedStepsById.get(id))
    .filter((s): s is ProbeStepReport => s !== undefined);
  const ranWorktreeSteps = probePlan.probeableWorktreeNodes
    .map((id) => probedStepsById.get(id))
    .filter((s): s is ProbeStepReport => s !== undefined);
  const ranBrowserSteps = probePlan.probeableBrowserNodes
    .map((id) => probedStepsById.get(id))
    .filter((s): s is ProbeStepReport => s !== undefined);

  const checkRunHint = formatProbeRunHint(
    workflow,
    probePlan.suggestedCheckNodes,
    probePlan.checkUsesInput,
  );
  const worktreeRunHint = formatProbeRunHint(
    workflow,
    probePlan.suggestedWorktreeNodes,
    probePlan.worktreeUsesInput,
  );
  const browserRunHint = formatProbeRunHint(
    workflow,
    probePlan.suggestedBrowserNodes,
    probePlan.browserUsesInput,
  );

  // F-028: Input parser
  const inputStatus: RegistryCheckStatus = probeRan
    ? probe.inputValid
      ? "CHECKED (PASS)"
      : "CHECKED (FAIL)"
    : hasInputParser
      ? "NOT CHECKED"
      : "NOT APPLICABLE";
  const inputDetail = probeRan
    ? probe.inputValid
      ? "input parser accepted launch payload"
      : (probe.inputError ?? "input rejected")
    : hasInputParser
      ? `pass ${formatProbeRunHint(workflow, probePlan.suggestedNodes, true).replace(/^run with /, "")} to check`
      : "workflow declares no input() parser";

  // F-035: Base check/gate action
  let baseCheckStatus: RegistryCheckStatus;
  let baseCheckDetail: string;
  if (probePlan.probeableCheckNodes.length === 0) {
    baseCheckStatus = "NOT APPLICABLE";
    baseCheckDetail =
      probePlan.blockedCheckNodes.length > 0
        ? formatBlockedProbeReason("check node(s)", probePlan.blockedCheckNodes)
        : "workflow has no check/gate action nodes";
  } else if (ranCheckSteps.length === 0) {
    baseCheckStatus = "NOT CHECKED";
    baseCheckDetail = `${checkRunHint} on untouched base`;
  } else if (ranCheckSteps.some((s) => s.outcome === "failed")) {
    baseCheckStatus = "CHECKED (FAIL)";
    baseCheckDetail = "probe reported failure(s) on target checkout";
  } else {
    baseCheckStatus = "CHECKED (PASS)";
    baseCheckDetail = `probed check node(s) passed (${ranCheckSteps.map((s) => s.nodeId).join(", ")})`;
  }

  // F-037: Worktree action self-collision
  let worktreeStatus: RegistryCheckStatus;
  let worktreeDetail: string;
  if (probePlan.probeableWorktreeNodes.length === 0) {
    worktreeStatus = "NOT APPLICABLE";
    worktreeDetail =
      probePlan.blockedWorktreeNodes.length > 0
        ? formatBlockedProbeReason("worktree action(s)", probePlan.blockedWorktreeNodes)
        : "workflow has no worktree/checkout action nodes";
  } else if (ranWorktreeSteps.length === 0) {
    worktreeStatus = "NOT CHECKED";
    worktreeDetail = worktreeRunHint;
  } else if (ranWorktreeSteps.some((s) => s.outcome === "failed")) {
    worktreeStatus = "CHECKED (FAIL)";
    worktreeDetail = "probe reported failure(s) on target checkout";
  } else {
    worktreeStatus = "CHECKED (PASS)";
    worktreeDetail = `executed worktree action(s) (${ranWorktreeSteps.map((s) => s.nodeId).join(", ")})`;
  }

  // F-038/F-040: Browser / verification script on served page
  let browserStatus: RegistryCheckStatus;
  let browserDetail: string;
  if (probePlan.probeableBrowserNodes.length === 0) {
    browserStatus = "NOT APPLICABLE";
    browserDetail =
      probePlan.blockedBrowserNodes.length > 0
        ? formatBlockedProbeReason("browser node(s)", probePlan.blockedBrowserNodes)
        : "workflow has no browser verification action";
  } else if (ranBrowserSteps.length === 0) {
    browserStatus = "NOT CHECKED";
    browserDetail = `${browserRunHint} against built target`;
  } else {
    const failedBrowser = ranBrowserSteps.find((s) => s.outcome === "failed");
    if (failedBrowser) {
      browserStatus = "CHECKED (FAIL)";
      browserDetail = failedBrowser.error ?? `browser node "${failedBrowser.nodeId}" failed`;
    } else {
      browserStatus = "CHECKED (PASS)";
      browserDetail = `node "${ranBrowserSteps[0]?.nodeId}" passed`;
    }
  }

  return [
    {
      id: "F-028",
      class: "DRY-RUN",
      title: "Workflow input parser accepts launch input",
      status: inputStatus,
      detail: inputDetail,
    },
    {
      id: "F-035",
      class: "BASE-RUN",
      title: "Gate/check passes on untouched base commit",
      status: baseCheckStatus,
      detail: baseCheckDetail,
    },
    {
      id: "F-037",
      class: "BASE-RUN",
      title: "Worktree actions run without self-collision (e.g. lint + build)",
      status: worktreeStatus,
      detail: worktreeDetail,
    },
    {
      id: "F-038/F-040",
      class: "REAL-TARGET",
      title: "Browser / verification script passes on real served page",
      status: browserStatus,
      detail: browserDetail,
    },
    {
      id: "F-041",
      class: "STATIC",
      title: "Node outputs survive strict JSON round-trip (no undefined fields)",
      status:
        hasCode("json-roundtrip-undefined") ||
        hasCode("bare-return-undefined") ||
        hasCode("probe-json-roundtrip")
          ? "CHECKED (FAIL)"
          : "CHECKED (PASS)",
      detail:
        hasCode("json-roundtrip-undefined") ||
        hasCode("bare-return-undefined") ||
        hasCode("probe-json-roundtrip")
          ? "undefined field or bare return detected"
          : probeRan && probe.steps.length > 0
            ? "static scan + live assertJsonSerializable passed"
            : probePlan.suggestedNodes.length > 0
              ? "static return-object scan passed (pass --run for live round-trip)"
              : "static return-object scan passed",
    },
  ];
}

function canReachAgent(
  workflow: WorkflowDefinition,
  edgeByFrom: Map<string, WorkflowEdge>,
  startNode: string,
): boolean {
  const visited = new Set<string>();
  const queue = [startNode];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = workflow.nodes[id];
    if (!node) continue;
    if (node.nodeType === "agent") return true;
    const edge = edgeByFrom.get(id);
    if (!edge) continue;
    const targets = "to" in edge ? [edge.to] : Object.values(edge.switch.cases);
    for (const target of targets) {
      if (!visited.has(target)) queue.push(target);
    }
  }
  return false;
}

function identifyFixerAgents(
  workflow: WorkflowDefinition,
  edgeByFrom: Map<string, WorkflowEdge>,
  cycles: CycleInfo[],
): string[] {
  const fixers = new Set<string>();

  // 1. Agents explicitly named as repair/fix/recover/patch nodes.
  for (const [nodeId, node] of Object.entries(workflow.nodes)) {
    if (node.nodeType === "agent" && FIXER_NAME_PATTERN.test(nodeId)) {
      fixers.add(nodeId);
    }
  }

  // 2. Non-reviewer agents targeted directly by a $result.outcome=failed edge or retry switch.
  const cycleNodeSet = new Set(cycles.flatMap((c) => c.nodes));
  for (const edge of edgeByFrom.values()) {
    if (!("switch" in edge)) continue;
    const targets: string[] = [];
    if (edge.switch.on === "$result.outcome") {
      if (edge.switch.cases.failed) targets.push(edge.switch.cases.failed);
      if (edge.switch.cases.timed_out) targets.push(edge.switch.cases.timed_out);
    } else if (cycleNodeSet.has(edge.from)) {
      for (const [key, target] of Object.entries(edge.switch.cases)) {
        if (cycleNodeSet.has(target) && FIXER_NAME_PATTERN.test(key)) {
          targets.push(target);
        }
      }
    }
    for (const target of targets) {
      const node = workflow.nodes[target];
      if (node?.nodeType === "agent" && !REVIEWER_NAME_PATTERN.test(target)) {
        fixers.add(target);
      }
    }
  }

  return [...fixers];
}

function promptHasFixIntent(source: string): boolean {
  const cleaned = stripComments(source);
  const referencesContext = /\b(outputs|results|input)\b/.test(cleaned);
  const statesFixIntent =
    /\b(fix|repair|defect|error|fail|issue|broken|diagnose|resolve|recover)\b/i.test(cleaned);
  return referencesContext && statesFixIntent;
}

function applyCommittedApprovals(
  findings: InspectionFinding[],
  approvals: WorkflowApprovalExceptions,
): void {
  const allowSet = new Set(approvals.allowFindings);
  const tag = approvals.reason ? ` (${approvals.reason})` : "";
  for (const finding of findings) {
    if (finding.severity !== "error") continue;
    const byNode = finding.nodeId ? `${finding.code}:${finding.nodeId}` : undefined;
    if (allowSet.has(finding.code) || (byNode !== undefined && allowSet.has(byNode))) {
      finding.severity = "info";
      finding.message = `[APPROVED${tag}] ${finding.message}`;
    }
  }
}

const BROWSER_ACTION_PATTERN = /browser|playwright|visual|page/i;
const CHECK_ACTION_PATTERN = /check|lint|test|verify|validate|build|gate/i;
const WORKTREE_NAME_PATTERN = /worktree|build|lint|compile|typecheck/i;
const WORKTREE_SOURCE_PATTERN =
  /\b(worktree|git|npm|pnpm|yarn|cargo|vitest|eslint|oxlint|tsc|repo)\b|\bcwd\s*:/;

type ProbeCandidateBlocked = {
  nodeId: string;
  missingDeps: string[];
};

type ProbePlan = {
  suggestedNodes: string[];
  suggestedCheckNodes: string[];
  suggestedWorktreeNodes: string[];
  suggestedBrowserNodes: string[];
  suggestedUsesInput: boolean;
  checkUsesInput: boolean;
  worktreeUsesInput: boolean;
  browserUsesInput: boolean;
  probeableCheckNodes: string[];
  blockedCheckNodes: ProbeCandidateBlocked[];
  probeableWorktreeNodes: string[];
  blockedWorktreeNodes: ProbeCandidateBlocked[];
  probeableBrowserNodes: string[];
  blockedBrowserNodes: ProbeCandidateBlocked[];
};

function isDeterministicProbeNode(node: WorkflowNodeDefinition): boolean {
  if (node.nodeType === "compute" || node.nodeType === "notify") return true;
  if (node.nodeType === "action") return node.effect?.recovery !== "manual";
  return false;
}

function isOptionalAccess(source: string, start: number, end: number): boolean {
  const before = source.slice(Math.max(0, start - 160), start);
  const after = source.slice(end, Math.min(source.length, end + 80));

  // Direct optional chaining, nullish/logical fallback, short-circuit, ternary, or comparison.
  if (/^\s*(?:\?\.|\?\?|\|\||&&|\?(?!\.)|[!=]==?)/.test(after)) return true;
  if (/\btypeof\s+$/.test(before)) return true;

  // Guarded condition: `if (x)` or `Boolean(x)` or `if (!x)` (unless immediately throwing).
  if (/\bif\s*\(\s*$/.test(before) && /^\s*\)/.test(after)) return true;
  if (/\bBoolean\s*\(\s*$/.test(before) && /^\s*\)/.test(after)) return true;
  if (/\bif\s*\(\s*!\s*$/.test(before) && /^\s*\)/.test(after)) {
    const afterParen = after.replace(/^\s*\)\s*/, "");
    return !/^(?:\{\s*)?throw\b/.test(afterParen);
  }

  // RHS of a short-circuit guard on another outputs/results entry in the same statement.
  const stmtCut = Math.max(
    before.lastIndexOf(";"),
    before.lastIndexOf("{"),
    before.lastIndexOf("}"),
  );
  const stmtBefore = before.slice(stmtCut + 1);
  if (
    /\b(?:outputs|results)(?:\.[A-Za-z_$][\w$]*|\[\s*(?:"[^"]+"|'[^']+')\s*\])\s*&&/.test(
      stmtBefore,
    )
  ) {
    return true;
  }

  return false;
}

function callbackParamList(source: string): string {
  const parenIdx = source.indexOf("(");
  if (parenIdx === -1) return "";
  let depth = 0;
  for (let i = parenIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(parenIdx + 1, i);
    }
  }
  return "";
}

function callbackAcceptsContextField(
  source: string,
  field: "outputs" | "results" | "input",
): boolean {
  const params = callbackParamList(source).trim();
  if (!params) return false;
  // Destructured context parameter (`({ outputs, signal }) => ...` or `(shellRes, { outputs }) => ...`).
  if (params.includes("{")) {
    return new RegExp(`\\b${field}\\b`).test(params);
  }
  // Non-destructured context parameter (`(ctx) => ctx.outputs.foo`).
  return true;
}

function nodeReadsInput(
  nodeId: string,
  workflow: WorkflowDefinition,
  callbacksByNode: Map<string, NamedCallback[]>,
): boolean {
  const node = workflow.nodes[nodeId];
  if (!node) return false;
  const callbacks = callbacksByNode.get(nodeId) ?? extractNodeCallbacks(node);
  return callbacks.some(({ fn }) => {
    const source = stripComments(fn.toString());
    if (!callbackAcceptsContextField(source, "input")) return false;
    // Match `input` referenced inside the body (after parameter list).
    const arrowOrBrace = source.search(/=>|\{/);
    const body = arrowOrBrace === -1 ? source : source.slice(arrowOrBrace);
    return /\binput\b/.test(body);
  });
}

function findAssignedLocalVar(source: string, start: number, end: number): string | undefined {
  const before = source.slice(Math.max(0, start - 80), start);
  const after = source.slice(end, Math.min(source.length, end + 16));
  if (!/^\s*[;,\n}]/.test(after)) return undefined;
  const assignMatch = before.match(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/);
  return assignMatch?.[1];
}

function isLocalVarUsedRequired(after: string, varName: string): boolean {
  const pattern = new RegExp(`\\b${escapeRegExp(varName)}\\b`, "g");
  for (const match of after.matchAll(pattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const prevChar = start > 0 ? after[start - 1] : "";
    // Ignore property access on another object (`foo.varName`) or object literal key (`{ varName: 1 }`).
    if (prevChar === ".") continue;
    if (
      /^\s*:(?!\s*\/)/.test(after.slice(end, end + 10)) &&
      /[{\n,]\s*$/.test(after.slice(Math.max(0, start - 20), start))
    ) {
      continue;
    }
    if (!isOptionalAccess(after, start, end)) {
      return true;
    }
  }
  return false;
}

function extractRequiredOutputDeps(
  nodeId: string,
  callbacks: NamedCallback[],
  knownNodeIds: Set<string>,
): string[] {
  const required = new Set<string>();

  for (const { fn } of callbacks) {
    const source = stripComments(fn.toString());
    const acceptsOutputs = callbackAcceptsContextField(source, "outputs");
    const acceptsResults = callbackAcceptsContextField(source, "results");

    const memberPattern =
      /\b(outputs|results)(?:\.([A-Za-z_$][\w$]*)|\[\s*(?:"([^"]+)"|'([^']+)')\s*\])/g;
    for (const match of source.matchAll(memberPattern)) {
      const container = match[1];
      if (container === "outputs" && !acceptsOutputs) continue;
      if (container === "results" && !acceptsResults) continue;
      const dep = match[2] ?? match[3] ?? match[4];
      if (!dep || dep === nodeId || !knownNodeIds.has(dep)) continue;
      const start = match.index ?? 0;
      const end = start + match[0].length;
      // Workflow `outputs[id]` / `results[id]` entries are JSON data, never called directly as methods
      // (avoids colliding local `results.push(...)` with a node named `push`).
      if (/^\s*\(/.test(source.slice(end, end + 8))) continue;
      if (isOptionalAccess(source, start, end)) continue;

      const assignedVar = findAssignedLocalVar(source, start, end);
      if (assignedVar && !isLocalVarUsedRequired(source.slice(end), assignedVar)) {
        continue;
      }
      required.add(dep);
    }

    if (!acceptsOutputs) continue;
    const destructPattern = /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*outputs\b/g;
    for (const match of source.matchAll(destructPattern)) {
      const body = match[1] ?? "";
      const after = source.slice((match.index ?? 0) + match[0].length);
      for (const rawEntry of body.split(",")) {
        const entry = rawEntry.trim();
        if (!entry || entry.startsWith("...") || /=/.test(entry)) continue;
        const parts = entry.split(":").map((p) => p.trim());
        const propName = (parts[0] ?? "").replace(/^["']|["']$/g, "");
        const localName = parts[1] ?? propName;
        if (!propName || propName === nodeId || !knownNodeIds.has(propName)) continue;
        if (!localName || isLocalVarUsedRequired(after, localName)) {
          required.add(propName);
        }
      }
    }
  }

  return [...required].sort();
}

function isWorktreeActionNode(
  nodeId: string,
  node: ActionNodeDefinition,
  callbacks: NamedCallback[],
): boolean {
  const effectType = node.effect?.type ?? "";
  if (WORKTREE_NAME_PATTERN.test(nodeId) || WORKTREE_NAME_PATTERN.test(effectType)) {
    return true;
  }
  return callbacks.some(({ fn }) => WORKTREE_SOURCE_PATTERN.test(stripComments(fn.toString())));
}

function mergeOrderedNodes(lists: string[][]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const id of list) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

function buildProbePlan(
  workflow: WorkflowDefinition,
  callbacksByNode: Map<string, NamedCallback[]>,
): ProbePlan {
  const knownNodeIds = new Set(Object.keys(workflow.nodes));
  const depsByNode = new Map<string, string[]>();

  for (const [nodeId, node] of Object.entries(workflow.nodes)) {
    if (!isDeterministicProbeNode(node)) continue;
    const callbacks = callbacksByNode.get(nodeId) ?? extractNodeCallbacks(node);
    depsByNode.set(nodeId, extractRequiredOutputDeps(nodeId, callbacks, knownNodeIds));
  }

  type Resolution = { ok: true; order: string[] } | { ok: false; missingDeps: string[] };
  const memo = new Map<string, Resolution>();

  const resolvePlan = (nodeId: string, visiting = new Set<string>()): Resolution => {
    const cached = memo.get(nodeId);
    if (cached) return cached;
    const node = workflow.nodes[nodeId];
    if (!node || !isDeterministicProbeNode(node)) {
      return { ok: false, missingDeps: [nodeId] };
    }
    if (visiting.has(nodeId)) {
      return { ok: false, missingDeps: [nodeId] };
    }
    visiting.add(nodeId);

    const missing = new Set<string>();
    const prereqOrders: string[][] = [];
    for (const dep of depsByNode.get(nodeId) ?? []) {
      const sub = resolvePlan(dep, visiting);
      if (sub.ok) {
        prereqOrders.push(sub.order);
      } else {
        for (const m of sub.missingDeps) missing.add(m);
      }
    }
    visiting.delete(nodeId);

    const result: Resolution =
      missing.size > 0
        ? { ok: false, missingDeps: [...missing].sort() }
        : { ok: true, order: mergeOrderedNodes([...prereqOrders, [nodeId]]) };
    memo.set(nodeId, result);
    return result;
  };

  const probeableCheckNodes: string[] = [];
  const blockedCheckNodes: ProbeCandidateBlocked[] = [];
  const probeableWorktreeNodes: string[] = [];
  const blockedWorktreeNodes: ProbeCandidateBlocked[] = [];
  const probeableBrowserNodes: string[] = [];
  const blockedBrowserNodes: ProbeCandidateBlocked[] = [];

  const checkOrders: string[][] = [];
  const worktreeOrders: string[][] = [];
  const browserOrders: string[][] = [];

  for (const [nodeId, node] of Object.entries(workflow.nodes)) {
    if (node.nodeType !== "action" || node.effect?.recovery === "manual") continue;
    const effectType = node.effect?.type ?? "";
    const callbacks = callbacksByNode.get(nodeId) ?? extractNodeCallbacks(node);
    const isBrowser =
      BROWSER_ACTION_PATTERN.test(nodeId) || BROWSER_ACTION_PATTERN.test(effectType);
    const isCheck =
      !isBrowser && (CHECK_ACTION_PATTERN.test(nodeId) || CHECK_ACTION_PATTERN.test(effectType));
    const isWorktree = !isBrowser && isWorktreeActionNode(nodeId, node, callbacks);

    if (!isBrowser && !isCheck && !isWorktree) continue;
    const resolution = resolvePlan(nodeId);

    if (isBrowser) {
      if (resolution.ok) {
        probeableBrowserNodes.push(nodeId);
        browserOrders.push(resolution.order);
      } else {
        blockedBrowserNodes.push({ nodeId, missingDeps: resolution.missingDeps });
      }
    }
    if (isCheck) {
      if (resolution.ok) {
        probeableCheckNodes.push(nodeId);
        checkOrders.push(resolution.order);
      } else {
        blockedCheckNodes.push({ nodeId, missingDeps: resolution.missingDeps });
      }
    }
    if (isWorktree) {
      if (resolution.ok) {
        probeableWorktreeNodes.push(nodeId);
        worktreeOrders.push(resolution.order);
      } else {
        blockedWorktreeNodes.push({ nodeId, missingDeps: resolution.missingDeps });
      }
    }
  }

  const startNode = workflow.nodes[workflow.startAt];
  const startPrefix: string[] = [];
  if (startNode?.nodeType === "compute") {
    const startRes = resolvePlan(workflow.startAt);
    if (startRes.ok) {
      startPrefix.push(...startRes.order);
    }
  }

  const hasProbeableActions =
    probeableCheckNodes.length > 0 ||
    probeableWorktreeNodes.length > 0 ||
    probeableBrowserNodes.length > 0;
  const includeStart = hasProbeableActions || typeof workflow.input === "function";

  const suggestedCheckNodes = mergeOrderedNodes([
    ...(probeableCheckNodes.length > 0 ? [startPrefix] : []),
    ...checkOrders,
  ]);
  const suggestedWorktreeNodes = mergeOrderedNodes([
    ...(probeableWorktreeNodes.length > 0 ? [startPrefix] : []),
    ...worktreeOrders,
  ]);
  const suggestedBrowserNodes = mergeOrderedNodes([
    ...(probeableBrowserNodes.length > 0 ? [startPrefix] : []),
    ...browserOrders,
  ]);
  const suggestedNodes = mergeOrderedNodes([
    ...(includeStart ? [startPrefix] : []),
    ...checkOrders,
    ...worktreeOrders,
    ...browserOrders,
  ]);

  const anyUsesInput = (nodeIds: string[]) =>
    nodeIds.some((id) => nodeReadsInput(id, workflow, callbacksByNode));

  return {
    suggestedNodes,
    suggestedCheckNodes,
    suggestedWorktreeNodes,
    suggestedBrowserNodes,
    suggestedUsesInput: anyUsesInput(suggestedNodes),
    checkUsesInput: anyUsesInput(suggestedCheckNodes),
    worktreeUsesInput: anyUsesInput(suggestedWorktreeNodes),
    browserUsesInput: anyUsesInput(suggestedBrowserNodes),
    probeableCheckNodes,
    blockedCheckNodes,
    probeableWorktreeNodes,
    blockedWorktreeNodes,
    probeableBrowserNodes,
    blockedBrowserNodes,
  };
}

function nodeDisplayKind(node: WorkflowNodeDefinition): string {
  if (node.nodeType === "action") {
    return "exec" in node ? "shell" : "action";
  }
  if (node.nodeType === "checkpoint") {
    return node.humanDecision ? "humanDecision" : "checkpoint";
  }
  return node.nodeType;
}

function outcomeHandling(edge: WorkflowEdge | undefined): {
  handlesFailure: boolean;
  handlesTimeout: boolean;
} {
  if (!edge || "to" in edge || edge.switch.on !== "$result.outcome") {
    return { handlesFailure: false, handlesTimeout: false };
  }
  const cases = edge.switch.cases;
  return {
    handlesFailure: Object.hasOwn(cases, "failed"),
    handlesTimeout: Object.hasOwn(cases, "timed_out"),
  };
}

function inspectGateNode(
  nodeId: string,
  node: CheckpointNodeDefinition,
  edge: WorkflowEdge | undefined,
  gates: GateInfo[],
  findings: InspectionFinding[],
  judges: EnforcementJudge[],
): void {
  const hd = node.humanDecision;
  if (!hd) {
    gates.push({
      nodeId,
      kind: "checkpoint",
      choices: [],
      hasTimeout: node.timeoutMs !== undefined && node.timeoutMs !== null,
      choiceTargets: {},
      missingChoiceEdges: [],
    });
    judges.push({ nodeId, kind: "gate", detail: "checkpoint" });
    if (node.timeoutMs === undefined || node.timeoutMs === null) {
      findings.push({
        severity: "info",
        code: "gate-no-timeout",
        nodeId,
        message: `Checkpoint "${nodeId}" has no timeout and waits indefinitely for input.`,
      });
    }
    return;
  }

  const choices = Object.keys(hd.choices);
  const choiceTargets: Record<string, string | null> = {};
  const missingChoiceEdges: string[] = [];

  const switchesOnChoice =
    edge !== undefined &&
    "switch" in edge &&
    (edge.switch.on === "$.response.choice" ||
      edge.switch.on === "$output.response.choice" ||
      edge.switch.on === "$.choice" ||
      edge.switch.on === "$output.choice");

  for (const choiceKey of choices) {
    if (edge && "to" in edge) {
      choiceTargets[choiceKey] = edge.to;
    } else if (switchesOnChoice && edge && "switch" in edge) {
      const target = edge.switch.cases[choiceKey] ?? null;
      choiceTargets[choiceKey] = target;
      if (target === null) {
        missingChoiceEdges.push(choiceKey);
      }
    } else {
      choiceTargets[choiceKey] = null;
    }
  }

  const hasTimeout = hd.onTimeout !== undefined;
  gates.push({
    nodeId,
    kind: "humanDecision",
    audience: typeof hd.audience === "string" ? hd.audience : "<dynamic>",
    choices,
    hasTimeout,
    choiceTargets,
    missingChoiceEdges,
  });
  judges.push({
    nodeId,
    kind: "gate",
    detail: `humanDecision [${choices.join(", ")}]`,
  });

  if (missingChoiceEdges.length > 0) {
    findings.push({
      severity: "error",
      code: "gate-missing-choice-edge",
      nodeId,
      message: `Human decision "${nodeId}" declares choice(s) [${missingChoiceEdges.join(", ")}] with no matching switch case (will crash at runtime if chosen).`,
    });
  }
  if (!hasTimeout) {
    findings.push({
      severity: "info",
      code: "gate-no-timeout",
      nodeId,
      message: `Human decision "${nodeId}" has no onTimeout fallback and waits indefinitely.`,
    });
  }
}

function inspectActionNode(
  nodeId: string,
  node: ActionNodeDefinition,
  handlesFailure: boolean,
  handlesTimeout: boolean,
  effects: EffectInfo[],
  findings: InspectionFinding[],
): void {
  const actionKind = "exec" in node ? "shell" : "function";
  const recovery = node.effect?.recovery ?? "none";
  effects.push({
    nodeId,
    actionKind,
    ...(node.effect?.type === undefined ? {} : { effectType: node.effect.type }),
    recovery,
    handlesFailure,
    handlesTimeout,
  });

  if (recovery === "manual") {
    findings.push({
      severity: "info",
      code: "manual-effect-hardstop",
      nodeId,
      message: `${actionKind === "shell" ? "Shell" : "Action"} "${nodeId}" uses manualEffect("${node.effect?.type ?? ""}") — an interrupted/uncertain exit requires manual recovery.`,
    });
  } else if (recovery === "none") {
    findings.push({
      severity: "info",
      code: "untracked-action-effect",
      nodeId,
      message: `${actionKind === "shell" ? "Shell" : "Action"} "${nodeId}" declares no effect (idempotentEffect/manualEffect).`,
    });
  }

  if (!handlesFailure) {
    findings.push({
      severity: "info",
      code: "unhandled-failure",
      nodeId,
      message: `${actionKind === "shell" ? "Shell" : "Action"} "${nodeId}" has no $result.outcome "failed" edge — errors hard-stop the run.`,
    });
  } else if (!handlesTimeout) {
    findings.push({
      severity: "info",
      code: "unhandled-timeout",
      nodeId,
      message: `${actionKind === "shell" ? "Shell" : "Action"} "${nodeId}" handles "failed" but not "timed_out" on $result.outcome.`,
    });
  }
}

function inspectAgentNode(
  nodeId: string,
  node: AgentNodeDefinition,
  handlesFailure: boolean,
  handlesTimeout: boolean,
  agents: AgentInfo[],
  findings: InspectionFinding[],
  judges: EnforcementJudge[],
): void {
  const hasValidate = "validate" in node && typeof node.validate === "function";
  const isAssistantMessage =
    typeof node.expectedOutput === "object" &&
    node.expectedOutput !== null &&
    node.expectedOutput.kind === "assistant-message";

  agents.push({
    nodeId,
    agent: node.agent ?? "pi",
    ...(node.model === undefined ? {} : { model: node.model }),
    ...(node.allowedTools === undefined ? {} : { allowedTools: [...node.allowedTools] }),
    ...(node.remote?.host === undefined ? {} : { remoteHost: node.remote.host }),
    hasValidate,
    handlesFailure,
    handlesTimeout,
  });

  if (hasValidate) {
    judges.push({ nodeId, kind: "validate", detail: "agent.validate()" });
  } else if (!isAssistantMessage) {
    findings.push({
      severity: "info",
      code: "agent-no-validate",
      nodeId,
      message: `Agent "${nodeId}" has no validate() callback.`,
    });
  }

  if (node.allowedTools?.some((tool) => BROAD_TOOLS.has(tool))) {
    findings.push({
      severity: "info",
      code: "agent-broad-tools",
      nodeId,
      message: `Agent "${nodeId}" allows unrestricted shell tool (${node.allowedTools.filter((t) => BROAD_TOOLS.has(t)).join(", ")}).`,
    });
  }

  if (!handlesFailure) {
    findings.push({
      severity: "info",
      code: "unhandled-failure",
      nodeId,
      message: `Agent "${nodeId}" has no $result.outcome "failed" edge — errors hard-stop the run.`,
    });
  } else if (!handlesTimeout) {
    findings.push({
      severity: "info",
      code: "unhandled-timeout",
      nodeId,
      message: `Agent "${nodeId}" handles "failed" but not "timed_out" on $result.outcome.`,
    });
  }
}

type NamedCallback = { name: string; fn: (...args: never[]) => unknown };

function extractNodeCallbacks(node: WorkflowNodeDefinition): NamedCallback[] {
  const raw: Array<[string, unknown]> = [];
  if (node.nodeType === "compute") {
    raw.push(["run", (node as ComputeNodeDefinition).run]);
  } else if (node.nodeType === "action") {
    if ("exec" in node) {
      raw.push(["exec", node.exec], ["parse", node.parse]);
    } else {
      raw.push(["run", node.run]);
    }
  } else if (node.nodeType === "agent") {
    raw.push(["prompt", node.prompt]);
    if ("validate" in node) raw.push(["validate", node.validate]);
  } else if (node.nodeType === "checkpoint") {
    raw.push(["run", node.run]);
    if (node.humanDecision) raw.push(["humanDecision.request", node.humanDecision.request]);
  } else if (node.nodeType === "notify") {
    raw.push(["message", node.message]);
  }
  return raw
    .filter(
      (entry): entry is [string, (...args: never[]) => unknown] => typeof entry[1] === "function",
    )
    .map(([name, fn]) => ({ name, fn }));
}

function collectWorkflowCallbacks(
  workflow: WorkflowDefinition,
  prefix = "",
  target = new Map<string, NamedCallback[]>(),
): Map<string, NamedCallback[]> {
  for (const [nodeId, node] of Object.entries(workflow.nodes)) {
    const fullId = prefix ? `${prefix}/${nodeId}` : nodeId;
    const cbs = extractNodeCallbacks(node);
    if (cbs.length > 0) target.set(fullId, cbs);
  }
  for (const [mountId, includeDef] of Object.entries(workflow.includes ?? {})) {
    if (typeof includeDef.workflow !== "string") {
      const nextPrefix = prefix ? `${prefix}/${mountId}` : mountId;
      collectWorkflowCallbacks(includeDef.workflow, nextPrefix, target);
    }
  }
  return target;
}

function scanThrowsFromCallbacks(nodeId: string, callbacks: NamedCallback[]): ThrowSite[] {
  const sites: ThrowSite[] = [];
  const throwPattern = /\bthrow\s+[^;\n}]+/g;
  for (const { name, fn } of callbacks) {
    const matches = fn.toString().match(throwPattern);
    if (!matches) continue;
    for (const raw of matches) {
      const snippet = raw.replace(/\s+/g, " ").trim().slice(0, 90);
      sites.push({ nodeId, callback: name, snippet });
    }
  }
  return sites;
}

function checkBareUndefinedReturns(
  nodeId: string,
  callbacks: NamedCallback[],
  findings: InspectionFinding[],
): void {
  const outputCallbacks = callbacks.filter((c) => ["run", "parse", "validate"].includes(c.name));
  // Matches bare `return;` or `return undefined;` while ignoring nested helper callbacks
  // by only checking functions that do not define inner `function` declarations.
  const bareReturnPattern = /\breturn\s*(?:;|undefined\s*[;}\n])/;
  for (const { name, fn } of outputCallbacks) {
    const source = stripComments(fn.toString());
    if (bareReturnPattern.test(source)) {
      findings.push({
        severity: "error",
        code: "bare-return-undefined",
        nodeId,
        message: `Node "${nodeId}.${name}" contains a bare \`return;\` or \`return undefined;\` — returning undefined fails strict JSON round-trip and aborts the run.`,
      });
    }
  }
}

function checkUnwelcomedSwitchRoutes(
  nodeId: string,
  edge: Extract<WorkflowEdge, { switch: unknown }>,
  callbacks: NamedCallback[],
  findings: InspectionFinding[],
): void {
  const on = edge.switch.on;
  if (on.startsWith("$result.")) return;
  const normalized = on.startsWith("$output.") ? `$.${on.slice("$output.".length)}` : on;
  const fieldPath = normalized.startsWith("$.") ? normalized.slice(2) : null;
  if (!fieldPath || fieldPath.includes(".")) return;

  const validCases = new Set(Object.keys(edge.switch.cases));
  const outputCallbacks = callbacks.filter((c) => ["run", "parse", "validate"].includes(c.name));
  // Match `<field>: "literal"` or `<field>: 'literal'` inside callback source.
  const propPattern = new RegExp(
    `\\b${escapeRegExp(fieldPath)}\\s*:\\s*(?:"([^"\\n]+)"|'([^'\\n]+)')`,
    "g",
  );

  const unwelcomed = new Set<string>();
  for (const { fn } of outputCallbacks) {
    const source = stripComments(fn.toString());
    for (const match of source.matchAll(propPattern)) {
      const value = match[1] ?? match[2];
      if (value !== undefined && !validCases.has(value)) {
        unwelcomed.add(value);
      }
    }
  }

  for (const badValue of unwelcomed) {
    findings.push({
      severity: "error",
      code: "unwelcomed-switch-route",
      nodeId,
      message: `Node "${nodeId}" can return ${fieldPath}=${JSON.stringify(badValue)}, which has no matching case in switch [${[...validCases].join(", ")}] — nothing welcomes this route and the run will abort.`,
    });
  }
}

function checkUndefinedObjectReturns(
  nodeId: string,
  callbacks: NamedCallback[],
  optionalUpstream: Set<string>,
  findings: InspectionFinding[],
): void {
  const outputCallbacks = callbacks.filter((c) => ["run", "parse", "validate"].includes(c.name));
  const reported = new Set<string>();

  for (const { name, fn } of outputCallbacks) {
    const source = stripComments(fn.toString());
    // If the callback explicitly strips undefined via JSON.parse(JSON.stringify(...)), skip.
    if (/JSON\.parse\s*\(\s*JSON\.stringify\s*\(/.test(source)) continue;

    // 1. Property explicitly assigned `undefined` (e.g. `url: cond ? x : undefined` or `foo: undefined`)
    const explicitUndefPattern =
      /(\b[A-Za-z_$][\w$]*)\s*:\s*[^,}\n;]*?(?:\?\s*[^:}\n;]+:\s*undefined\b|\bundefined\b)/g;
    for (const match of source.matchAll(explicitUndefPattern)) {
      const prop = match[1];
      const expr = match[0];
      if (!prop || /\?\?/.test(expr)) continue;
      // Ignore `typeof x === "undefined"` or `x !== undefined` comparisons that are not the value itself.
      if (/[!=]==?\s*undefined\b/.test(expr) && !/:\s*undefined\b/.test(expr)) continue;
      const key = `explicit:${prop}`;
      if (reported.has(key)) continue;
      reported.add(key);
      findings.push({
        severity: "error",
        code: "json-roundtrip-undefined",
        nodeId,
        message: `Node "${nodeId}.${name}" can produce \`${prop}: undefined\` — PIW rejects undefined object properties in strict JSON round-trip.`,
      });
    }

    // 2. Property value using optional chaining `?.` without `??`, `||`, or boolean comparison
    const optChainPattern = /(\b[A-Za-z_$][\w$]*)\s*:\s*([^,}\n;]*\?\.[^,}\n;]*)/g;
    for (const match of source.matchAll(optChainPattern)) {
      const prop = match[1];
      const expr = match[2];
      if (!prop || !expr) continue;
      if (/\?\?|\|\||\?[^.]|[!=]==?|[<>]=?|^\s*!|\bBoolean\s*\(/.test(expr)) continue;
      const key = `optchain:${prop}`;
      if (reported.has(key)) continue;
      reported.add(key);
      findings.push({
        severity: "error",
        code: "json-roundtrip-undefined",
        nodeId,
        message: `Node "${nodeId}.${name}" sets \`${prop}: ${expr.trim()}\` via optional chaining without a fallback — evaluates to \`undefined\` and crashes strict JSON round-trip when absent.`,
      });
    }

    // 3. Property value directly forwarding a path-optional `outputs.<upstream>` without fallback
    if (optionalUpstream.size > 0) {
      const outputRefPattern = /(\b[A-Za-z_$][\w$]*)\s*:\s*outputs\.([A-Za-z_$][\w$]*)([^,}\n;]*)/g;
      for (const match of source.matchAll(outputRefPattern)) {
        const prop = match[1];
        const upstream = match[2];
        const tail = match[3] ?? "";
        if (!prop || !upstream || !optionalUpstream.has(upstream)) continue;
        if (/\?\?|\|\|/.test(tail)) continue;
        const key = `optup:${prop}:${upstream}`;
        if (reported.has(key)) continue;
        reported.add(key);
        findings.push({
          severity: "error",
          code: "json-roundtrip-undefined",
          nodeId,
          message: `Node "${nodeId}.${name}" returns \`${prop}: outputs.${upstream}\`, but "${upstream}" is skipped or failed on at least one reachable path — \`outputs.${upstream}\` will be \`undefined\` and crash strict JSON round-trip.`,
        });
      }
    }
  }
}

/**
 * For each node N that appears on at least one completion path, compute upstream
 * nodes U that succeeded on SOME path to N (or are in the graph before N) but
 * did NOT succeed on EVERY path reaching N.
 */
function computeOptionalUpstream(completionPaths: WorkflowPath[]): Map<string, Set<string>> {
  const presentOnSome = new Map<string, Set<string>>();
  const presentOnAll = new Map<string, Set<string>>();

  for (const path of completionPaths) {
    const succeededSoFar = new Set<string>();
    for (let i = 0; i < path.steps.length; i += 1) {
      const step = path.steps[i];
      if (!step) continue;
      const nodeId = step.nodeId;

      // Record which upstream nodes succeeded before entering nodeId on this path.
      const someSet = presentOnSome.get(nodeId) ?? new Set<string>();
      for (const up of succeededSoFar) someSet.add(up);
      presentOnSome.set(nodeId, someSet);

      const allSet = presentOnAll.get(nodeId);
      if (!allSet) {
        presentOnAll.set(nodeId, new Set(succeededSoFar));
      } else {
        for (const existing of allSet) {
          if (!succeededSoFar.has(existing)) allSet.delete(existing);
        }
      }

      // A node only populates `outputs[nodeId]` if the next step did NOT leave via failed/timed_out.
      const nextStep = path.steps[i + 1];
      const failedNext =
        nextStep?.via === "$result.outcome=failed" || nextStep?.via === "$result.outcome=timed_out";
      if (!failedNext) {
        succeededSoFar.add(nodeId);
      }
    }
  }

  const optionalByNode = new Map<string, Set<string>>();
  for (const [nodeId, someSet] of presentOnSome.entries()) {
    const allSet = presentOnAll.get(nodeId) ?? new Set<string>();
    const optional = new Set<string>();
    for (const up of someSet) {
      if (!allSet.has(up)) optional.add(up);
    }
    if (optional.size > 0) optionalByNode.set(nodeId, optional);
  }
  return optionalByNode;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function analyzePaths(
  workflow: WorkflowDefinition,
  edgeByFrom: Map<string, WorkflowEdge>,
  throws: ThrowSite[],
  maxPaths: number,
): PathAnalysis {
  const throwingNodes = new Set(throws.map((t) => t.nodeId));
  const transitions: StateTransition[] = [];
  const outgoing = new Map<string, StateTransition[]>();
  const terminalNodes: string[] = [];

  for (const [nodeId, node] of Object.entries(workflow.nodes)) {
    const nodeTransitions: StateTransition[] = [];
    const edge = edgeByFrom.get(nodeId);
    const { handlesFailure } = outcomeHandling(edge);

    if (!edge) {
      terminalNodes.push(nodeId);
    } else if ("to" in edge) {
      nodeTransitions.push({ from: nodeId, event: "ok", to: edge.to, kind: "normal" });
    } else {
      for (const [caseKey, target] of Object.entries(edge.switch.cases)) {
        const isOutcome = edge.switch.on === "$result.outcome";
        const kind =
          isOutcome && caseKey === "failed"
            ? "failure"
            : isOutcome && caseKey === "timed_out"
              ? "timeout"
              : "switch";
        nodeTransitions.push({
          from: nodeId,
          event: `${edge.switch.on}=${caseKey}`,
          to: target,
          kind,
        });
      }
    }

    const canFail =
      node.nodeType === "agent" ||
      node.nodeType === "action" ||
      (node.nodeType === "compute" && throwingNodes.has(nodeId));

    if (canFail && !handlesFailure) {
      nodeTransitions.push({
        from: nodeId,
        event: "unhandled_failure",
        to: HARDSTOP_STATE,
        kind: "failure",
      });
    }

    outgoing.set(nodeId, nodeTransitions);
    transitions.push(...nodeTransitions);
  }

  const gateSet = new Set(
    Object.entries(workflow.nodes)
      .filter(([, n]) => n.nodeType === "checkpoint")
      .map(([id]) => id),
  );

  const completionPaths: WorkflowPath[] = [];
  const hardstopPaths: WorkflowPath[] = [];
  let truncated = false;

  const dfs = (
    current: string,
    steps: Array<{ nodeId: string; via?: string }>,
    usedEdges: Set<string>,
    gatesHit: string[],
  ): void => {
    if (completionPaths.length + hardstopPaths.length >= maxPaths) {
      truncated = true;
      return;
    }

    const nextGates = gateSet.has(current) ? [...gatesHit, current] : gatesHit;
    const edges = outgoing.get(current) ?? [];
    const normalEdges = edges.filter((t) => t.to !== HARDSTOP_STATE);

    if (normalEdges.length === 0) {
      completionPaths.push({
        outcome: "complete",
        steps,
        gates: nextGates,
      });
    }

    for (const t of edges) {
      if (completionPaths.length + hardstopPaths.length >= maxPaths) {
        truncated = true;
        return;
      }
      if (t.to === HARDSTOP_STATE) {
        hardstopPaths.push({
          outcome: "hardstop",
          steps: [...steps, { nodeId: HARDSTOP_STATE, via: t.event }],
          gates: nextGates,
          hardstopReason: `Unhandled failure at "${current}"`,
        });
        continue;
      }
      const edgeKey = `${t.from}->${t.to}:${t.event}`;
      if (usedEdges.has(edgeKey)) continue;
      usedEdges.add(edgeKey);
      dfs(t.to, [...steps, { nodeId: t.to, via: t.event }], usedEdges, nextGates);
      usedEdges.delete(edgeKey);
    }
  };

  dfs(workflow.startAt, [{ nodeId: workflow.startAt }], new Set<string>(), []);

  const chokepoints = computeChokepoints(completionPaths);
  const cycles = detectCycles(workflow, edgeByFrom);

  return {
    completionPaths,
    hardstopPaths,
    truncated,
    terminalNodes,
    chokepoints,
    cycles,
    transitions,
  };
}

function computeChokepoints(completionPaths: WorkflowPath[]): string[] {
  if (completionPaths.length === 0) return [];
  const first = completionPaths[0];
  if (!first) return [];
  const firstNodes = [...new Set(first.steps.map((s) => s.nodeId))];
  return firstNodes.filter((nodeId) =>
    completionPaths.every((p) => p.steps.some((s) => s.nodeId === nodeId)),
  );
}

function detectCycles(
  workflow: WorkflowDefinition,
  edgeByFrom: Map<string, WorkflowEdge>,
): CycleInfo[] {
  const adj = new Map<string, string[]>();
  for (const nodeId of Object.keys(workflow.nodes)) {
    const edge = edgeByFrom.get(nodeId);
    if (!edge) {
      adj.set(nodeId, []);
    } else if ("to" in edge) {
      adj.set(nodeId, [edge.to]);
    } else {
      adj.set(nodeId, [...new Set(Object.values(edge.switch.cases))]);
    }
  }

  const visited = new Set<string>();
  const stack: string[] = [];
  const stackIndex = new Map<string, number>();
  const seenKeys = new Set<string>();
  const cycles: CycleInfo[] = [];

  const visit = (nodeId: string): void => {
    visited.add(nodeId);
    stackIndex.set(nodeId, stack.length);
    stack.push(nodeId);

    for (const next of adj.get(nodeId) ?? []) {
      const idx = stackIndex.get(next);
      if (idx !== undefined) {
        const cycleNodes = stack.slice(idx);
        const minNode = [...cycleNodes].sort()[0] ?? cycleNodes[0] ?? "";
        const rotate = cycleNodes.indexOf(minNode);
        const canonical = [...cycleNodes.slice(rotate), ...cycleNodes.slice(0, rotate)];
        const key = canonical.join("->");
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          const cycleSet = new Set(cycleNodes);
          const hasExit = cycleNodes.some((n) =>
            (adj.get(n) ?? []).some((target) => !cycleSet.has(target)),
          );
          cycles.push({ nodes: [...cycleNodes, next], hasExit });
        }
      } else if (!visited.has(next)) {
        visit(next);
      }
    }

    stack.pop();
    stackIndex.delete(nodeId);
  };

  visit(workflow.startAt);
  return cycles;
}

/** Render the workflow's state machine (including hardstop transitions) as Mermaid stateDiagram-v2. */
export function renderInspectionMermaid(inspection: WorkflowInspection): string {
  const idMap = new Map<string, string>();
  const safeId = (raw: string): string => {
    if (raw === HARDSTOP_STATE) return "HARDSTOP";
    const existing = idMap.get(raw);
    if (existing) return existing;
    const id = `n_${raw.replace(/[^A-Za-z0-9_]/g, "_")}`;
    idMap.set(raw, id);
    return id;
  };

  const lines = ["stateDiagram-v2", `  [*] --> ${safeId(inspection.startAt)}`];
  const declared = new Set<string>();
  const declare = (raw: string) => {
    const id = safeId(raw);
    if (declared.has(id)) return;
    declared.add(id);
    if (raw === HARDSTOP_STATE) {
      lines.push(`  state "HARDSTOP (unhandled failure)" as HARDSTOP`);
    } else if (id !== raw) {
      lines.push(`  state "${raw}" as ${id}`);
    }
  };

  for (const t of inspection.paths.transitions) {
    declare(t.from);
    declare(t.to);
    lines.push(`  ${safeId(t.from)} --> ${safeId(t.to)}: ${t.event}`);
  }
  for (const terminal of inspection.paths.terminalNodes) {
    declare(terminal);
    lines.push(`  ${safeId(terminal)} --> [*]`);
  }
  return lines.join("\n");
}
