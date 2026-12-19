import { compileWorkflowDefinition, isCompiledWorkflow } from "./composition.js";
import { validateWorkflowDefinition } from "./graph.js";
import type {
  ActionNodeDefinition,
  AgentNodeDefinition,
  CheckpointNodeDefinition,
  ComputeNodeDefinition,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowEffectRecovery,
  WorkflowNodeDefinition,
} from "./types.js";

export type InspectionSeverity = "error" | "warn" | "info";

export type InspectionFindingCode =
  | "gate-missing-choice-edge"
  | "gate-no-timeout"
  | "manual-effect-hardstop"
  | "untracked-action-effect"
  | "unhandled-failure"
  | "unhandled-timeout"
  | "explicit-throw"
  | "agent-no-validate"
  | "agent-broad-tools"
  | "cycle-unbounded"
  | "policy-max-gates"
  | "policy-no-manual-effects";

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

export type WorkflowInspectionOptions = {
  maxGates?: number;
  noManualEffects?: boolean;
  maxPaths?: number;
};

export type WorkflowInspection = {
  name: string;
  title?: string;
  startAt: string;
  maxSteps?: number;
  nodeCount: number;
  edgeCount: number;
  nodeTypes: Record<string, number>;
  gates: GateInfo[];
  effects: EffectInfo[];
  agents: AgentInfo[];
  throws: ThrowSite[];
  findings: InspectionFinding[];
  paths: PathAnalysis;
};

const HARDSTOP_STATE = "__HARDSTOP__";
const DEFAULT_MAX_PATHS = 250;
const BROAD_TOOLS = new Set(["Bash", "bash", "Shell", "shell", "Execute", "execute"]);

/**
 * Validate and deeply inspect a workflow definition: inventory all gates,
 * effects, agents, and explicit throws; flag missing safety/backup edges and
 * policy violations; and enumerate reachable state-machine paths.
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

  const throwsByNode = collectWorkflowThrows(workflow);
  const nodeTypes: Record<string, number> = {};
  const gates: GateInfo[] = [];
  const effects: EffectInfo[] = [];
  const agents: AgentInfo[] = [];
  const throws: ThrowSite[] = [];
  const findings: InspectionFinding[] = [];

  for (const [nodeId, node] of Object.entries(executable.nodes)) {
    const kind = nodeDisplayKind(node);
    nodeTypes[kind] = (nodeTypes[kind] ?? 0) + 1;

    const nodeThrows = throwsByNode.get(nodeId) ?? scanNodeThrows(nodeId, node);
    throws.push(...nodeThrows);

    const edge = edgeByFrom.get(nodeId);
    const { handlesFailure, handlesTimeout } = outcomeHandling(edge);

    if (node.nodeType === "checkpoint") {
      inspectGateNode(nodeId, node, edge, gates, findings);
    } else if (node.nodeType === "action") {
      inspectActionNode(nodeId, node, handlesFailure, handlesTimeout, effects, findings);
    } else if (node.nodeType === "agent") {
      inspectAgentNode(nodeId, node, handlesFailure, handlesTimeout, agents, findings);
    } else if (node.nodeType === "compute") {
      if (nodeThrows.length > 0 && !handlesFailure) {
        findings.push({
          severity: "warn",
          code: "explicit-throw",
          nodeId,
          message: `Compute node "${nodeId}" can throw (${nodeThrows[0]?.snippet}) and has no $result.outcome failure edge.`,
        });
      }
    }
  }

  const paths = analyzePaths(executable, edgeByFrom, throws, options.maxPaths ?? DEFAULT_MAX_PATHS);

  for (const cycle of paths.cycles) {
    if (!cycle.hasExit || executable.maxSteps === undefined) {
      findings.push({
        severity: cycle.hasExit ? "info" : "error",
        code: "cycle-unbounded",
        ...(cycle.nodes[0] === undefined ? {} : { nodeId: cycle.nodes[0] }),
        message: cycle.hasExit
          ? `Cycle [${cycle.nodes.join(" -> ")}] has an exit edge, but workflow declares no explicit maxSteps bound.`
          : `Cycle [${cycle.nodes.join(" -> ")}] has no outgoing exit edge.`,
      });
    }
  }

  if (options.maxGates !== undefined && gates.length > options.maxGates) {
    findings.push({
      severity: "error",
      code: "policy-max-gates",
      message: `Policy violation: workflow has ${gates.length} gate(s), exceeding --max-gates ${options.maxGates}.`,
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

  return {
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
    gates,
    effects,
    agents,
    throws,
    findings,
    paths,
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
    if (node.timeoutMs === undefined || node.timeoutMs === null) {
      findings.push({
        severity: "info",
        code: "gate-no-timeout",
        nodeId,
        message: `Checkpoint "${nodeId}" has no timeout and will wait indefinitely for input.`,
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
      severity: "warn",
      code: "manual-effect-hardstop",
      nodeId,
      message: `${actionKind === "shell" ? "Shell" : "Action"} "${nodeId}" uses manualEffect("${node.effect?.type ?? ""}") — an interrupted/uncertain exit requires manual recovery and blocks automatic retry.`,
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
      severity: "warn",
      code: "unhandled-failure",
      nodeId,
      message: `${actionKind === "shell" ? "Shell" : "Action"} "${nodeId}" has no $result.outcome "failed" edge — any error hard-stops the run.`,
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

  if (!hasValidate && !isAssistantMessage) {
    findings.push({
      severity: "warn",
      code: "agent-no-validate",
      nodeId,
      message: `Agent "${nodeId}" has no validate() callback — empty or malformed output can pass downstream.`,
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
      severity: "warn",
      code: "unhandled-failure",
      nodeId,
      message: `Agent "${nodeId}" has no $result.outcome "failed" edge — an agent crash or validation failure hard-stops the run.`,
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

function collectWorkflowThrows(
  workflow: WorkflowDefinition,
  prefix = "",
  target = new Map<string, ThrowSite[]>(),
): Map<string, ThrowSite[]> {
  for (const [nodeId, node] of Object.entries(workflow.nodes)) {
    const fullId = prefix ? `${prefix}/${nodeId}` : nodeId;
    const sites = scanNodeThrows(fullId, node);
    if (sites.length > 0) target.set(fullId, sites);
  }
  for (const [mountId, includeDef] of Object.entries(workflow.includes ?? {})) {
    if (typeof includeDef.workflow !== "string") {
      const nextPrefix = prefix ? `${prefix}/${mountId}` : mountId;
      collectWorkflowThrows(includeDef.workflow, nextPrefix, target);
    }
  }
  return target;
}

function scanNodeThrows(nodeId: string, node: WorkflowNodeDefinition): ThrowSite[] {
  const callbacks: Array<[string, unknown]> = [];
  if (node.nodeType === "compute") {
    callbacks.push(["run", (node as ComputeNodeDefinition).run]);
  } else if (node.nodeType === "action") {
    if ("exec" in node) {
      callbacks.push(["exec", node.exec], ["parse", node.parse]);
    } else {
      callbacks.push(["run", node.run]);
    }
  } else if (node.nodeType === "agent") {
    callbacks.push(["prompt", node.prompt]);
    if ("validate" in node) callbacks.push(["validate", node.validate]);
  } else if (node.nodeType === "checkpoint") {
    callbacks.push(["run", node.run]);
    if (node.humanDecision) callbacks.push(["humanDecision.request", node.humanDecision.request]);
  } else if (node.nodeType === "notify") {
    callbacks.push(["message", node.message]);
  }

  const sites: ThrowSite[] = [];
  const throwPattern = /\bthrow\s+[^;\n}]+/g;
  for (const [name, fn] of callbacks) {
    if (typeof fn !== "function") continue;
    const source = fn.toString();
    const matches = source.match(throwPattern);
    if (!matches) continue;
    for (const raw of matches) {
      const snippet = raw.replace(/\s+/g, " ").trim().slice(0, 90);
      sites.push({ nodeId, callback: name, snippet });
    }
  }
  return sites;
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

  // Enumerate all simple paths (each directed edge used at most once per path,
  // allowing cycles to be traversed once without infinite recursion).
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

    // If this is a terminal node (no normal outgoing edge), record completion path.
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
