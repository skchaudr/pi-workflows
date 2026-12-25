// A workflow runner whose agent steps run on a fake acpx runtime, for step.message tests.
// Turn 1 writes `PI_WORKFLOWS_TEST_TURN_STARTED` and works until it is cancelled. A later turn
// submits through the real MCP `workflow` script, but only when it carries the operator's message,
// so the run completes only if the message reached the agent.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createInterface } from "node:readline";
import type {
  AcpRuntimeEnsureInput,
  AcpRuntimeHandle,
  AcpRuntimeTurn,
  AcpRuntimeTurnInput,
  AcpRuntimeTurnResult,
} from "acpx/runtime";
import type {
  AcpxMcpServer,
  AcpxRuntimeFactoryInput,
  AcpxStepRuntime,
} from "../../src/server/acpx-executor.js";
import { runWorkflowRunner } from "../../src/server/workflow-runner-entry.js";

const STARTED = process.env.PI_WORKFLOWS_TEST_TURN_STARTED ?? "";
const OPERATOR_TEXT = process.env.PI_WORKFLOWS_TEST_OPERATOR_TEXT ?? "";

/** Call the MCP `workflow` tool once and stop the script. */
async function callWorkflowTool(server: AcpxMcpServer, args: unknown): Promise<void> {
  const env = { ...process.env, ...Object.fromEntries(server.env.map((e) => [e.name, e.value])) };
  const child = spawn(server.command, server.args, { env, stdio: ["pipe", "pipe", "ignore"] });
  const answers = new Map<number, () => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    answers.get((JSON.parse(line) as { id?: number }).id ?? -1)?.();
  });
  const request = (id: number, method: string, params: unknown) =>
    new Promise<void>((resolve) => {
      answers.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await request(1, "initialize", { protocolVersion: "2024-11-05" });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  await request(2, "tools/call", { name: "workflow", arguments: args });
  child.stdin.end();
}

class SteeredRuntime implements AcpxStepRuntime {
  private turns = 0;
  /** The step's requestId, as JSON text, read from its first prompt. */
  private requestId: string | undefined;

  constructor(private readonly input: AcpxRuntimeFactoryInput) {}

  async ensureSession(input: AcpRuntimeEnsureInput): Promise<AcpRuntimeHandle> {
    return { sessionKey: input.sessionKey, backend: "fake", runtimeSessionName: "fake" };
  }

  async setModel(): Promise<void> {}

  async setMode(): Promise<void> {}

  startTurn(input: AcpRuntimeTurnInput): AcpRuntimeTurn {
    const first = this.turns++ === 0;
    if (first) this.requestId = /"requestId": ("[^"]+")/u.exec(input.text)?.[1];
    let cancel: () => void = () => undefined;
    const cancelled = new Promise<AcpRuntimeTurnResult>((resolve) => {
      cancel = () => resolve({ status: "cancelled", stopReason: "cancelled" });
    });
    const played = first ? this.workUntilCancelled() : this.submitIfSteered(input.text);
    return {
      requestId: input.requestId,
      promptStarted: Promise.resolve(),
      events: (async function* () {})(),
      result: Promise.race([played, cancelled]),
      cancel: async () => cancel(),
      closeStream: async () => undefined,
    };
  }

  private workUntilCancelled(): Promise<AcpRuntimeTurnResult> {
    fs.writeFileSync(STARTED, "started");
    return new Promise(() => undefined);
  }

  private async submitIfSteered(text: string): Promise<AcpRuntimeTurnResult> {
    if (text.includes(OPERATOR_TEXT) && this.requestId !== undefined) {
      await callWorkflowTool(this.input.mcpServers[0]!, {
        action: "submit",
        requestId: JSON.parse(this.requestId) as string,
        output: { steered: true },
      });
    }
    return { status: "completed", stopReason: "end_turn" };
  }

  async shutdown(): Promise<void> {}
}

process.exitCode = await runWorkflowRunner({
  runtimeFactory: (input) => new SteeredRuntime(input),
});
