import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type {
  AcpRuntimeEnsureInput,
  AcpRuntimeHandle,
  AcpRuntimeTurn,
  AcpRuntimeTurnInput,
  AcpRuntimeTurnResult,
} from "acpx/runtime";
import { describe, expect, it } from "vitest";
import { WorkflowClient } from "../src/client/client.js";
import { customMessageContentText, renderMessageCard } from "../src/extension/message-card.js";
import {
  buildWorkflowAgentStepView,
  recoverAssistantStep,
  registerWorkflowAgentStepMessageRenderer,
  visibleAssistantText,
  WORKFLOW_AGENT_STEP_MESSAGE_SCHEMA,
  WORKFLOW_AGENT_STEP_MESSAGE_TYPE,
  type WorkflowAgentStepMessageDetails,
} from "../src/extension/step-message.js";
import type {
  AcpxMcpServer,
  AcpxRuntimeFactoryInput,
  AcpxStepRuntime,
} from "../src/server/acpx-executor.js";
import { AgentRoutingExecutor, acpxExecutorFactory } from "../src/server/agent-routing-executor.js";
import { WorkflowServer } from "../src/server/server.js";
import type { StepActivityBody } from "../src/state/step-activity.js";
import { WorkflowRunQueueStore } from "../src/workflows/queue.js";
import type { AgentStepExecutor, AgentStepRequest } from "../src/workflows/types.js";
import { makeTempDir, waitUntil } from "./helpers.js";

const theme = {
  bg: (_color: string, text: string) => text,
  fg: (_color: string, text: string) => text,
} as Theme;

const details: WorkflowAgentStepMessageDetails = {
  schema: WORKFLOW_AGENT_STEP_MESSAGE_SCHEMA,
  kind: "step",
  reason: "initial",
  requestId: "request-1",
  workflowMessageId: "message-1",
  contract: {
    requestId: "test-request-1",
    runId: "run-1",
    workflowName: "monitor",
    nodeId: "check",
    attemptId: "attempt-1",
    completion: "submit",
    expectedOutput: `{ "route": "continue" }`,
  },
  presentation: {
    runTitle: "Watch deploy",
    statusDetail: "Checking the monitored target",
  },
};

describe("workflow agent-step messages", () => {
  it("builds a compact view without the model prompt", () => {
    const view = buildWorkflowAgentStepView(
      { content: "Large model instructions", details },
      false,
    );

    expect(view).toEqual({
      title: "▶ Watch deploy › check",
      status: "Checking the monitored target",
    });
    expect(JSON.stringify(view)).not.toContain("Large model instructions");
  });

  it("shows exact contract fields and the full prompt when expanded", () => {
    const view = buildWorkflowAgentStepView(
      {
        content: "First line\nSecond \u001b[31mline\u001b[0m",
        details: { ...details, reason: "resumed" },
      },
      true,
    );

    expect(view.title).toBe("↻ Watch deploy › check · resumed");
    expect(view.expandedText).toContain("Workflow: monitor");
    expect(view.expandedText).toContain("Run id: run-1");
    expect(view.expandedText).toContain("Attempt id: attempt-1");
    expect(view.expandedText).toContain(`Expected output: { "route": "continue" }`);
    expect(view.expandedText).toContain("First line\nSecond line");
    expect(view.expandedText).not.toContain("\u001b");
  });

  it("describes assistant response completion in the expanded view", () => {
    const view = buildWorkflowAgentStepView(
      {
        content: "Reply normally",
        details: {
          ...details,
          contract: {
            requestId: "test-request-1",
            runId: details.contract.runId,
            workflowName: details.contract.workflowName,
            nodeId: details.contract.nodeId,
            attemptId: details.contract.attemptId,
            completion: "assistant",
            maxOutputChars: 2000,
          },
        },
      },
      true,
    );

    expect(view.expandedText).toContain("Completion: assistant response");
    expect(view.expandedText).toContain(
      "Expected output: normal assistant response (maximum 2000 characters)",
    );
  });

  it("recovers only the visible response for the exact attempt", () => {
    const assistantDetails: WorkflowAgentStepMessageDetails = {
      schema: WORKFLOW_AGENT_STEP_MESSAGE_SCHEMA,
      kind: "step",
      reason: "initial",
      requestId: "request-2",
      workflowMessageId: "message-2",
      contract: {
        requestId: "test-request-1",
        runId: "run-1",
        workflowName: "monitor",
        nodeId: "summary",
        attemptId: "attempt-2",
        completion: "assistant",
      },
    };
    const entries = [
      {
        id: "prompt-other",
        type: "custom_message",
        customType: WORKFLOW_AGENT_STEP_MESSAGE_TYPE,
        details: {
          ...assistantDetails,
          contract: { ...assistantDetails.contract, attemptId: "old" },
        },
      },
      {
        id: "answer-other",
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "old answer" }],
          stopReason: "stop",
        },
      },
      {
        id: "prompt-2",
        type: "custom_message",
        customType: WORKFLOW_AGENT_STEP_MESSAGE_TYPE,
        details: assistantDetails,
      },
      {
        id: "tool-only",
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "I will read the file first." },
            { type: "toolCall", name: "read" },
          ],
          stopReason: "toolUse",
        },
      },
      {
        id: "answer-2",
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "visible answer" }],
          stopReason: "stop",
        },
      },
      {
        id: "later-user",
        type: "message",
        message: { role: "user", content: "unrelated question" },
      },
      {
        id: "later-answer",
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "unrelated answer" }],
          stopReason: "stop",
        },
      },
    ];

    expect(recoverAssistantStep(entries.slice(0, 4), assistantDetails.contract)).toBeUndefined();
    expect(recoverAssistantStep(entries, assistantDetails.contract)).toMatchObject({
      output: "visible answer",
      conversation: { firstEntryId: "prompt-2", lastEntryId: "answer-2" },
      assistantMessage: {
        entryId: "answer-2",
        recovered: true,
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
    expect(
      recoverAssistantStep(entries, { ...assistantDetails.contract, attemptId: "missing" }),
    ).toBeUndefined();
    expect(
      recoverAssistantStep(entries, { ...assistantDetails.contract, completion: "submit" }),
    ).toBeUndefined();

    const withoutIds = [
      {
        type: "custom_message",
        customType: WORKFLOW_AGENT_STEP_MESSAGE_TYPE,
        details: {
          ...assistantDetails,
          contract: { ...assistantDetails.contract, maxOutputChars: 100 },
        },
      },
      null,
      { type: "metadata" },
      {
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "response without ids" }],
          stopReason: "length",
        },
      },
    ];
    expect(
      recoverAssistantStep(withoutIds, { ...assistantDetails.contract, maxOutputChars: 100 }),
    ).toEqual({
      output: "response without ids",
      assistantMessage: {
        recovered: true,
        maxChars: 100,
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
    expect(
      recoverAssistantStep(
        [
          withoutIds[0],
          {
            type: "custom_message",
            customType: WORKFLOW_AGENT_STEP_MESSAGE_TYPE,
            details: assistantDetails,
          },
        ],
        { ...assistantDetails.contract, maxOutputChars: 100 },
      ),
    ).toBeUndefined();
  });

  it("rejects invalid visible assistant responses", () => {
    expect(() => visibleAssistantText(null)).toThrow(
      "Assistant step settled without a final assistant message",
    );
    expect(() => visibleAssistantText({ role: "user", content: [] })).toThrow(
      "Assistant step settled without a final assistant message",
    );
    expect(() => visibleAssistantText({ role: "assistant", content: [] })).toThrow(
      "Assistant step settled without a final assistant message",
    );
    expect(() =>
      visibleAssistantText({
        role: "assistant",
        content: [{ type: "text", text: "partial" }],
        stopReason: "error",
        errorMessage: "provider failed",
      }),
    ).toThrow("provider failed");
    expect(() =>
      visibleAssistantText({
        role: "assistant",
        content: [{ type: "text", text: "partial" }],
        stopReason: "toolUse",
      }),
    ).toThrow('Assistant step stopped with "toolUse" before a final response');
    expect(() =>
      visibleAssistantText({
        role: "assistant",
        content: [{ type: "toolCall", name: "read" }],
        stopReason: "stop",
      }),
    ).toThrow("Assistant step returned no visible text");
    expect(() =>
      visibleAssistantText(
        {
          role: "assistant",
          content: [{ type: "text", text: "too long" }],
          stopReason: "length",
        },
        3,
      ),
    ).toThrow("Assistant response has 8 characters, above the configured limit of 3");
  });

  it("renders malformed details safely", () => {
    const view = buildWorkflowAgentStepView(
      { content: "Do work", details: { schema: "wrong", contract: null } },
      true,
    );

    expect(view.title).toBe("▶ Workflow › step");
    expect(view.expandedText).toContain("Run id: unknown");
    expect(view.expandedText).toContain("Do work");
  });

  it("normalizes custom message content and optional card rows", () => {
    expect(customMessageContentText(3)).toBe("");
    expect(customMessageContentText([null, 1, {}, { text: 2 }, { text: "first\r\nsecond" }])).toBe(
      "first\nsecond",
    );
    expect(renderMessageCard({ title: "Only a title" }, theme).render(40).join("\n")).toContain(
      "Only a title",
    );
  });

  it("registers a bounded renderer for collapsed and expanded views", () => {
    let renderer:
      | ((
          message: never,
          options: { expanded: boolean },
          renderTheme: Theme,
        ) => {
          render(width: number): string[];
        })
      | undefined;
    const pi = {
      registerMessageRenderer: (customType: string, candidate: typeof renderer) => {
        expect(customType).toBe(WORKFLOW_AGENT_STEP_MESSAGE_TYPE);
        renderer = candidate;
      },
    } as unknown as ExtensionAPI;
    registerWorkflowAgentStepMessageRenderer(pi);

    const message = {
      role: "custom",
      customType: WORKFLOW_AGENT_STEP_MESSAGE_TYPE,
      content: "Large model instructions",
      display: true,
      details,
      timestamp: Date.now(),
    };
    const collapsed = renderer?.(message as never, { expanded: false }, theme).render(32) ?? [];
    expect(collapsed.some((line) => line.includes("Watch deploy"))).toBe(true);
    expect(collapsed.join("\n")).not.toContain("Large model instructions");
    expect(collapsed.every((line) => visibleWidth(line) <= 32)).toBe(true);

    const expanded = renderer?.(message as never, { expanded: true }, theme).render(40) ?? [];
    expect(expanded.join("\n")).toContain("Large model instructions");
    expect(expanded.every((line) => visibleWidth(line) <= 40)).toBe(true);
  });
});

/** The real MCP `workflow` script, driven the way an agent would call it. */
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

  request(method: string, params?: unknown): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const answer = new Promise<Record<string, unknown>>((resolve) => this.waiting.set(id, resolve));
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return answer;
  }

  async close(): Promise<void> {
    this.child.stdin!.end();
    await this.exited;
  }
}

/**
 * Turn 1 works until it is cancelled. Turn 2 submits, but only when it was given the operator's
 * message, so the test fails if the message never reaches the agent.
 */
class SteeredRuntime implements AcpxStepRuntime {
  readonly texts: string[] = [];
  readonly handles: AcpRuntimeHandle[] = [];
  readonly sessions: AcpRuntimeEnsureInput[] = [];
  readonly results: AcpRuntimeTurnResult[] = [];
  /** Shutdowns seen when each turn started: the session must still be open for turn 2. */
  readonly shutdownsAtTurn: number[] = [];
  /** Cancels seen when each turn started; an accepted submission also cancels the rest of its turn. */
  readonly cancelsAtTurn: number[] = [];
  cancels = 0;
  shutdowns = 0;
  private client: McpClient | undefined;

  constructor(
    readonly input: AcpxRuntimeFactoryInput,
    private readonly operatorText: string,
  ) {}

  async ensureSession(input: AcpRuntimeEnsureInput): Promise<AcpRuntimeHandle> {
    this.sessions.push(input);
    return { sessionKey: input.sessionKey, backend: "fake", runtimeSessionName: "fake" };
  }

  async setModel(): Promise<void> {}

  async setMode(): Promise<void> {}

  startTurn(input: AcpRuntimeTurnInput): AcpRuntimeTurn {
    const index = this.texts.push(input.text) - 1;
    this.handles.push(input.handle);
    this.shutdownsAtTurn.push(this.shutdowns);
    this.cancelsAtTurn.push(this.cancels);
    let cancel: () => void = () => undefined;
    const cancelled = new Promise<AcpRuntimeTurnResult>((resolve) => {
      cancel = () => resolve({ status: "cancelled", stopReason: "cancelled" });
    });
    const played =
      index === 0
        ? new Promise<AcpRuntimeTurnResult>(() => undefined)
        : this.submitIfSteered(input.text);
    const result = Promise.race([played, cancelled]).then((value) => {
      this.results.push(value);
      return value;
    });
    return {
      requestId: input.requestId,
      promptStarted: Promise.resolve(),
      events: (async function* () {})(),
      result,
      cancel: async () => {
        this.cancels += 1;
        cancel();
      },
      closeStream: async () => undefined,
    };
  }

  private async submitIfSteered(text: string): Promise<AcpRuntimeTurnResult> {
    if (text.includes(this.operatorText)) {
      this.client ??= await McpClient.start(this.input.mcpServers[0]!);
      await this.client.request("tools/call", {
        name: "workflow",
        arguments: { action: "submit", requestId: "req-1", output: { answer: "10 in base 8" } },
      });
    }
    return { status: "completed", stopReason: "end_turn" };
  }

  async shutdown(): Promise<void> {
    this.shutdowns += 1;
    await this.client?.close();
  }
}

describe("step.message: an operator message for a running acpx step", () => {
  it("interrupt cancels the turn in flight, keeps the session and delivers the message as the next turn", async () => {
    const operatorText = "Answer in base 8.";
    const dir = await makeTempDir("step-message-acpx");
    const runtimes: SteeredRuntime[] = [];
    const router = new AgentRoutingExecutor(
      { runAgentStep: async () => ({ output: null }) } satisfies AgentStepExecutor,
      acpxExecutorFactory({
        cwd: dir,
        stateDir: path.join(dir, "state"),
        abortGraceMs: 500,
        runtimeFactory: (input) => {
          const runtime = new SteeredRuntime(input, operatorText);
          runtimes.push(runtime);
          return runtime;
        },
      }),
    );
    const activity: StepActivityBody[] = [];
    const request: AgentStepRequest = {
      contract: {
        requestId: "req-1",
        runId: "run-1",
        workflowName: "demo",
        nodeId: "implement",
        attemptId: "att-1",
        completion: "submit",
        expectedOutput: "an object with an answer",
        allowedTools: ["Read"],
      },
      agent: "claude",
      prompt: "Work out 4+4.",
      accept: async (output) => ({ ok: true as const, value: output }),
      onActivity: (body) => activity.push(body),
    };

    const step = router.runAgentStep(request, new AbortController().signal);
    await waitUntil(() => runtimes[0]?.texts.length === 1);
    expect(router.message({ text: operatorText, mode: "interrupt" })).toBe(1);
    const result = await step;

    const runtime = runtimes[0]!;
    expect(result.output).toEqual({ answer: "10 in base 8" });
    // The first turn was cancelled for the message, not failed, and no reminder was sent.
    expect(runtime.cancelsAtTurn).toEqual([0, 1]);
    expect(runtime.results[0]).toEqual({ status: "cancelled", stopReason: "cancelled" });
    expect(runtime.texts).toHaveLength(2);
    expect(runtime.texts[1]).toContain(operatorText);
    expect(runtime.texts[1]).not.toContain("has not received your submission");
    // Same live session: one session, one handle, nothing shut down before the second turn.
    expect(runtimes).toHaveLength(1);
    expect(runtime.sessions).toHaveLength(1);
    expect(runtime.handles[1]).toBe(runtime.handles[0]);
    expect(runtime.shutdownsAtTurn).toEqual([0, 0]);
    expect(activity).toContainEqual({ kind: "operator_message", text: operatorText });
    // Once the step is over there is nobody to message.
    expect(router.message({ text: "late", mode: "interrupt" })).toBe(0);
    await router.close();
  });

  it("reaches a running agent step through a real server and runner, and refuses a run with none", async () => {
    const operatorText = "Use the v2 endpoint instead.";
    const cwd = await makeTempDir("step-message-server-project");
    const databasePath = path.join(await makeTempDir("step-message-server-state"), "state.sqlite");
    const turnStarted = path.join(cwd, "turn.started");
    const workflowPath = path.join(cwd, "steer.workflow.ts");
    await fs.writeFile(
      workflowPath,
      `import { agent, defineWorkflow } from ${JSON.stringify(path.resolve("src/workflows/index.ts"))};
export default defineWorkflow({ name: "steer", startAt: "work", nodes: {
  work: agent({ prompt: () => "Call the API.", agent: "claude", allowedTools: [] }),
}, edges: [] });`,
    );
    const server = new WorkflowServer({
      databasePath,
      claimPollMs: 10,
      maxRunners: 1,
      runnerEntryPath: path.resolve("test/fixtures/step-message-runner.ts"),
      env: {
        NODE_OPTIONS: `--import ${createRequire(import.meta.url).resolve("tsx")}`,
        PI_WORKFLOWS_TEST_TURN_STARTED: turnStarted,
        PI_WORKFLOWS_TEST_OPERATOR_TEXT: operatorText,
      },
    });
    const client = new WorkflowClient({ databasePath });
    await server.start();
    const queue = new WorkflowRunQueueStore(databasePath, { readOnly: true, global: true });
    try {
      expect(
        (await client.sendStepMessage("missing-run", operatorText)).outcome,
        "unknown run",
      ).toBe("notFound");
      const resolved = await client.resolveWorkflow({ cwd, workflowRef: workflowPath });
      const start = await client.request({
        operation: "run.start",
        runId: "steered-run",
        payload: {
          ...resolved,
          projectPath: cwd,
          originSessionId: "steer-session",
          executionMode: "headless",
          input: {},
          launchOptions: {},
        },
      });
      expect(start, JSON.stringify(start)).toMatchObject({ outcome: "accepted" });
      await waitUntil(() => existsSync(turnStarted), 30_000);

      const sent = await client.sendStepMessage("steered-run", operatorText);
      expect(sent, JSON.stringify(sent)).toMatchObject({
        outcome: "accepted",
        receipt: { runId: "steered-run", delivered: true, mode: "interrupt", nodeId: "work" },
      });
      // Turn 1 never ends by itself: the run finishes only because the message reached the agent.
      await waitUntil(() => queue.getWorkflowRun("steered-run")?.status === "done", 30_000);
      const view = await client.getRun("steered-run");
      expect(JSON.stringify(view)).toContain("steered");

      const after = await client.sendStepMessage("steered-run", "too late");
      expect(after.outcome).toBe("rejected");
      expect(after.error).toContain("no active runner");
    } finally {
      await client.close();
      await server.stop();
      queue.close();
    }
  }, 60_000);

  it("run.resume during a pause's runner shutdown resumes the run once that runner exits", async () => {
    const cwd = await makeTempDir("step-message-pause-project");
    const databasePath = path.join(await makeTempDir("step-message-pause-state"), "state.sqlite");
    const workflowPath = path.join(cwd, "gate.workflow.ts");
    await fs.writeFile(
      workflowPath,
      `import fs from "node:fs/promises";
import { compute, defineWorkflow } from ${JSON.stringify(path.resolve("src/workflows/index.ts"))};
export default defineWorkflow({ name: "gate", startAt: "work", nodes: {
  work: compute({ run: async ({ input }) => {
    await fs.writeFile(input.started, "started");
    for (;;) {
      try { await fs.access(input.release); break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    return { done: true };
  } }),
}, edges: [] });`,
    );
    const server = new WorkflowServer({ databasePath, claimPollMs: 10, maxRunners: 1 });
    const client = new WorkflowClient({ databasePath });
    await server.start();
    const queue = new WorkflowRunQueueStore(databasePath, { readOnly: true, global: true });
    const started = path.join(cwd, "run.started");
    const release = path.join(cwd, "run.release");
    try {
      const resolved = await client.resolveWorkflow({ cwd, workflowRef: workflowPath });
      const start = await client.request({
        operation: "run.start",
        runId: "paused-run",
        payload: {
          ...resolved,
          projectPath: cwd,
          originSessionId: "pause-session",
          executionMode: "headless",
          input: { started, release },
          launchOptions: {},
        },
      });
      expect(start, JSON.stringify(start)).toMatchObject({ outcome: "accepted" });
      await waitUntil(() => existsSync(started), 30_000);

      const paused = await client.request({ operation: "run.pause", runId: "paused-run" });
      expect(paused).toMatchObject({ outcome: "accepted", receipt: { paused: true } });
      // The pause's runner is still stopping: this resume is the race.
      await fs.rm(started);
      const resumed = await client.request({ operation: "run.resume", runId: "paused-run" });
      expect(resumed).toMatchObject({
        outcome: "accepted",
        receipt: { resumeAfterPause: true, alreadyRunning: false },
      });

      // A new runner picks the run up again instead of leaving it parked and paused.
      await waitUntil(() => existsSync(started), 30_000);
      expect(queue.isWorkflowRunPaused("paused-run")).toBe(false);
      await fs.writeFile(release, "release");
      await waitUntil(() => queue.getWorkflowRun("paused-run")?.status === "done", 30_000);
    } finally {
      await client.close();
      await server.stop();
      queue.close();
    }
  }, 60_000);
});
