import { randomUUID } from "node:crypto";
import type { WorkflowClient } from "../client/client.js";
import { materializeRunView } from "../client/materialize.js";
import type { JsonValue } from "../state/json.js";
import { errorMessage } from "../workflows/errors.js";

export type RunCommandName = "runs" | "run" | "pause" | "resume" | "cancel";

export interface RunCommandIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** The part of the workflow client these commands use. */
export type RunCommandClient = Pick<
  WorkflowClient,
  "getRun" | "request" | "requestDurable" | "watchRuns" | "hydrateContent" | "close"
>;

export interface RunCommandDeps {
  /** Gives a client with the server running. Injected so tests can provide a fake client. */
  connect: () => Promise<RunCommandClient>;
}

type Rec = Record<string, unknown>;

const CONTROL_OPERATIONS = {
  pause: "run.pause",
  resume: "run.resume",
  cancel: "run.cancel",
} as const;

/**
 * `runs --json`, `run <id> --json`, `pause|resume|cancel <id> [--json]`.
 * In JSON mode every result, including a failure, is one JSON document on stdout and a failure
 * exits 1. Returns the process exit code.
 */
export async function runRunCommand(
  command: Exclude<RunCommandName, "run"> | "run",
  runId: string | undefined,
  json: boolean,
  io: RunCommandIo,
  deps: RunCommandDeps,
): Promise<number> {
  try {
    const client = await deps.connect();
    try {
      if (command === "runs") {
        io.stdout(`${JSON.stringify(summarizeRuns(await firstRunsEvent(client)))}\n`);
        return 0;
      }
      const id = runId as string;
      if (command === "run") {
        const view = await client.getRun(id);
        if (view === null) throw new Error(`Workflow run not found: ${id}`);
        io.stdout(`${JSON.stringify(summarizeRun(await materializeRunView(client, view)))}\n`);
        return 0;
      }
      return await control(client, command, id, json, io);
    } finally {
      await client.close();
    }
  } catch (error) {
    if (json) io.stdout(`${JSON.stringify({ ok: false, error: errorMessage(error) })}\n`);
    else io.stderr(`${errorMessage(error)}\n`);
    return 1;
  }
}

async function control(
  client: RunCommandClient,
  action: "pause" | "resume" | "cancel",
  runId: string,
  json: boolean,
  io: RunCommandIo,
): Promise<number> {
  const idempotencyKey = randomUUID();
  const response = await client.requestDurable({
    operation: CONTROL_OPERATIONS[action],
    requestId: `${action}-${idempotencyKey}`,
    idempotencyKey,
    runId,
  });
  const ok = response.outcome === "accepted" || response.outcome === "adopted";
  if (json) {
    io.stdout(
      `${JSON.stringify({
        ok,
        action,
        runId,
        outcome: response.outcome,
        receipt: response.receipt ?? null,
        ...(response.error === undefined ? {} : { error: response.error }),
      })}\n`,
    );
  } else if (ok) {
    io.stdout(`Run ${runId}: ${action} ${response.outcome}.\n`);
  } else {
    io.stderr(`${response.error ?? `Workflow server returned ${response.outcome}`}\n`);
  }
  return ok ? 0 : 1;
}

/**
 * `message <runId> <text> [--queue] [--json]`: send an operator message to the run's live agent
 * step (`step.message`). Returns the process exit code.
 */
export async function runMessageCommand(
  runId: string,
  text: string,
  mode: "interrupt" | "queue",
  json: boolean,
  io: RunCommandIo,
  deps: RunCommandDeps,
): Promise<number> {
  try {
    const client = await deps.connect();
    try {
      // Not durable, as `WorkflowClient.sendStepMessage`: a retry would deliver the message twice.
      const response = await client.request({
        operation: "step.message",
        runId,
        payload: { text, mode },
      });
      const ok = response.outcome === "accepted";
      if (json) {
        io.stdout(
          `${JSON.stringify({
            ok,
            action: "message",
            runId,
            mode,
            outcome: response.outcome,
            receipt: response.receipt ?? null,
            ...(response.error === undefined ? {} : { error: response.error }),
          })}\n`,
        );
      } else if (ok) {
        const node = str(rec(response.receipt).nodeId);
        io.stdout(`Run ${runId}: message sent (${mode})${node === null ? "" : ` to ${node}`}.\n`);
      } else {
        io.stderr(`${response.error ?? `Workflow server returned ${response.outcome}`}\n`);
      }
      return ok ? 0 : 1;
    } finally {
      await client.close();
    }
  } catch (error) {
    if (json) io.stdout(`${JSON.stringify({ ok: false, error: errorMessage(error) })}\n`);
    else io.stderr(`${errorMessage(error)}\n`);
    return 1;
  }
}

/** The first snapshot the server sends for the run list: an array of run summaries. */
export async function firstSubscriptionEvent(
  subscribe: (listener: (event: { payload: JsonValue }) => void) => Promise<() => Promise<void>>,
): Promise<JsonValue> {
  let resolveEvent!: (value: JsonValue) => void;
  const event = new Promise<JsonValue>((resolve) => {
    resolveEvent = resolve;
  });
  const unsubscribe = await subscribe((received) => resolveEvent(received.payload));
  try {
    return await event;
  } finally {
    await unsubscribe();
  }
}

async function firstRunsEvent(client: RunCommandClient): Promise<JsonValue> {
  return await firstSubscriptionEvent((listener) => client.watchRuns(listener));
}

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const rec = (value: unknown): Rec =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : {};

/** Stable, small projection of the run list. */
export function summarizeRuns(payload: JsonValue): JsonValue[] {
  const items = Array.isArray(payload) ? payload : [];
  return items.map((item) => {
    const run = rec(item);
    const display = rec(run.display);
    const manifest = rec(run.manifest);
    return {
      runId: str(run.runId),
      workflowName: str(run.workflowName),
      status: str(display.status),
      controls: Array.isArray(display.controls) ? display.controls : [],
      reason: str(display.reason),
      live: run.live === true,
      possiblyInterrupted: run.possiblyInterrupted === true,
      originSessionId: str(run.originSessionId),
      workflowSource: str(rec(manifest.workflowSource).path),
      createdAt: str(run.createdAt),
      startedAt: str(manifest.startedAt),
      finishedAt: str(manifest.finishedAt),
      updatedAt: str(run.updatedAt),
    };
  });
}

/** Stable projection of one materialized run view. */
export function summarizeRun(view: JsonValue): JsonValue {
  const run = rec(view);
  const display = rec(run.display);
  const state = rec(run.state);
  const manifest = rec(run.manifest);
  const queue = rec(run.queue);
  const binding = rec(rec(run.session).binding);
  const steps = Array.isArray(state.steps) ? state.steps.map(rec) : [];
  const currentNode = str(state.currentNode);
  const waitingOn = str(state.waitingOn);
  const snapshotNodes = rec(rec(run.workflow).nodes);
  const request = isDecisionRequest(state.finalOutput) ? state.finalOutput : null;
  return {
    runId: str(run.runId),
    workflowName: str(state.workflowName) ?? str(queue.workflowName),
    status: str(display.status),
    controls: Array.isArray(display.controls) ? display.controls : [],
    reason: str(display.reason),
    paused: state.paused === true,
    live: run.live === true,
    possiblyInterrupted: run.possiblyInterrupted === true,
    originSessionId: str(queue.originSessionId),
    cwd: str(binding.cwd),
    workflowSource: str(rec(manifest.workflowSource).path) ?? str(queue.workflowSourceRef),
    createdAt: str(queue.createdAt),
    startedAt: str(state.startedAt),
    finishedAt: str(state.finishedAt),
    updatedAt: str(state.updatedAt),
    currentNode,
    waitingOn,
    statusDetail: str(state.statusDetail),
    nodes: summarizeNodes(steps, snapshotNodes, currentNode, waitingOn),
    error: str(state.error),
    finalOutput: request === null ? ((state.finalOutput ?? null) as JsonValue) : null,
    pending: summarizePending(run.interaction, waitingOn, snapshotNodes, request),
  };
}

function isDecisionRequest(value: unknown): value is JsonValue {
  return rec(value).schema === "pi-workflows.human-decision-request.v1";
}

/** Executed nodes in run order, then the rest of the definition as pending. */
function summarizeNodes(
  steps: Rec[],
  snapshotNodes: Rec,
  currentNode: string | null,
  waitingOn: string | null,
): JsonValue[] {
  const order: string[] = [];
  for (const step of steps) {
    const id = str(step.nodeId);
    if (id !== null && !order.includes(id)) order.push(id);
  }
  for (const id of [currentNode, waitingOn]) {
    if (id !== null && !order.includes(id)) order.push(id);
  }
  for (const id of Object.keys(snapshotNodes)) if (!order.includes(id)) order.push(id);
  return order.map((id) => {
    const attempts = steps.filter((step) => step.nodeId === id);
    const last = attempts.at(-1);
    const status =
      id === currentNode
        ? "running"
        : id === waitingOn
          ? "waiting"
          : last === undefined
            ? "pending"
            : last.outcome === "ok"
              ? "ok"
              : (str(last.outcome) ?? "failed");
    const durationMs =
      last === undefined
        ? NaN
        : Date.parse(String(last.finishedAt)) - Date.parse(String(last.startedAt));
    return {
      id,
      type: str(last?.nodeType) ?? str(rec(snapshotNodes[id]).nodeType),
      status,
      attempts: attempts.length,
      durationMs: Number.isFinite(durationMs) ? durationMs : null,
      error: str(last?.error),
    };
  });
}

/** The gate or decision that holds the run, or null. */
function summarizePending(
  interaction: unknown,
  waitingOn: string | null,
  snapshotNodes: Rec,
  request: JsonValue | null,
): JsonValue {
  const live = interaction === null || interaction === undefined ? null : rec(interaction);
  if (live === null && waitingOn === null) return null;
  const decision = waitingOn === null ? null : rec(snapshotNodes[waitingOn]).humanDecision;
  const choices = rec(rec(decision).choices);
  return {
    nodeId: waitingOn,
    kind: live === null ? null : str(live.kind),
    requestId: live === null ? null : str(live.requestId),
    audience: decision === undefined || decision === null ? null : str(rec(decision).audience),
    choices:
      decision === undefined || decision === null
        ? null
        : Object.entries(choices).map(([value, choice]) => ({
            value,
            label: str(rec(choice).label) ?? value,
          })),
    contract: live === null ? null : ((live.contract ?? null) as JsonValue),
    request,
  };
}
