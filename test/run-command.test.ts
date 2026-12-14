import { describe, expect, it, vi } from "vitest";
import { CLIENT_PROTOCOL_SCHEMA, type ClientResponse } from "../src/client/protocol.js";
import { parseCliArgs } from "../src/viewer/cli.js";
import {
  runRunCommand,
  summarizeRun,
  type RunCommandClient,
  type RunCommandIo,
} from "../src/viewer/run-command.js";

function makeIo(): { io: RunCommandIo; stdout: () => string; stderr: () => string } {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (text) => {
        out += text;
      },
      stderr: (text) => {
        err += text;
      },
    },
    stdout: () => out,
    stderr: () => err,
  };
}

function response(outcome: ClientResponse["outcome"], extra: Partial<ClientResponse> = {}) {
  return {
    schema: CLIENT_PROTOCOL_SCHEMA,
    type: "response",
    requestId: "req-1",
    outcome,
    ...extra,
  } as ClientResponse;
}

const RUN_SUMMARIES = [
  {
    runId: "run-1",
    workflowName: "base-slice",
    originSessionId: "s1",
    createdAt: "2026-12-12T10:00:00.000Z",
    updatedAt: "2026-12-12T10:05:00.000Z",
    display: { status: "waiting", controls: ["pause", "cancel"], reason: "gate", activity: null },
    manifest: {
      startedAt: "2026-12-12T10:00:01.000Z",
      workflowSource: { kind: "file", path: "/w/base-slice.workflow.ts" },
    },
    live: true,
    possiblyInterrupted: false,
  },
];

const RUN_VIEW = {
  schema: "pi-workflows.run-view.v1",
  runId: "run-1",
  revision: 3,
  graphHistory: { steps: [], transitions: [] },
  display: { status: "waiting", controls: ["cancel"], reason: null, activity: null },
  manifest: { workflowSource: { path: "/w/base-slice.workflow.ts" } },
  queue: {
    originSessionId: "s1",
    createdAt: "2026-12-12T10:00:00.000Z",
    workflowName: "base-slice",
  },
  session: { binding: { cwd: "/repo" } },
  workflow: {
    nodes: {
      scout: { nodeType: "agent" },
      land_gate: {
        nodeType: "human",
        humanDecision: {
          audience: "operator",
          choices: { land: { label: "Land it" }, stop: { label: "Stop" } },
        },
      },
      land: { nodeType: "action" },
    },
  },
  state: {
    workflowName: "base-slice",
    startedAt: "2026-12-12T10:00:01.000Z",
    updatedAt: "2026-12-12T10:05:00.000Z",
    waitingOn: "land_gate",
    steps: [
      {
        nodeId: "scout",
        nodeType: "agent",
        outcome: "ok",
        startedAt: "2026-12-12T10:00:02.000Z",
        finishedAt: "2026-12-12T10:00:04.000Z",
      },
    ],
    finalOutput: { schema: "pi-workflows.human-decision-request.v1", summary: "land?" },
  },
  interaction: { requestId: "req-9", kind: "decision", contract: { prompt: "land?" } },
  live: true,
  possiblyInterrupted: false,
};

function makeClient(overrides: Partial<RunCommandClient> = {}): RunCommandClient {
  return {
    close: vi.fn(async () => undefined),
    getRun: vi.fn(async () => RUN_VIEW as never),
    request: vi.fn(async () => response("accepted")),
    requestDurable: vi.fn(async () => response("accepted", { receipt: { runId: "run-1" } })),
    hydrateContent: vi.fn(async (_runId, value) => value),
    watchRuns: vi.fn(async (listener) => {
      listener({ payload: RUN_SUMMARIES } as never);
      return async () => undefined;
    }),
    ...overrides,
  } as RunCommandClient;
}

describe("runs and run commands", () => {
  it("parses the new commands", () => {
    expect(parseCliArgs(["runs", "--json"])).toEqual({ command: "runs", once: false, json: true });
    expect(parseCliArgs(["pause", "run-1", "--json"])).toMatchObject({
      command: "pause",
      runId: "run-1",
      json: true,
    });
    expect(() => parseCliArgs(["cancel"])).toThrow(/requires <runId>/);
    expect(() => parseCliArgs(["view", "--json"])).toThrow(/--json is available only/);
  });

  it("prints run summaries as one JSON array", async () => {
    const { io, stdout } = makeIo();
    const code = await runRunCommand("runs", undefined, true, io, {
      connect: async () => makeClient(),
    });
    expect(code).toBe(0);
    expect(JSON.parse(stdout())).toEqual([
      {
        runId: "run-1",
        workflowName: "base-slice",
        status: "waiting",
        controls: ["pause", "cancel"],
        reason: "gate",
        live: true,
        possiblyInterrupted: false,
        originSessionId: "s1",
        workflowSource: "/w/base-slice.workflow.ts",
        createdAt: "2026-12-12T10:00:00.000Z",
        startedAt: "2026-12-12T10:00:01.000Z",
        finishedAt: null,
        updatedAt: "2026-12-12T10:05:00.000Z",
      },
    ]);
  });

  it("prints an empty array when there are no runs", async () => {
    const { io, stdout } = makeIo();
    const client = makeClient({
      watchRuns: vi.fn(async (listener) => {
        listener({ payload: [] } as never);
        return async () => undefined;
      }),
    });
    expect(await runRunCommand("runs", undefined, true, io, { connect: async () => client })).toBe(
      0,
    );
    expect(JSON.parse(stdout())).toEqual([]);
  });

  it("prints one run with nodes, the current node, and the pending decision", async () => {
    const { io, stdout } = makeIo();
    const client = makeClient();
    const code = await runRunCommand("run", "run-1", true, io, { connect: async () => client });
    expect(code).toBe(0);
    expect(client.close).toHaveBeenCalled();
    const detail = JSON.parse(stdout());
    expect(detail).toMatchObject({
      runId: "run-1",
      workflowName: "base-slice",
      status: "waiting",
      cwd: "/repo",
      currentNode: null,
      waitingOn: "land_gate",
      error: null,
      finalOutput: null,
      nodes: [
        { id: "scout", type: "agent", status: "ok", attempts: 1, durationMs: 2000, error: null },
        { id: "land_gate", status: "waiting", attempts: 0 },
        { id: "land", type: "action", status: "pending", attempts: 0 },
      ],
      pending: {
        nodeId: "land_gate",
        kind: "decision",
        requestId: "req-9",
        audience: "operator",
        choices: [
          { value: "land", label: "Land it" },
          { value: "stop", label: "Stop" },
        ],
        contract: { prompt: "land?" },
        request: { summary: "land?" },
      },
    });
  });

  it("reports final output, error and a failed node for a finished run", () => {
    const detail = summarizeRun({
      runId: "run-2",
      display: { status: "failed", controls: [], reason: null },
      state: {
        currentNode: "build",
        error: "boom",
        finalOutput: { ok: false },
        steps: [
          {
            nodeId: "build",
            nodeType: "agent",
            outcome: "failed",
            error: "bad",
            startedAt: "2026-12-12T10:00:00.000Z",
            finishedAt: "2026-12-12T10:00:01.000Z",
          },
        ],
      },
      interaction: null,
    }) as Record<string, unknown>;
    expect(detail).toMatchObject({
      status: "failed",
      error: "boom",
      finalOutput: { ok: false },
      currentNode: "build",
      pending: null,
      nodes: [{ id: "build", status: "running", error: "bad" }],
    });
  });

  it("exits 1 with a JSON error when the run is not found", async () => {
    const { io, stdout } = makeIo();
    const client = makeClient({ getRun: vi.fn(async () => null) });
    const code = await runRunCommand("run", "nope", true, io, { connect: async () => client });
    expect(code).toBe(1);
    expect(JSON.parse(stdout())).toEqual({ ok: false, error: "Workflow run not found: nope" });
  });

  it("exits 1 with a JSON error when the server cannot be reached", async () => {
    const { io, stdout } = makeIo();
    const code = await runRunCommand("runs", undefined, true, io, {
      connect: async () => {
        throw new Error("no server");
      },
    });
    expect(code).toBe(1);
    expect(JSON.parse(stdout())).toEqual({ ok: false, error: "no server" });
  });
});

describe("pause, resume, and cancel commands", () => {
  it.each([
    ["pause", "run.pause"],
    ["resume", "run.resume"],
    ["cancel", "run.cancel"],
  ] as const)("sends %s to the server and prints its result", async (action, operation) => {
    const { io, stdout } = makeIo();
    const client = makeClient();
    const code = await runRunCommand(action, "run-1", true, io, { connect: async () => client });
    expect(code).toBe(0);
    expect(client.requestDurable).toHaveBeenCalledWith(
      expect.objectContaining({ operation, runId: "run-1" }),
    );
    expect(JSON.parse(stdout())).toEqual({
      ok: true,
      action,
      runId: "run-1",
      outcome: "accepted",
      receipt: { runId: "run-1" },
    });
  });

  it("exits 1 with the server error when the server rejects the request", async () => {
    const { io, stdout } = makeIo();
    const client = makeClient({
      requestDurable: vi.fn(async () => response("rejected", { error: "Run is not pausable" })),
    });
    const code = await runRunCommand("pause", "run-1", true, io, { connect: async () => client });
    expect(code).toBe(1);
    expect(JSON.parse(stdout())).toEqual({
      ok: false,
      action: "pause",
      runId: "run-1",
      outcome: "rejected",
      receipt: null,
      error: "Run is not pausable",
    });
  });

  it("prints text without --json", async () => {
    const { io, stdout, stderr } = makeIo();
    expect(
      await runRunCommand("cancel", "run-1", false, io, { connect: async () => makeClient() }),
    ).toBe(0);
    expect(stdout()).toBe("Run run-1: cancel accepted.\n");
    expect(stderr()).toBe("");
  });
});
