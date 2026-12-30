import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import type {
  AcpRuntimeEnsureInput,
  AcpRuntimeEvent,
  AcpRuntimeHandle,
  AcpRuntimeTurn,
  AcpRuntimeTurnInput,
  AcpRuntimeTurnResult,
} from "acpx/runtime";
import { describe, expect, it, vi } from "vitest";
import { callMarkPath } from "../claude-mods/step-budget/hooks/budget.js";
import {
  AcpxSessionPool,
  AcpxStepExecutor,
  MAX_TOOL_CALLS_ENV,
  STEP_BUDGET_MOD_DIR,
  STEP_FILE_ENV,
  claudeAgentProcessEnv,
  type AcpxMcpServer,
  type AcpxRuntimeFactoryInput,
  type AcpxStepExecutorOptions,
  type AcpxStepRuntime,
} from "../src/server/acpx-executor.js";
import { SubmissionChannel } from "../src/server/acpx-submission-channel.js";
import { AgentRoutingExecutor, acpxExecutorFactory } from "../src/server/agent-routing-executor.js";
import { MAX_SUBMISSION_REMINDERS } from "../src/server/recovery.js";
import type { StepActivityBody } from "../src/state/step-activity.js";
import { CancelledError, isAbortLikeError } from "../src/workflows/errors.js";
import { WorkflowSubmissionToolParameters } from "../src/workflows/tool-input.js";
import type { AgentStepExecutor, AgentStepRequest } from "../src/workflows/types.js";
import { makeTempDir, waitUntil } from "./helpers.js";

type ToolAnswer = { text: string; isError: boolean };
type Call = (args: unknown) => Promise<ToolAnswer>;
type Behaviour = (call: Call) => Promise<AcpRuntimeTurnResult | void>;

/** A bare JSON-RPC client for the real MCP script, the way an agent would talk to it. */
class McpClient {
  private nextId = 1;
  private readonly waiting = new Map<number, (message: Record<string, unknown>) => void>();
  private readonly exited: Promise<void>;

  private constructor(private readonly child: ChildProcess) {
    createInterface({ input: child.stdout! }).on("line", (line) => {
      const message = JSON.parse(line) as Record<string, unknown>;
      this.waiting.get(message.id as number)?.(message);
    });
    this.exited = new Promise((resolve) => child.once("exit", () => resolve()));
  }

  static async start(server: AcpxMcpServer): Promise<McpClient> {
    const env = { ...process.env, ...Object.fromEntries(server.env.map((e) => [e.name, e.value])) };
    const client = new McpClient(
      spawn(server.command, server.args, { env, stdio: ["pipe", "pipe", "ignore"] }),
    );
    await client.request("initialize", { protocolVersion: "2024-11-05" });
    client.child.stdin!.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
    return client;
  }

  get pid(): number {
    return this.child.pid!;
  }

  request(method: string, params?: unknown): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const answer = new Promise<Record<string, unknown>>((resolve) => this.waiting.set(id, resolve));
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return answer;
  }

  async callTool(args: unknown, name = "workflow"): Promise<ToolAnswer> {
    const reply = await this.request("tools/call", { name, arguments: args });
    const result = reply.result as { content: Array<{ text: string }>; isError: boolean };
    return { text: result.content[0]!.text, isError: result.isError };
  }

  async close(): Promise<void> {
    this.child.stdin!.end();
    await this.exited;
  }
}

/** An acpx runtime whose "model" is a script of tool calls made through the real MCP server. */
class FakeRuntime implements AcpxStepRuntime {
  readonly texts: string[] = [];
  readonly models: string[] = [];
  /** setMode and setModel calls in order, to show the mode is set before the model. */
  readonly controls: string[] = [];
  readonly sessions: AcpRuntimeEnsureInput[] = [];
  /** The permission handler each turn was started with, in turn order. */
  readonly permissionHandlers: Array<AcpRuntimeTurnInput["onPermissionRequest"]> = [];
  shutdowns = 0;
  /** `close` calls on a session: the handle's key and whether its record was discarded. */
  readonly closes: Array<{ sessionKey: string; discard: boolean | undefined }> = [];
  /** The handle each turn was started on, in turn order. */
  readonly turnHandles: AcpRuntimeHandle[] = [];
  cancels = 0;
  /** Set once the fake delivered every `eventsAfterCancel` artifact, as acpx does after a cancel. */
  afterCancelEventsDrained = false;
  client: McpClient | undefined;

  constructor(
    readonly input: AcpxRuntimeFactoryInput,
    private readonly behaviours: Behaviour[],
    private readonly options: {
      failModel?: string;
      failTurn?: string;
      events?: AcpRuntimeEvent[];
      /** Emulated acpx cancel artifacts, yielded after `cancel` interrupts the turn. */
      eventsAfterCancel?: AcpRuntimeEvent[];
      /** A test-only gate for one streamed event. */
      beforeEvent?: (event: AcpRuntimeEvent) => Promise<void>;
    } = {},
  ) {}

  async ensureSession(input: AcpRuntimeEnsureInput): Promise<AcpRuntimeHandle> {
    this.sessions.push(input);
    return { sessionKey: input.sessionKey, backend: "fake", runtimeSessionName: "fake" };
  }

  async setModel(input: { model: string }): Promise<void> {
    if (this.options.failModel !== undefined) throw new Error(this.options.failModel);
    this.models.push(input.model);
    this.controls.push(`model:${input.model}`);
  }

  async setMode(input: { mode: string }): Promise<void> {
    this.controls.push(`mode:${input.mode}`);
  }

  startTurn(input: AcpRuntimeTurnInput): AcpRuntimeTurn {
    const index = this.texts.push(input.text) - 1;
    this.permissionHandlers.push(input.onPermissionRequest);
    this.turnHandles.push(input.handle);
    const turnEvents = this.options.events ?? [];
    const cancelEvents = this.options.eventsAfterCancel ?? [];
    let resolveCancel: () => void = () => undefined;
    const cancelledTurn = new Promise<void>((resolve) => {
      resolveCancel = resolve;
    });
    const cancelled = cancelledTurn.then(
      (): AcpRuntimeTurnResult => ({ status: "cancelled", stopReason: "cancelled" }),
    );
    return {
      requestId: input.requestId,
      promptStarted: Promise.resolve(),
      events: this.turnEventStream(turnEvents, cancelEvents, cancelledTurn),
      result: Promise.race([this.play(index), cancelled]),
      cancel: async () => {
        this.cancels += 1;
        resolveCancel();
      },
      closeStream: async () => undefined,
    };
  }

  private async *turnEventStream(
    turnEvents: AcpRuntimeEvent[],
    cancelEvents: AcpRuntimeEvent[],
    cancelledTurn: Promise<void>,
  ): AsyncGenerator<AcpRuntimeEvent> {
    for (const event of turnEvents) {
      await this.options.beforeEvent?.(event);
      yield event;
    }
    if (cancelEvents.length > 0) {
      await cancelledTurn;
      for (const event of cancelEvents) yield event;
      this.afterCancelEventsDrained = true;
    }
  }

  private async play(index: number): Promise<AcpRuntimeTurnResult> {
    if (this.options.failTurn !== undefined) {
      return { status: "failed", error: { message: this.options.failTurn } };
    }
    this.client ??= await McpClient.start(this.input.mcpServers[0]!);
    const client = this.client;
    const ended = await this.behaviours[index]?.((args) => client.callTool(args));
    return ended ?? { status: "completed", stopReason: "end_turn" };
  }

  async close(input: {
    handle: AcpRuntimeHandle;
    discardPersistentState?: boolean;
  }): Promise<void> {
    this.closes.push({
      sessionKey: input.handle.sessionKey,
      discard: input.discardPersistentState,
    });
  }

  async shutdown(): Promise<void> {
    this.shutdowns += 1;
    await this.client?.close();
  }
}

const REQUEST_ID = "req-1";
const submit = (output: unknown) => ({ action: "submit", requestId: REQUEST_ID, output });
const hang: Behaviour = () => new Promise<never>(() => undefined);

function makeRequest(overrides: Partial<AgentStepRequest> = {}): AgentStepRequest {
  return {
    contract: {
      requestId: REQUEST_ID,
      runId: "run-1",
      workflowName: "demo",
      nodeId: "implement",
      attemptId: "att-1",
      completion: "submit",
      expectedOutput: "an object with an answer",
      allowedTools: ["Read", "Grep"],
    },
    prompt: "Work out 2+2.",
    accept: async (output) => ({ ok: true as const, value: output }),
    ...overrides,
  };
}

async function setup(
  behaviours: Behaviour[],
  options: Partial<AcpxStepExecutorOptions> = {},
  fake: ConstructorParameters<typeof FakeRuntime>[2] = {},
) {
  const dir = await makeTempDir("acpx-executor");
  let runtime: FakeRuntime | undefined;
  const factory = vi.fn((input: AcpxRuntimeFactoryInput) => {
    runtime = new FakeRuntime(input, behaviours, fake);
    return runtime;
  });
  const executor = new AcpxStepExecutor({
    cwd: dir,
    agent: "claude",
    stateDir: path.join(dir, "state"),
    runtimeFactory: factory,
    ...options,
  });
  return { executor, factory, runtime: () => runtime! };
}

describe("a step that answers with its visible reply", () => {
  const text = (value: string): AcpRuntimeEvent => ({ type: "text_delta", text: value });
  const replyRequest = (extra: Partial<AgentStepRequest["contract"]> = {}, more = {}) => {
    const request = makeRequest(more);
    const { expectedOutput: _unused, ...contract } = request.contract;
    return {
      ...request,
      contract: { ...contract, completion: "assistant" as const, allowedTools: [], ...extra },
    };
  };
  const signal = () => new AbortController().signal;

  it("streams the reply as it is written and returns the text after the last tool call", async () => {
    const seen: StepActivityBody[] = [];
    const { executor, runtime } = await setup(
      [],
      {},
      {
        events: [
          text("Let me look."),
          { type: "tool_call", text: "Read", toolCallId: "t1", title: "Read" },
          { type: "text_delta", text: "hmm", stream: "thought" },
          text("pub fn "),
          text("ok() {}"),
        ],
      },
    );
    const result = await executor.runAgentStep(
      replyRequest({}, { onActivity: (body: StepActivityBody) => seen.push(body) }),
      signal(),
    );
    expect(result.output).toBe("pub fn ok() {}");
    expect(seen.filter((b) => b.kind === "text").map((b) => b.text)).toEqual([
      "Let me look.",
      "pub fn ",
      "ok() {}",
    ]);
    // Nothing tells it to submit, and its own session does not offer the tool.
    expect(runtime().texts).toEqual(["Work out 2+2."]);
    expect(runtime().sessions[0]!.sessionOptions?.allowedTools).toEqual([]);
  });

  it("continues a reply cut off at the output limit in the same session", async () => {
    const cut: Behaviour = async () => ({ status: "completed", stopReason: "max_tokens" });
    const { executor, runtime } = await setup([cut], {}, { events: [text("ab")] });
    const result = await executor.runAgentStep(replyRequest(), signal());
    expect(result.output).toBe("abab");
    expect(runtime().sessions).toHaveLength(1);
    expect(runtime().texts[1]).toContain("Continue from the exact character");
  });

  it("asks again for a missing reply, then fails", async () => {
    const { executor, runtime } = await setup([]);
    await expect(executor.runAgentStep(replyRequest(), signal())).rejects.toThrow(
      /without a visible reply/,
    );
    expect(runtime().texts).toHaveLength(MAX_SUBMISSION_REMINDERS + 1);
  });

  it("refuses a submit call and a reply above maxChars", async () => {
    let answer: ToolAnswer | undefined;
    const submits: Behaviour = async (call) => void (answer = await call(submit("x")));
    const first = await setup([submits], {}, { events: [text("fine")] });
    expect((await first.executor.runAgentStep(replyRequest(), signal())).output).toBe("fine");
    expect(answer).toMatchObject({ isError: true });
    expect(answer!.text).toContain("normal visible reply");
    const second = await setup([], {}, { events: [text("too long")] });
    await expect(
      second.executor.runAgentStep(replyRequest({ maxOutputChars: 3 }), signal()),
    ).rejects.toThrow(/8 characters, above the configured limit of 3/);
  });
});

describe("AcpxStepExecutor", () => {
  it("enforces tool allowlists and does not claim assistant completion", async () => {
    const { executor } = await setup([]);
    expect(executor.assistantMessageMode).toBe("unsupported");
    expect((executor as AgentStepExecutor).enforcesToolAllowlist).toBe(true);
  });

  it("sets the step's harness: allowed tools plus the workflow tool, then default mode before the model", async () => {
    const { executor, runtime } = await setup(
      [async (call) => void (await call(submit({ answer: 4 })))],
      { model: "sonnet" },
    );
    await executor.runAgentStep(makeRequest(), new AbortController().signal);
    expect(runtime().sessions[0]?.sessionOptions).toEqual({
      allowedTools: ["Read", "Grep", "mcp__workflow__workflow"],
    });
    expect(runtime().controls).toEqual(["mode:default", "model:sonnet"]);
  });

  it("gives a step with an empty allowlist only the workflow tool", async () => {
    const { executor, runtime } = await setup([
      async (call) => void (await call(submit({ answer: 4 }))),
    ]);
    const request = makeRequest();
    request.contract.allowedTools = [];
    await executor.runAgentStep(request, new AbortController().signal);
    expect(runtime().sessions[0]?.sessionOptions).toEqual({
      allowedTools: ["mcp__workflow__workflow"],
    });
  });

  it("refuses a step without allowedTools or on an agent whose harness it cannot set, starting nothing", async () => {
    const { executor, factory } = await setup([]);
    const request = makeRequest();
    delete request.contract.allowedTools;
    await expect(executor.runAgentStep(request, new AbortController().signal)).rejects.toThrow(
      /"implement" sets agent "claude" without allowedTools/,
    );
    const grok = await setup([], { agent: "grok-build" });
    await expect(
      grok.executor.runAgentStep(makeRequest(), new AbortController().signal),
    ).rejects.toThrow(
      /agent "grok-build", whose permission mode and tools pi-workflows cannot set/,
    );
    expect(factory).not.toHaveBeenCalled();
    expect(grok.factory).not.toHaveBeenCalled();
  });

  it("resolves with the accepted value and tears the agent down", async () => {
    const { executor, runtime } = await setup([
      async (call) => void (await call(submit({ answer: 4 }))),
    ]);
    const accept = vi.fn(async (output: unknown) => ({ ok: true as const, value: output }));
    const result = await executor.runAgentStep(
      makeRequest({ accept }),
      new AbortController().signal,
    );

    expect(result).toEqual({ output: { answer: 4 } });
    expect(accept).toHaveBeenCalledExactlyOnceWith({ answer: 4 });
    expect(runtime().shutdowns).toBe(1);
    expect(runtime().texts).toHaveLength(1);
    expect(runtime().texts[0]).toContain("Work out 2+2.");
    expect(runtime().texts[0]).toContain("workflow__workflow");
    expect(runtime().sessions).toEqual([
      expect.objectContaining({
        agent: "claude",
        mode: "oneshot",
        sessionKey: expect.stringContaining("att-1"),
      }),
    ]);
    expect(() => process.kill(runtime().client!.pid, 0)).toThrow();
  });

  it("holds Claude's accepted submit reply for the usage update after its workflow call starts", async () => {
    let releaseUsageUpdate: () => void = () => undefined;
    let signalUsageUpdateReached: () => void = () => undefined;
    let signalAccepted: () => void = () => undefined;
    const usageUpdateGate = new Promise<void>((resolve) => (releaseUsageUpdate = resolve));
    const usageUpdateReached = new Promise<void>((resolve) => (signalUsageUpdateReached = resolve));
    const accepted = new Promise<void>((resolve) => (signalAccepted = resolve));
    let answer: ToolAnswer | undefined;
    const workflowCall: AcpRuntimeEvent = {
      type: "tool_call",
      text: "submit",
      toolCallId: "call-submit",
      title: "workflow",
      status: "in_progress",
      rawInput: submit({ answer: 4 }),
    };
    const usageUpdate: AcpRuntimeEvent = {
      type: "status",
      text: "usage updated",
      tag: "usage_update",
      used: 42_000,
      size: 200_000,
    };
    const { executor, runtime } = await setup(
      [async (call) => void (answer = await call(submit({ answer: 4 })))],
      {},
      {
        events: [workflowCall, usageUpdate],
        beforeEvent: async (event) => {
          if (event === usageUpdate) {
            signalUsageUpdateReached();
            await usageUpdateGate;
          }
        },
      },
    );
    const run = executor.runAgentStep(
      makeRequest({
        accept: async (output) => {
          signalAccepted();
          return { ok: true as const, value: output };
        },
      }),
      new AbortController().signal,
    );
    await accepted;
    await usageUpdateReached;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(answer).toBeUndefined();
    expect(runtime().cancels).toBe(0);

    releaseUsageUpdate();
    await expect(run).resolves.toEqual({ output: { answer: 4 } });
    expect(answer).toMatchObject({ isError: false, text: expect.stringContaining("accepted") });
    expect(runtime().cancels).toBe(1);
  });

  it("falls back to cancellation after the existing grace when Claude omits the usage update", async () => {
    let answer: ToolAnswer | undefined;
    const { executor, runtime } = await setup(
      [async (call) => void (answer = await call(submit({ answer: 4 })))],
      { abortGraceMs: 20 },
      {
        events: [
          {
            type: "tool_call",
            text: "submit",
            toolCallId: "call-submit",
            title: "workflow",
            status: "in_progress",
            rawInput: submit({ answer: 4 }),
          },
        ],
      },
    );
    await expect(executor.runAgentStep(makeRequest(), new AbortController().signal)).resolves.toEqual(
      { output: { answer: 4 } },
    );
    expect(answer).toMatchObject({ isError: false, text: expect.stringContaining("accepted") });
    expect(runtime().cancels).toBe(1);
  });

  it("returns a rejected submission's error to the model, which then corrects it", async () => {
    const answers: ToolAnswer[] = [];
    const { executor, runtime } = await setup([
      async (call) => {
        answers.push(await call(submit(5)));
        answers.push(await call(submit(4)));
      },
    ]);
    const accept = vi.fn(async (output: unknown) =>
      output === 4
        ? { ok: true as const, value: output }
        : { ok: false as const, error: "answer must be 4" },
    );
    const result = await executor.runAgentStep(
      makeRequest({ accept }),
      new AbortController().signal,
    );

    expect(result).toEqual({ output: 4 });
    expect(accept).toHaveBeenCalledTimes(2);
    expect(answers[0]!.isError).toBe(true);
    expect(answers[0]!.text).toContain("answer must be 4");
    expect(answers[0]!.text).toContain("corrected output");
    expect(answers[1]).toEqual({ isError: false, text: expect.stringContaining("accepted") });
    expect(runtime().texts).toHaveLength(1);
  });

  it("rejects a call whose requestId is not this step's", async () => {
    const answers: ToolAnswer[] = [];
    const { executor } = await setup([
      async (call) => {
        answers.push(await call({ action: "submit", requestId: "someone-else", output: 1 }));
        answers.push(await call({ action: "nonsense" }));
        answers.push(await call(submit(1)));
      },
    ]);
    const accept = vi.fn(async (output: unknown) => ({ ok: true as const, value: output }));
    await executor.runAgentStep(makeRequest({ accept }), new AbortController().signal);

    expect(answers[0]!.isError).toBe(true);
    expect(answers[0]!.text).toContain('"someone-else" does not belong to this step');
    expect(answers[0]!.text).toContain(`"${REQUEST_ID}"`);
    expect(answers[1]!.isError).toBe(true);
    expect(accept).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("forwards updates to publishUpdate with a per-call idempotency key", async () => {
    const answers: ToolAnswer[] = [];
    const update = { type: "progress", key: "step", data: { done: 1 } };
    const { executor } = await setup([
      async (call) => {
        answers.push(await call({ action: "update", requestId: REQUEST_ID, update }));
        answers.push(await call(submit("x")));
      },
    ]);
    const publishUpdate = vi.fn(async () => ({}) as never);
    await executor.runAgentStep(makeRequest({ publishUpdate }), new AbortController().signal);

    expect(publishUpdate).toHaveBeenCalledExactlyOnceWith(
      update,
      expect.stringMatching(/^acpx:att-1:/),
    );
    expect(answers[0]).toEqual({
      isError: false,
      text: expect.stringContaining("update recorded"),
    });
  });

  it("tells the model when updates are unsupported or rejected", async () => {
    const answers: ToolAnswer[] = [];
    const update = { type: "progress", key: "step", data: {} };
    const behaviour: Behaviour = async (call) => {
      answers.push(await call({ action: "update", requestId: REQUEST_ID, update }));
      await call(submit("x"));
    };
    const first = await setup([behaviour]);
    await first.executor.runAgentStep(makeRequest(), new AbortController().signal);
    const second = await setup([behaviour]);
    const publishUpdate = vi.fn(async () => {
      throw new Error("no such run");
    });
    await second.executor.runAgentStep(
      makeRequest({ publishUpdate }),
      new AbortController().signal,
    );

    expect(answers[0]).toEqual({
      isError: true,
      text: expect.stringContaining("does not support step updates"),
    });
    expect(answers[1]).toEqual({
      isError: true,
      text: expect.stringContaining("update rejected: no such run"),
    });
  });

  it("fails the step when accept itself throws", async () => {
    const { executor } = await setup([async (call) => void (await call(submit(1)))]);
    const accept = vi.fn(async () => {
      throw new Error("claim lost");
    });
    await expect(
      executor.runAgentStep(makeRequest({ accept }), new AbortController().signal),
    ).rejects.toThrow("claim lost");
  });

  it("sends exactly the bounded reminders, then fails clearly", async () => {
    expect(MAX_SUBMISSION_REMINDERS).toBe(2);
    const { executor, runtime } = await setup([]);
    const error = (await executor.runAgentStep(makeRequest(), new AbortController().signal).then(
      () => undefined,
      (caught: unknown) => caught,
    )) as Error;

    expect(error.message).toContain('Workflow step "implement"');
    expect(error.message).toContain("ended without a submission");
    expect(error.message).toContain("after 2 reminders");
    expect(runtime().texts).toHaveLength(3);
    for (const reminder of runtime().texts.slice(1)) {
      expect(reminder).toContain(`"requestId": "${REQUEST_ID}"`);
      expect(reminder).toContain('"action": "submit"');
      expect(reminder).toContain("an object with an answer");
    }
    expect(runtime().shutdowns).toBe(1);
    expect(runtime().sessions).toHaveLength(1);
  });

  it("accepts a submission that arrives after a reminder", async () => {
    const { executor, runtime } = await setup([
      async () => undefined,
      async (call) => void (await call(submit("late"))),
    ]);
    const result = await executor.runAgentStep(makeRequest(), new AbortController().signal);
    expect(result).toEqual({ output: "late" });
    expect(runtime().texts).toHaveLength(2);
  });

  it("reports turn events to onActivity as live step activity and survives a throwing callback", async () => {
    const events: AcpRuntimeEvent[] = [
      { type: "text_delta", text: "Think ", stream: "thought" },
      { type: "text_delta", text: "about 2+2." },
      { type: "status", text: "thinking hard" },
      { type: "status", text: "tokens used", tag: "usage_update", used: 12, size: 34 },
      {
        type: "tool_call",
        text: "Read README.md",
        toolCallId: "call-1",
        title: "Read",
        kind: "read",
        rawInput: { path: "README.md" },
      },
      { type: "done", stopReason: "end_turn" },
    ];
    const { executor } = await setup(
      [async (call) => void (await call(submit({ answer: 4 })))],
      {},
      { events },
    );
    const bodies: StepActivityBody[] = [];
    const result = await executor.runAgentStep(
      makeRequest({
        onActivity: (body) => {
          bodies.push(body);
          if (bodies.length === 2) throw new Error("activity callback exploded");
        },
      }),
      new AbortController().signal,
    );

    expect(result).toEqual({ output: { answer: 4 } });
    expect(bodies).toEqual([
      { kind: "thought", text: "Think " },
      { kind: "text", text: "about 2+2." },
      { kind: "status", text: "thinking hard" },
      {
        kind: "tool",
        text: "Read README.md",
        tool: { toolCallId: "call-1", title: "Read", kind: "read", input: { path: "README.md" } },
      },
    ]);
  });

  it("does not report the cancel artifact of the workflow tool call after the step is accepted", async () => {
    const events: AcpRuntimeEvent[] = [
      { type: "text_delta", text: "Answering now." },
      {
        type: "tool_call",
        text: "The Read failed on purpose.",
        toolCallId: "call-1",
        title: "Read",
        kind: "read",
        status: "failed",
        rawInput: { path: "missing.md" },
        rawOutput: "no such file",
      },
      {
        type: "tool_call",
        text: "submit",
        toolCallId: "call-2",
        title: "workflow",
        kind: "other",
        rawInput: { action: "submit" },
      },
    ];
    // What acpx emits once the executor interrupts the accepted turn: the still-open
    // workflow call is marked rejected even though its submission was accepted.
    const eventsAfterCancel: AcpRuntimeEvent[] = [
      {
        type: "tool_call",
        text: "The user doesn't want to proceed with this tool use.",
        toolCallId: "call-2",
        title: "workflow",
        kind: "other",
        status: "failed",
        rawOutput:
          "The user doesn't want to proceed with this tool use. The tool use was rejected.",
      },
    ];
    const { executor, runtime } = await setup(
      [async (call) => void (await call(submit({ answer: 4 })))],
      {},
      { events, eventsAfterCancel },
    );
    const bodies: StepActivityBody[] = [];
    const result = await executor.runAgentStep(
      makeRequest({ onActivity: (body) => void bodies.push(body) }),
      new AbortController().signal,
    );

    expect(result).toEqual({ output: { answer: 4 } });
    expect(runtime().cancels).toBe(1);
    await vi.waitFor(() => expect(runtime().afterCancelEventsDrained).toBe(true));
    expect(bodies).toEqual([
      { kind: "text", text: "Answering now." },
      {
        kind: "tool",
        text: "The Read failed on purpose.",
        tool: {
          toolCallId: "call-1",
          title: "Read",
          kind: "read",
          status: "failed",
          input: { path: "missing.md" },
          output: "no such file",
        },
      },
      {
        kind: "tool",
        text: "submit",
        tool: {
          toolCallId: "call-2",
          title: "workflow",
          kind: "other",
          input: { action: "submit" },
        },
      },
    ]);
  });

  it("cancels, shuts down and rejects abort-like when the signal aborts", async () => {
    const { executor, runtime } = await setup([hang], { abortGraceMs: 200 });
    const abort = new AbortController();
    const step = executor
      .runAgentStep(makeRequest(), abort.signal)
      .catch((caught: unknown) => caught);
    await vi.waitFor(() => expect(runtime().client).toBeDefined());
    abort.abort(new CancelledError());
    const error = await step;

    expect(isAbortLikeError(error)).toBe(true);
    expect(runtime().cancels).toBe(1);
    expect(runtime().shutdowns).toBe(1);
    expect(() => process.kill(runtime().client!.pid, 0)).toThrow();
  });

  it("rejects abort-like without starting a runtime when the signal is already aborted", async () => {
    const { executor, factory } = await setup([]);
    const abort = new AbortController();
    abort.abort();
    const error = await executor
      .runAgentStep(makeRequest(), abort.signal)
      .catch((caught: unknown) => caught);
    expect(isAbortLikeError(error) || error === abort.signal.reason).toBe(true);
    expect(factory).not.toHaveBeenCalled();
  });

  it("rejects with the runtime's message when the turn fails, unchanged", async () => {
    const message = 'Cannot apply --model "grok-4.7": the ACP agent did not advertise that model';
    const { executor, runtime } = await setup([], {}, { failTurn: message });
    await expect(
      executor.runAgentStep(makeRequest(), new AbortController().signal),
    ).rejects.toThrow(message);
    expect(runtime().shutdowns).toBe(1);
  });

  it("rejects with the runtime's message when the model cannot be set", async () => {
    const message = 'Cannot apply --model "nope": the ACP agent did not advertise that model';
    const { executor } = await setup([], { model: "nope" }, { failModel: message });
    await expect(
      executor.runAgentStep(makeRequest(), new AbortController().signal),
    ).rejects.toThrow(message);
  });

  it("sets the model when one is given and leaves the agent's default when not", async () => {
    const withModel = await setup([async (call) => void (await call(submit(1)))], {
      model: "grok-4.7",
    });
    await withModel.executor.runAgentStep(makeRequest(), new AbortController().signal);
    const without = await setup([async (call) => void (await call(submit(1)))]);
    await without.executor.runAgentStep(makeRequest(), new AbortController().signal);

    expect(withModel.runtime().models).toEqual(["grok-4.7"]);
    expect(without.runtime().models).toEqual([]);
  });

  it("hands the runtime a private MCP server and kills an agent process that outlives shutdown", async () => {
    let stray: ChildProcess | undefined;
    const { executor, factory } = await setup(
      [
        async (call) => {
          const lifecycle = factory.mock.calls[0]![0].processLifecycle;
          stray = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
            stdio: "ignore",
          });
          await lifecycle.onSpawned!({ pid: stray.pid! } as never);
          await call(submit(1));
        },
      ],
      { abortGraceMs: 100 },
    );
    await executor.runAgentStep(makeRequest(), new AbortController().signal);

    const server = factory.mock.calls[0]![0].mcpServers[0]!;
    expect(server.name).toBe("workflow");
    expect(server.command).toBe(process.execPath);
    const env = Object.fromEntries(server.env.map((entry) => [entry.name, entry.value]));
    expect(Object.keys(env).sort()).toEqual([
      "PI_WORKFLOWS_ACPX_SCHEMA",
      "PI_WORKFLOWS_ACPX_SOCKET",
      "PI_WORKFLOWS_ACPX_TOKEN",
    ]);
    expect(JSON.parse(env.PI_WORKFLOWS_ACPX_SCHEMA!)).toEqual(
      JSON.parse(JSON.stringify(WorkflowSubmissionToolParameters)),
    );
    // The private socket folder is gone, and the straggler was killed.
    expect(fs.existsSync(env.PI_WORKFLOWS_ACPX_SOCKET!)).toBe(false);
    await vi.waitFor(() =>
      expect(stray!.exitCode !== null || stray!.signalCode !== null).toBe(true),
    );
  });

  it("tells the process registry about each agent process, and unregisters a killed straggler", async () => {
    const calls: string[] = [];
    const registry = {
      register: (pid: number) => void calls.push(`register ${pid}`),
      unregister: (pid: number) => void calls.push(`unregister ${pid}`),
    };
    let stray: ChildProcess | undefined;
    const { executor, factory } = await setup(
      [
        async (call) => {
          const lifecycle = factory.mock.calls[0]![0].processLifecycle;
          stray = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
            stdio: "ignore",
          });
          await lifecycle.onSpawned!({ pid: stray.pid! } as never);
          await call(submit(1));
        },
      ],
      { abortGraceMs: 100, registry },
    );
    await executor.runAgentStep(makeRequest(), new AbortController().signal);
    expect(calls).toEqual([`register ${stray!.pid}`, `unregister ${stray!.pid}`]);
  });

  it("fails the step when the registry refuses an agent process", async () => {
    const registry = {
      register: () => Promise.reject(new Error("Runner process is not a direct child")),
      unregister: () => undefined,
    };
    let stray: ChildProcess | undefined;
    const { executor, factory } = await setup(
      [
        async () => {
          stray = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
            stdio: "ignore",
          });
          await factory.mock.calls[0]![0].processLifecycle.onSpawned!({ pid: stray.pid! } as never);
          await hang(() => Promise.resolve({ text: "", isError: false }));
        },
      ],
      { abortGraceMs: 100, registry },
    );
    await expect(
      executor.runAgentStep(makeRequest(), new AbortController().signal),
    ).rejects.toThrow("Runner process is not a direct child");
    await vi.waitFor(() =>
      expect(stray!.exitCode !== null || stray!.signalCode !== null).toBe(true),
    );
  });
});

/** A permission request as agy sends it under `strict` (shape seen live, docs/AGY_HARNESS.md). */
function agyRequest(name: string, rawInput: Record<string, unknown>) {
  return {
    sessionId: "s",
    inferredKind: undefined,
    raw: {
      sessionId: "s",
      toolCall: { toolCallId: `call-${name}`, name, title: `call ${name}`, rawInput },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
  } as unknown as Parameters<NonNullable<AcpRuntimeTurnInput["onPermissionRequest"]>>[0];
}

/** Run the step's installed agy hook the way agy does: its command through a shell, payload on stdin. */
async function runHook(cwd: string, payload: unknown): Promise<Record<string, unknown>> {
  const hooks = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "hooks.json"), "utf8")) as {
    "pi-workflows-step": {
      PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }>;
    };
  };
  const command = hooks["pi-workflows-step"].PreToolUse[0]!.hooks[0]!.command;
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile("sh", ["-c", command], (error, out) =>
      error ? reject(error) : resolve(out),
    );
    child.stdin!.end(JSON.stringify(payload));
  });
  return JSON.parse(stdout) as Record<string, unknown>;
}

describe("AcpxStepExecutor on agy", () => {
  const agyStep = () => {
    const request = makeRequest();
    request.contract.allowedTools = ["read_file", "run_command(rg)"];
    request.contract.maxToolCalls = 2;
    return request;
  };
  const toolCall = (name: string, args: Record<string, unknown>) => ({
    hookEventName: "PreToolUse",
    toolCall: { id: "t", name, args },
  });

  it("decides each call through its hook with reasons, backs it up over ACP, and pushes back a stop", async () => {
    const activity: StepActivityBody[] = [];
    const hookAnswers: unknown[] = [];
    const acpAnswers: unknown[] = [];
    let cwd = "";
    const { executor, runtime } = await setup(
      [
        async (call) => {
          cwd = runtime().input.cwd;
          const ask = runtime().permissionHandlers[0]!;
          const signal = new AbortController().signal;
          const read = { Path: path.join(cwd, "a.rs"), StartLine: 1, EndLine: 5 };
          hookAnswers.push(await runHook(cwd, toolCall("read_file", read)));
          acpAnswers.push(await ask(agyRequest("read_file", read), { signal }));
          hookAnswers.push(
            await runHook(cwd, toolCall("run_command", { CommandLine: "rm -rf src" })),
          );
          hookAnswers.push(
            await runHook(cwd, toolCall("run_command", { CommandLine: "rg Theme | wc -l" })),
          );
          hookAnswers.push(
            await runHook(cwd, toolCall("run_command", { CommandLine: "rg Theme ~/.acpx" })),
          );
          hookAnswers.push(
            await runHook(cwd, toolCall("run_command", { CommandLine: "rg x src" })),
          );
          hookAnswers.push(
            await runHook(cwd, toolCall("read_file", { Path: path.join(cwd, "b") })),
          );
          acpAnswers.push(await ask(agyRequest("view_file", { Path: "/etc/passwd" }), { signal }));
          hookAnswers.push(
            await runHook(cwd, { hookEventName: "Stop", terminationReason: "NO_TOOL_CALL" }),
          );
          await call(submit({ answer: 4 }));
        },
      ],
      { agent: "agy", model: "gemini-3.8-flash" },
    );
    const result = await executor.runAgentStep(
      { ...agyStep(), onActivity: (body) => activity.push(body) },
      new AbortController().signal,
    );

    expect(result).toEqual({ output: { answer: 4 } });
    expect(runtime().sessions[0]).not.toHaveProperty("sessionOptions");
    expect(runtime().controls).toEqual(["mode:default", "model:gemini-3.8-flash"]);
    const [read, rm, piped, outside, second, overLimit, stop] = hookAnswers as Array<{
      decision?: string;
      reason?: string;
    }>;
    expect(read).toEqual({ decision: "allow" });
    expect(rm?.decision).toBe("deny");
    expect(rm?.reason).toContain("the command `rm -rf src` is not allowed");
    expect(rm?.reason).toContain("run_command for commands starting with: rg");
    expect(piped?.reason).toContain("the command `wc -l` is not allowed");
    expect(outside?.reason).toMatch(/\.acpx is outside the folder this step may use/);
    expect(second).toEqual({ decision: "allow" });
    expect(overLimit?.reason).toContain("limit of 2 tool calls is reached");
    expect(stop?.decision).toBe("continue");
    expect(stop?.reason).toContain(`"requestId": "${REQUEST_ID}"`);
    expect(acpAnswers).toEqual([{ outcome: "allow_once" }, { outcome: "reject_once" }]);
    expect(activity).toEqual(
      expect.arrayContaining([
        { kind: "status", text: `tool call 1/2: read_file ${path.join(cwd, "a.rs")}` },
        { kind: "status", text: `ran read_file ${path.join(cwd, "a.rs")}` },
        { kind: "status", text: "push-back 1/2: stopped without a submission" },
      ]),
    );
    expect(fs.existsSync(path.join(cwd, ".agents"))).toBe(false);
  });

  it("refuses to start beside another hooks file and leaves it as it was", async () => {
    const { executor, factory } = await setup([], { agent: "agy" });
    const cwd = (executor as unknown as { options: { cwd: string } }).options.cwd;
    fs.mkdirSync(path.join(cwd, ".agents"));
    fs.writeFileSync(path.join(cwd, ".agents", "hooks.json"), "{}");
    await expect(executor.runAgentStep(agyStep(), new AbortController().signal)).rejects.toThrow(
      /hooks.json already exists/,
    );
    expect(fs.readFileSync(path.join(cwd, ".agents", "hooks.json"), "utf8")).toBe("{}");
    expect(factory).not.toHaveBeenCalled();
  });

  it("gives claude no gate and writes no hook", async () => {
    const { executor, runtime } = await setup([async (call) => void (await call(submit(1)))]);
    await executor.runAgentStep(makeRequest(), new AbortController().signal);
    expect(runtime().permissionHandlers).toEqual([undefined]);
    expect(fs.existsSync(path.join(runtime().input.cwd, ".agents"))).toBe(false);
  });

  it("refuses agy without maxToolCalls, starting nothing", async () => {
    const agy = await setup([], { agent: "agy" });
    const noCap = agyStep();
    delete noCap.contract.maxToolCalls;
    await expect(agy.executor.runAgentStep(noCap, new AbortController().signal)).rejects.toThrow(
      /sets agent "agy" without maxToolCalls/,
    );
    expect(agy.factory).not.toHaveBeenCalled();
  });

  it("hands a claude step's budget to the runtime factory, with no gate and no hook file", async () => {
    const { executor, factory, runtime } = await setup([
      async (call) => void (await call(submit(1))),
    ]);
    await executor.runAgentStep(agyStep(), new AbortController().signal);
    expect(factory.mock.calls[0]![0].maxToolCalls).toBe(2);
    expect(runtime().permissionHandlers).toEqual([undefined]);
    expect(runtime().sessions[0]?.sessionOptions).toEqual({
      allowedTools: ["read_file", "run_command(rg)", "mcp__workflow__workflow"],
    });
    expect(fs.existsSync(path.join(runtime().input.cwd, ".agents"))).toBe(false);
  });

  it("gives a claude step without a budget no maxToolCalls, and agy none either", async () => {
    const claude = await setup([async (call) => void (await call(submit(1)))]);
    await claude.executor.runAgentStep(makeRequest(), new AbortController().signal);
    expect(claude.factory.mock.calls[0]![0]).not.toHaveProperty("maxToolCalls");
    const agy = await setup([async (call) => void (await call(submit(1)))], { agent: "agy" });
    await agy.executor.runAgentStep(agyStep(), new AbortController().signal);
    expect(agy.factory.mock.calls[0]![0]).not.toHaveProperty("maxToolCalls");
  });
});

describe("acpx submission channel and MCP script", () => {
  async function openScript(handler: Parameters<typeof SubmissionChannel.open>[0]) {
    const channel = await SubmissionChannel.open(handler);
    const script = fileScriptPath();
    const client = await McpClient.start({
      name: "workflow",
      command: process.execPath,
      args: [script],
      env: Object.entries(channel.env({ type: "object", title: "schema-from-env" })).map(
        ([name, value]) => ({ name, value }),
      ),
    });
    return { channel, client };
  }

  function fileScriptPath(): string {
    return path.join(import.meta.dirname, "..", "src", "server", "acpx-submit-mcp.ts");
  }

  it("answers initialize, tools/list and tools/call over stdio and forwards the call", async () => {
    const handler = vi.fn(async () => ({ ok: true, text: "accepted" }));
    const { channel, client } = await openScript(handler);
    const listed = await client.request("tools/list");
    const tool = (listed.result as { tools: Array<Record<string, unknown>> }).tools[0]!;
    expect(tool.name).toBe("workflow");
    expect(tool.inputSchema).toEqual({ type: "object", title: "schema-from-env" });

    expect(await client.callTool({ action: "submit", requestId: "r", output: {} })).toEqual({
      isError: false,
      text: "accepted",
    });
    expect(handler).toHaveBeenCalledExactlyOnceWith({
      callId: expect.any(Number),
      arguments: { action: "submit", requestId: "r", output: {} },
    });
    expect(
      (await client.request("tools/call", { name: "other", arguments: {} })).error,
    ).toMatchObject({ code: -32602 });
    expect((await client.request("nope")).error).toMatchObject({ code: -32601 });
    expect((await client.request("ping")).result).toEqual({});
    await client.close();
    await channel.close();
  });

  it("reports an unavailable channel to the model instead of crashing", async () => {
    const { channel, client } = await openScript(async () => ({ ok: true, text: "unused" }));
    await channel.close();
    const answer = await client.callTool({ action: "submit", requestId: "r", output: 1 });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("channel is unavailable");
    await client.close();
  });

  it("refuses a call without the step token and removes its folder on close", async () => {
    const handler = vi.fn(async () => ({ ok: true, text: "ok" }));
    const channel = await SubmissionChannel.open(handler);
    const ask = (token: string) =>
      new Promise<string>((resolve) => {
        const socket = net.connect(channel.socketPath);
        let data = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk: string) => (data += chunk));
        socket.on("close", () => resolve(data));
        socket.write(`${JSON.stringify({ token, callId: 1, arguments: {} })}\n`);
      });

    expect(JSON.parse(await ask("wrong"))).toMatchObject({ ok: false });
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.parse(await ask(channel.token))).toEqual({ ok: true, text: "ok" });
    expect(handler).toHaveBeenCalledOnce();
    await channel.close();
    expect(fs.existsSync(path.dirname(channel.socketPath))).toBe(false);
  });
});

/**
 * Stands in for `ssh -R <remote socket>:<local socket>`: listens on the remote socket path (a local
 * path in a test) and pipes each connection to the step's channel, as sshd and ssh would.
 */
async function emulateReverseForward(agentArgv: string[]): Promise<() => Promise<void>> {
  const [remoteSocket, localSocket] = agentArgv[agentArgv.indexOf("-R") + 1]!.split(":") as [
    string,
    string,
  ];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((incoming) => {
    const outgoing = net.connect(localSocket);
    for (const socket of [incoming, outgoing]) {
      sockets.add(socket);
      socket.on("error", () => undefined);
    }
    incoming.pipe(outgoing);
    outgoing.pipe(incoming);
  });
  await new Promise<void>((resolve) => server.listen(remoteSocket, resolve));
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

describe("AcpxStepExecutor on a remote machine", () => {
  const remote = { host: "saboor@saboors-macbook-air", cwd: "/Users/saboor/repos/aa-cli" };

  async function setupRemote(
    behaviours: Behaviour[],
    options: Partial<AcpxStepExecutorOptions> = {},
  ) {
    const dir = await makeTempDir("acpx-remote");
    let runtime: FakeRuntime | undefined;
    let stopForward: (() => Promise<void>) | undefined;
    const factory = vi.fn(async (input: AcpxRuntimeFactoryInput) => {
      stopForward = await emulateReverseForward(input.agentArgv!);
      runtime = new FakeRuntime(input, behaviours);
      return runtime;
    });
    const remoteCleanup = vi.fn(async () => {
      await stopForward?.();
    });
    const executor = new AcpxStepExecutor({
      cwd: dir,
      agent: "claude",
      stateDir: path.join(dir, "state"),
      runtimeFactory: factory,
      remote: { ...remote, nodePath: process.execPath },
      remoteCleanup,
      ...options,
    });
    return { executor, factory, remoteCleanup, dir, runtime: () => runtime! };
  }

  it("starts the agent through ssh with a reverse-forwarded socket and the remote folder", async () => {
    const { executor, factory, remoteCleanup, dir, runtime } = await setupRemote([
      async (call) => void (await call(submit({ answer: 4 }))),
    ]);
    const result = await executor.runAgentStep(makeRequest(), new AbortController().signal);
    expect(result).toEqual({ output: { answer: 4 } });

    const { agentArgv, mcpServers } = factory.mock.calls[0]![0];
    const sshAt = agentArgv!.indexOf("ssh");
    // acpx starts the relay (never ssh itself) and the relay moves the session to the remote folder.
    expect(agentArgv!.slice(0, 1)).toEqual([process.execPath]);
    expect(agentArgv!.slice(2, sshAt)).toEqual([remote.cwd, "--"]);
    expect(agentArgv!.slice(sshAt, sshAt + 9)).toEqual([
      "ssh",
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "StreamLocalBindUnlink=yes",
      "-R",
    ]);
    const forward = agentArgv![sshAt + 9]!;
    const [remoteSocket, localSocket] = forward.split(":");
    expect(remoteSocket).toMatch(/^\/tmp\/pwx-att-1-[0-9a-f]{12}\.sock$/);
    expect(localSocket).toMatch(/\/pwx-[^/]+\/s$/);
    expect(agentArgv!.slice(sshAt + 10)).toEqual([
      remote.host,
      "'env'",
      "'-u'",
      "'CLAUDECODE'",
      "'CLAUDE_CODE_EXECUTABLE=/opt/homebrew/bin/claude'",
      "'/opt/homebrew/bin/claude-agent-acp'",
    ]);

    // The remote tool connects to the remote socket with this step's real token and schema.
    const env = Object.fromEntries(mcpServers[0]!.env.map((entry) => [entry.name, entry.value]));
    expect(env.PI_WORKFLOWS_ACPX_SOCKET).toBe(remoteSocket);
    expect(env.PI_WORKFLOWS_ACPX_TOKEN).toMatch(/^[0-9a-f]{48}$/);
    expect(JSON.parse(env.PI_WORKFLOWS_ACPX_SCHEMA!)).toMatchObject({ type: "object" });
    // The script travels inline, so the remote machine needs only node.
    expect(mcpServers[0]).toMatchObject({
      name: "workflow",
      command: process.execPath,
      args: [
        expect.stringMatching(/^--input-type=module(-typescript)?$/),
        "-e",
        expect.any(String),
      ],
    });
    expect(mcpServers[0]!.args[2]).toContain("PI_WORKFLOWS_ACPX_SOCKET");

    // acpx keeps a local folder for its own process; the agent's session folder is the relay's job.
    expect(runtime().sessions[0]?.cwd).toBe(dir);
    // Bash and permissions stay as strict as a local step.
    expect(runtime().sessions[0]?.sessionOptions).toEqual({
      allowedTools: ["Read", "Grep", "mcp__workflow__workflow"],
    });
    expect(runtime().controls).toEqual(["mode:default"]);
    expect(remoteCleanup).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining(remote),
      remoteSocket,
    );
  });

  it("gives every step its own remote socket", async () => {
    const sockets: string[] = [];
    for (let step = 0; step < 2; step++) {
      const { executor, factory } = await setupRemote([
        async (call) => void (await call(submit(step))),
      ]);
      await executor.runAgentStep(makeRequest(), new AbortController().signal);
      const forward = factory.mock.calls[0]![0].agentArgv!.find((word) =>
        word.startsWith("/tmp/pwx-"),
      );
      sockets.push(forward!.split(":")[0]!);
    }
    expect(new Set(sockets).size).toBe(2);
  });

  it("uses the step's own agent command and quotes it for the remote shell", async () => {
    const { executor, factory } = await setupRemote(
      [async (call) => void (await call(submit(1)))],
      {
        remote: {
          ...remote,
          agentCommand: ["claude-agent-acp", "--name", "it's here"],
          nodePath: process.execPath,
        },
      },
    );
    await executor.runAgentStep(makeRequest(), new AbortController().signal);
    const { agentArgv } = factory.mock.calls[0]![0];
    expect(agentArgv!.slice(agentArgv!.indexOf(remote.host))).toEqual([
      remote.host,
      "'claude-agent-acp'",
      "'--name'",
      `'it'\\''s here'`,
    ]);
  });

  it("runs the submission script on the default remote node when none is named", async () => {
    const dir = await makeTempDir("acpx-remote-default");
    const factory = vi.fn(async (_input: AcpxRuntimeFactoryInput): Promise<AcpxStepRuntime> => {
      throw new Error("stop here");
    });
    const executor = new AcpxStepExecutor({
      cwd: dir,
      agent: "claude",
      stateDir: path.join(dir, "state"),
      runtimeFactory: factory,
      remote,
      remoteCleanup: async () => undefined,
    });
    await expect(
      executor.runAgentStep(makeRequest(), new AbortController().signal),
    ).rejects.toThrow("stop here");
    expect(factory.mock.calls[0]![0].mcpServers[0]!.command).toBe("/opt/homebrew/bin/node");
  });

  it("cleans the remote socket even when the agent fails to start", async () => {
    const dir = await makeTempDir("acpx-remote-fail");
    const remoteCleanup = vi.fn(async () => undefined);
    const executor = new AcpxStepExecutor({
      cwd: dir,
      agent: "claude",
      stateDir: path.join(dir, "state"),
      runtimeFactory: async () => {
        throw new Error("ssh refused");
      },
      remote,
      remoteCleanup,
    });
    await expect(
      executor.runAgentStep(makeRequest(), new AbortController().signal),
    ).rejects.toThrow("ssh refused");
    expect(remoteCleanup).toHaveBeenCalledExactlyOnceWith(
      remote,
      expect.stringMatching(/^\/tmp\/pwx-att-1-[0-9a-f]{12}\.sock$/),
    );
  });

  it("refuses remote on any agent but claude, starting nothing", async () => {
    const { executor, factory, remoteCleanup } = await setupRemote([], { agent: "agy" });
    const request = makeRequest();
    request.contract.maxToolCalls = 5;
    await expect(executor.runAgentStep(request, new AbortController().signal)).rejects.toThrow(
      /sets remote with agent "agy", but remote works only with "claude"/,
    );
    expect(factory).not.toHaveBeenCalled();
    expect(remoteCleanup).not.toHaveBeenCalled();
  });

  it("refuses maxToolCalls on a remote claude step, starting nothing", async () => {
    const { executor, factory, remoteCleanup } = await setupRemote([]);
    const request = makeRequest();
    request.contract.maxToolCalls = 5;
    await expect(executor.runAgentStep(request, new AbortController().signal)).rejects.toThrow(
      /sets maxToolCalls with remote/,
    );
    expect(factory).not.toHaveBeenCalled();
    expect(remoteCleanup).not.toHaveBeenCalled();
  });

  it("starts local steps exactly as before: no relay, no override, no remote cleanup", async () => {
    const { executor, factory } = await setup([
      async (call) => void (await call(submit({ answer: 4 }))),
    ]);
    await executor.runAgentStep(makeRequest(), new AbortController().signal);
    expect(factory.mock.calls[0]![0]).not.toHaveProperty("agentArgv");
    expect(factory.mock.calls[0]![0].mcpServers[0]!.command).toBe(process.execPath);
  });
});

describe("claudeAgentProcessEnv", () => {
  it("loads the step-budget mod from the checkout and sets the step's budget", () => {
    expect(claudeAgentProcessEnv({ agent: "claude", maxToolCalls: 7 })).toEqual({
      CLAUDE_CODE_PLUGIN_DIRS: STEP_BUDGET_MOD_DIR,
      [MAX_TOOL_CALLS_ENV]: "7",
    });
    expect(MAX_TOOL_CALLS_ENV).toBe("PI_WORKFLOWS_MAX_TOOL_CALLS");
  });

  it("points at the mod folder in this checkout, wherever it is", () => {
    expect(path.isAbsolute(STEP_BUDGET_MOD_DIR)).toBe(true);
    expect(STEP_BUDGET_MOD_DIR).toBe(
      path.resolve(import.meta.dirname, "../claude-mods/step-budget"),
    );
    expect(fs.existsSync(path.join(STEP_BUDGET_MOD_DIR, ".claude-plugin", "plugin.json"))).toBe(
      true,
    );
    expect(fs.existsSync(path.join(STEP_BUDGET_MOD_DIR, "hooks", "register.ts"))).toBe(true);
  });

  it("sets no budget variable when the step has none", () => {
    expect(claudeAgentProcessEnv({ agent: "claude" })).toEqual({
      CLAUDE_CODE_PLUGIN_DIRS: STEP_BUDGET_MOD_DIR,
    });
  });

  it("gives other agents and a remote Claude no environment", () => {
    expect(claudeAgentProcessEnv({ agent: "agy", maxToolCalls: 3 })).toBeUndefined();
    expect(
      claudeAgentProcessEnv({ agent: "claude", agentArgv: ["ssh", "box", "claude"] }),
    ).toBeUndefined();
  });
});

describe("shared Claude sessions", () => {
  const stepRequest = (
    nodeId: string,
    session: NonNullable<AgentStepRequest["session"]>,
    tools: string[],
  ) => {
    const requestId = `req-${nodeId}`;
    const request = makeRequest({ session });
    request.contract = {
      ...request.contract,
      requestId,
      nodeId,
      attemptId: `att-${nodeId}`,
      allowedTools: tools,
    };
    return {
      request,
      requestId,
      submit: (output: unknown) => ({ action: "submit", requestId, output }),
    };
  };
  const session = { name: "work", allowedTools: ["Read", "Grep", "Edit"] };

  async function sharedSetup(
    behaviours: Behaviour[],
    fake: ConstructorParameters<typeof FakeRuntime>[2] = {},
  ) {
    const sessions = new AcpxSessionPool();
    const made = await setup(behaviours, { sessions, model: "sonnet" }, fake);
    return { ...made, sessions };
  }

  it("runs two steps in one persistent session created with the union of their tools", async () => {
    const scout = stepRequest("scout", session, ["Read", "Grep"]);
    const build = stepRequest("build", session, ["Read", "Edit"]);
    const { executor, factory, runtime, sessions } = await sharedSetup([
      async (call) => void (await call(scout.submit({ found: 1 }))),
      async (call) => void (await call(build.submit({ built: 1 }))),
    ]);
    const signal = new AbortController().signal;
    const first = await executor.runAgentStep(scout.request, signal);
    const second = await executor.runAgentStep(build.request, signal);
    expect(first.output).toEqual({ found: 1 });
    expect(second.output).toEqual({ built: 1 });

    expect(factory).toHaveBeenCalledTimes(1);
    expect(runtime().sessions).toHaveLength(1);
    expect(runtime().sessions[0]).toMatchObject({
      mode: "persistent",
      sessionOptions: {
        allowedTools: ["Read", "Grep", "Edit", "mcp__workflow__workflow"],
      },
    });
    expect(runtime().sessions[0]!.sessionKey).toMatch(/^workflow-session-run-1-work-[0-9a-f]{8}$/);
    // Same session for both turns; the step ending did not shut the agent down.
    expect(runtime().turnHandles).toHaveLength(2);
    expect(runtime().turnHandles[1]).toBe(runtime().turnHandles[0]);
    expect(runtime().shutdowns).toBe(0);
    // The model is set for every step; the mode only when the session is created.
    expect(runtime().controls).toEqual(["mode:default", "model:sonnet", "model:sonnet"]);
    // The rest of each turn was cancelled after its submission.
    expect(runtime().cancels).toBe(2);
    // Limits ride the step file, not the launch environment.
    expect(factory.mock.calls[0]![0].stepFile).toBeDefined();
    expect(factory.mock.calls[0]![0]).not.toHaveProperty("maxToolCalls");

    await sessions.close();
    expect(runtime().closes).toEqual([
      { sessionKey: runtime().sessions[0]!.sessionKey, discard: true },
    ]);
    expect(runtime().shutdowns).toBe(1);
  });

  it("writes the step's own tools and budget to the step file before each step", async () => {
    const scout = stepRequest("scout", session, ["Read", "Grep"]);
    scout.request.contract.maxToolCalls = 3;
    const build = stepRequest("build", session, ["Read", "Edit"]);
    const seen: unknown[] = [];
    let stepFile = "";
    const readFile = async (call: Call, submitArgs: unknown) => {
      seen.push(JSON.parse(await fs.promises.readFile(stepFile, "utf8")));
      await call(submitArgs);
    };
    const { executor, factory, sessions } = await sharedSetup([
      async (call) => {
        stepFile = factory.mock.calls[0]![0].stepFile!;
        await readFile(call, scout.submit({ ok: 1 }));
      },
      async (call) => await readFile(call, build.submit({ ok: 2 })),
    ]);
    const signal = new AbortController().signal;
    await executor.runAgentStep(scout.request, signal);
    await executor.runAgentStep(build.request, signal);
    expect(seen).toEqual([
      {
        attemptId: "att-scout",
        allowedTools: ["Read", "Grep"],
        maxToolCalls: 3,
      },
      { attemptId: "att-build", allowedTools: ["Read", "Edit"] },
    ]);
    await sessions.close();
  });

  it("reports the calls the mod allowed in each step, and only that step's", async () => {
    const marks = async (attemptId: string, calls: number) => {
      const stepFile = factory.mock.calls[0]![0].stepFile!;
      for (let n = 1; n <= calls; n++) {
        // The second write failed; the count is still right.
        if (n === 2) continue;
        await fs.promises.writeFile(callMarkPath(stepFile, attemptId, n), "");
      }
    };
    const first = stepRequest("first", session, ["Read"]);
    const second = stepRequest("second", session, ["Read"]);
    const { executor, factory, sessions } = await sharedSetup([
      async (call) => {
        await marks("att-first", 3);
        await call(first.submit({ ok: 1 }));
      },
      async (call) => {
        await marks("att-second", 1);
        await call(second.submit({ ok: 2 }));
      },
    ]);
    const signal = new AbortController().signal;
    expect(await executor.runAgentStep(first.request, signal)).toMatchObject({ toolCalls: 3 });
    expect(await executor.runAgentStep(second.request, signal)).toMatchObject({ toolCalls: 1 });
    await sessions.close();
  });

  it("gives the agent process the mod and the step file, not a fixed budget", async () => {
    const { factory, executor, sessions } = await sharedSetup([
      async (call) => void (await call(stepRequest("a", session, []).submit({}))),
    ]);
    const only = stepRequest("a", session, ["Read"]);
    only.request.contract.maxToolCalls = 9;
    await executor.runAgentStep(only.request, new AbortController().signal);
    const input = factory.mock.calls[0]![0];
    expect(claudeAgentProcessEnv(input)).toEqual({
      CLAUDE_CODE_PLUGIN_DIRS: STEP_BUDGET_MOD_DIR,
      [STEP_FILE_ENV]: input.stepFile,
    });
    await sessions.close();
  });

  it("routes the workflow tool to the step that holds the session, and refuses calls between steps", async () => {
    const scout = stepRequest("scout", session, ["Read"]);
    const build = stepRequest("build", session, ["Read"]);
    const answers: ToolAnswer[] = [];
    const { executor, sessions } = await sharedSetup([
      async (call) => void (await call(scout.submit({ ok: 1 }))),
      async (call) => {
        // A late call for the finished step reaches the current one and is refused by its id.
        answers.push(await call(scout.submit({ late: true })));
        await call(build.submit({ ok: 2 }));
      },
    ]);
    const signal = new AbortController().signal;
    await executor.runAgentStep(scout.request, signal);
    await executor.runAgentStep(build.request, signal);
    expect(answers[0]).toMatchObject({ isError: true });
    expect(answers[0]!.text).toContain('requestId "req-scout" does not belong to this step');
    await sessions.close();
  });

  it("keeps a fresh session for a step without session, even beside shared steps", async () => {
    const shared = stepRequest("scout", session, ["Read"]);
    const fresh = makeRequest();
    const { executor, factory, runtime, sessions } = await sharedSetup([
      async (call) => void (await call(shared.submit({ ok: 1 }))),
      async (call) => void (await call(submit({ answer: 4 }))),
    ]);
    const signal = new AbortController().signal;
    await executor.runAgentStep(shared.request, signal);
    await executor.runAgentStep(fresh, signal);
    expect(factory).toHaveBeenCalledTimes(2);
    expect(runtime().sessions[0]).toMatchObject({
      mode: "oneshot",
      sessionKey: "workflow-step-att-1",
    });
    expect(factory.mock.calls[1]![0]).not.toHaveProperty("stepFile");
    expect(runtime().shutdowns).toBe(1);
    await sessions.close();
  });

  it("continues a retried attempt in the same session", async () => {
    const scout = stepRequest("scout", session, ["Read"]);
    const retry = stepRequest("scout", session, ["Read"]);
    retry.request.contract.attemptId = "att-scout-2";
    const { executor, factory, runtime, sessions } = await sharedSetup([
      async (call) => void (await call(scout.submit({ ok: 1 }))),
      async (call) => void (await call(retry.submit({ ok: 2 }))),
    ]);
    const signal = new AbortController().signal;
    await executor.runAgentStep(scout.request, signal);
    await executor.runAgentStep(retry.request, signal);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(runtime().turnHandles[1]).toBe(runtime().turnHandles[0]);
    await sessions.close();
  });

  it("runs steps that name one session one at a time", async () => {
    const scout = stepRequest("scout", session, ["Read"]);
    const build = stepRequest("build", session, ["Read"]);
    let releaseFirst: () => void = () => undefined;
    const firstMayEnd = new Promise<void>((resolve) => (releaseFirst = resolve));
    const { executor, runtime, sessions } = await sharedSetup([
      async (call) => {
        await firstMayEnd;
        await call(scout.submit({ ok: 1 }));
      },
      async (call) => void (await call(build.submit({ ok: 2 }))),
    ]);
    const signal = new AbortController().signal;
    const first = executor.runAgentStep(scout.request, signal);
    const second = executor.runAgentStep(build.request, signal);
    await waitUntil(() => runtime?.() !== undefined && runtime().texts.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runtime().texts).toHaveLength(1);
    releaseFirst();
    await Promise.all([first, second]);
    expect(runtime().texts).toHaveLength(2);
    await sessions.close();
  });

  it("closes a session whose turn failed, so the next attempt starts a new one under the same key", async () => {
    const dir = await makeTempDir("acpx-shared-broken");
    const sessions = new AcpxSessionPool();
    const runtimes: FakeRuntime[] = [];
    const scout = stepRequest("scout", session, ["Read"]);
    const retry = stepRequest("scout", session, ["Read"]);
    retry.request.contract.attemptId = "att-scout-2";
    const executor = new AcpxStepExecutor({
      cwd: dir,
      agent: "claude",
      stateDir: path.join(dir, "state"),
      sessions,
      runtimeFactory: (input) => {
        const runtime = new FakeRuntime(
          input,
          [async (call) => void (await call(retry.submit({ ok: 2 })))],
          runtimes.length === 0 ? { failTurn: "agent died" } : {},
        );
        runtimes.push(runtime);
        return runtime;
      },
    });
    const signal = new AbortController().signal;
    await expect(executor.runAgentStep(scout.request, signal)).rejects.toThrow("agent died");
    expect(runtimes[0]!.shutdowns).toBe(1);
    const second = await executor.runAgentStep(retry.request, signal);
    expect(second.output).toEqual({ ok: 2 });
    expect(runtimes).toHaveLength(2);
    expect(runtimes[1]!.sessions[0]!.sessionKey).toBe(runtimes[0]!.sessions[0]!.sessionKey);
    await sessions.close();
    expect(runtimes[1]!.shutdowns).toBe(1);
  });

  it("keeps the session when a step ends without a submission", async () => {
    const scout = stepRequest("scout", session, ["Read"]);
    const { executor, runtime, sessions } = await sharedSetup(
      Array.from({ length: MAX_SUBMISSION_REMINDERS + 1 }, () => async () => undefined),
    );
    await expect(
      executor.runAgentStep(scout.request, new AbortController().signal),
    ).rejects.toThrow(/ended without a submission/);
    expect(runtime().shutdowns).toBe(0);
    await sessions.close();
    expect(runtime().shutdowns).toBe(1);
  });

  it("refuses a session step on a remote or non-claude executor, or without a pool, starting nothing", async () => {
    const scout = stepRequest("scout", session, ["Read"]);
    const noPool = await setup([]);
    await expect(
      noPool.executor.runAgentStep(scout.request, new AbortController().signal),
    ).rejects.toThrow(/no run-scoped session pool/);
    const remote = await setup([], {
      sessions: new AcpxSessionPool(),
      remote: { host: "box", cwd: "/work" },
    });
    await expect(
      remote.executor.runAgentStep(scout.request, new AbortController().signal),
    ).rejects.toThrow(/works only with a local "claude" agent/);
    expect(noPool.factory).not.toHaveBeenCalled();
    expect(remote.factory).not.toHaveBeenCalled();
  });

  it("ends the run's shared sessions when the routing executor closes", async () => {
    const dir = await makeTempDir("acpx-shared-routing");
    const runtimes: FakeRuntime[] = [];
    const scout = stepRequest("scout", session, ["Read"]);
    const routing = new AgentRoutingExecutor(
      { runAgentStep: async () => ({ output: {} }) },
      acpxExecutorFactory({
        cwd: dir,
        stateDir: path.join(dir, "state"),
        runtimeFactory: (input) => {
          const runtime = new FakeRuntime(input, [
            async (call) => void (await call(scout.submit({ ok: 1 }))),
          ]);
          runtimes.push(runtime);
          return runtime;
        },
      }),
    );
    scout.request.agent = "claude";
    await routing.runAgentStep(scout.request, new AbortController().signal);
    expect(runtimes[0]!.shutdowns).toBe(0);
    await routing.close();
    expect(runtimes[0]!.shutdowns).toBe(1);
    expect(runtimes[0]!.closes).toHaveLength(1);
  });
});
