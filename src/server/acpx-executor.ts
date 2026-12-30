import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AcpPermissionDecision,
  AcpPermissionRequest,
  AcpProcessLifecycle,
  AcpRuntimeEnsureInput,
  AcpRuntimeEvent,
  AcpRuntimeHandle,
  AcpRuntimeTurn,
  AcpRuntimeTurnInput,
  AcpRuntimeTurnResult,
} from "acpx/runtime";
import type { StepActivityBody } from "../state/step-activity.js";
import { CancelledError, errorMessage } from "../workflows/errors.js";
import { isHarnessControlledAgent, type HarnessControlledAgent } from "../workflows/schema.js";
import {
  parseWorkflowSubmissionInput,
  WorkflowSubmissionToolParameters,
  type WorkflowSubmissionInput,
} from "../workflows/tool-input.js";
import type {
  AgentStepExecutor,
  AgentStepRequest,
  AgentStepSubmission,
  RemoteAgentTarget,
} from "../workflows/types.js";
import {
  SubmissionChannel,
  type ChannelAnswer,
  type ChannelCall,
  type ChannelHandler,
} from "./acpx-submission-channel.js";
import { AgyStepGate } from "./agy-step-gate.js";
import { MAX_SUBMISSION_REMINDERS } from "./recovery.js";
import type { SupervisedProcessRegistry } from "./rpc-executor.js";
import { stepActivityFromAcpx } from "./step-activity.js";

// Production resolves the compiled .js; tests and dev checkouts run the .ts source, which node
// type-strips (the script imports nothing from the package).
const MCP_SCRIPT_PATH = scriptPath("acpx-submit-mcp");
const AGY_HOOK_SCRIPT_PATH = scriptPath("acpx-agy-hook");
const REMOTE_RELAY_SCRIPT_PATH = scriptPath("acpx-remote-relay");
/** The folder of the Claude Code mod that enforces a Claude step's tool-call budget. Beside `src` and `dist`. */
export const STEP_BUDGET_MOD_DIR = fileURLToPath(
  new URL("../../claude-mods/step-budget", import.meta.url),
);
/** The variable the `step-budget` mod reads its budget from. */
export const MAX_TOOL_CALLS_ENV = "PI_WORKFLOWS_MAX_TOOL_CALLS";
/** The variable the `step-budget` mod reads a shared session's current step limits file from. */
export const STEP_FILE_ENV = "PI_WORKFLOWS_STEP_FILE";

function scriptPath(name: string): string | undefined {
  return [`./${name}.js`, `./${name}.ts`]
    .map((candidate) => fileURLToPath(new URL(candidate, import.meta.url)))
    .find((candidate) => fs.existsSync(candidate));
}
const DEFAULT_ABORT_GRACE_MS = 3_000;

/** A stdio MCP server as acpx's runtime takes it (the ACP stdio shape). */
export type AcpxMcpServer = {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
};

export type AcpxRuntimeFactoryInput = {
  /** The acpx agent the step runs on; the runtime prepares that agent's harness before launch. */
  agent: string;
  cwd: string;
  stateDir: string;
  mcpServers: AcpxMcpServer[];
  processLifecycle: AcpProcessLifecycle;
  /** Replaces the registry's launch command for `agent`; set when the agent runs on another machine. */
  agentArgv?: string[];
  /** A local Claude step's tool-call budget, enforced by the `step-budget` mod (`claudeAgentProcessEnv`). */
  maxToolCalls?: number;
  /**
   * A shared Claude session's step file. The executor rewrites it before each step with that step's
   * attempt, tools and budget; the `step-budget` mod reads it on every call, so the limits can
   * change while the agent process, whose environment is fixed at launch, keeps running.
   */
  stepFile?: string;
};

/** The part of acpx's runtime a step uses; tests inject a fake. */
export interface AcpxStepRuntime {
  ensureSession(input: AcpRuntimeEnsureInput): Promise<AcpRuntimeHandle>;
  setModel(input: { handle: AcpRuntimeHandle; model: string }): Promise<void>;
  setMode(input: { handle: AcpRuntimeHandle; mode: string }): Promise<void>;
  startTurn(input: AcpRuntimeTurnInput): AcpRuntimeTurn;
  /** Ends a session and, with `discardPersistentState`, forgets its record. Persistent sessions only. */
  close?(input: {
    handle: AcpRuntimeHandle;
    reason: string;
    discardPersistentState?: boolean;
  }): Promise<void>;
  shutdown(): Promise<void>;
}

export type AcpxRuntimeFactory = (
  input: AcpxRuntimeFactoryInput,
) => AcpxStepRuntime | Promise<AcpxStepRuntime>;

export type AcpxStepExecutorOptions = {
  cwd: string;
  /** An acpx agent name; steps run only on one of `HARNESS_CONTROLLED_AGENTS`. */
  agent: string;
  /** Applied with `setModel` when present; otherwise the agent's default model runs. */
  model?: string;
  /** Where acpx keeps its session records. Not the user's own acpx state. */
  stateDir: string;
  /** How long cancel and shutdown may take before leftover agent processes get SIGKILL. */
  abortGraceMs?: number;
  /**
   * Told about every agent process the step starts and ends, so a server can reap a process whose
   * runner died before it could.
   */
  registry?: SupervisedProcessRegistry;
  runtimeFactory?: AcpxRuntimeFactory;
  /**
   * Run the agent on another machine over ssh (`claude` only). `cwd` above stays the local folder
   * acpx starts the relay in; the agent works in `remote.cwd`.
   */
  remote?: RemoteAgentTarget;
  /** Removes the step's forwarded socket on the remote machine. Tests replace the ssh call. */
  remoteCleanup?: (remote: RemoteAgentTarget, socketPath: string) => Promise<void>;
  /**
   * The run's shared Claude sessions. A step that names a `session` runs in its pool; every
   * executor of one run is given the same pool, which the run closes when it ends.
   */
  sessions?: AcpxSessionPool;
};

/**
 * What a local Claude step's agent process gets on top of what it inherits: the `step-budget` mod
 * (Claude Code loads mods from `CLAUDE_CODE_PLUGIN_DIRS`) and, when the step has one, its budget.
 * The mod refuses calls past the budget before they run and does nothing without the variable. A
 * shared session passes `stepFile` instead: the limits of whichever step is running, which change
 * between steps. A step on another agent, or whose agent runs elsewhere (`agentArgv`), gets none.
 */
export function claudeAgentProcessEnv(
  input: Pick<AcpxRuntimeFactoryInput, "agent" | "agentArgv" | "maxToolCalls" | "stepFile">,
): Record<string, string> | undefined {
  if (input.agent !== "claude" || input.agentArgv !== undefined) return undefined;
  return {
    CLAUDE_CODE_PLUGIN_DIRS: STEP_BUDGET_MOD_DIR,
    ...(input.maxToolCalls === undefined
      ? {}
      : { [MAX_TOOL_CALLS_ENV]: String(input.maxToolCalls) }),
    ...(input.stepFile === undefined ? {} : { [STEP_FILE_ENV]: input.stepFile }),
  };
}

/** The real acpx runtime; the default for `runtimeFactory`. Exported so a live check can wrap it. */
export async function createAcpxRuntime(input: AcpxRuntimeFactoryInput): Promise<AcpxStepRuntime> {
  const acpx = await import("acpx/runtime");
  await fs.promises.mkdir(input.stateDir, { recursive: true });
  if (input.agent === "agy") await writeAgySettings();
  const agentProcessEnv = claudeAgentProcessEnv(input);
  return acpx.createAcpRuntime({
    cwd: input.cwd,
    ...(agentProcessEnv === undefined ? {} : { agentProcessEnv }),
    sessionStore: acpx.createFileSessionStore({ stateDir: input.stateDir }),
    agentRegistry: acpx.createAgentRegistry({
      overrides: {
        agy: AGY_ARGV,
        ...(input.agentArgv === undefined ? {} : { [input.agent]: input.agentArgv }),
      },
    }),
    // The step's allowed tools never ask (they are in the session's allowedTools). Anything else
    // reaches acpx as a permission request, and a headless step has nobody to answer it: deny.
    permissionMode: "deny-all",
    nonInteractivePermissions: "deny",
    mcpServers: input.mcpServers,
    processLifecycle: input.processLifecycle,
  });
}

/**
 * How a step sets each agent's harness instead of inheriting the machine's interactive settings.
 * `mode` is applied with `setMode` after the session opens: Claude otherwise starts in the user's
 * `defaultMode` (for example bypassPermissions), which skips permission checks entirely.
 * `workflowTool` is the name the agent gives the MCP `workflow` tool, added to every allowlist.
 */
const HARNESS: Record<HarnessControlledAgent, Harness> = {
  claude: { mode: "default", workflowTool: "mcp__workflow__workflow", decidesEachCall: false },
  agy: { mode: "default", workflowTool: "workflow", decidesEachCall: true },
};

/**
 * `decidesEachCall`: the step decides every tool call before it runs (agy, through its hooks and
 * `toolPermission: "strict"`), so it can give reasons and count calls. Otherwise the allowlist goes
 * into the session and the agent runs those tools without asking.
 */
type Harness = { mode: string; workflowTool: string; decidesEachCall: boolean };

/**
 * agy reads its settings from `~/.gemini/<app data dir>/settings.json`; the name must be relative.
 * Steps use a folder pi-workflows writes, never the operator's own (`antigravity-cli`), whose
 * settings may approve every tool call without asking. The step's own hook (written into the
 * step's folder as `.agents/hooks.json`) decides each call first; under `strict` every call, reads
 * included, then also reaches the step as a permission request (docs/AGY_HARNESS.md).
 */
export const AGY_APP_DATA_DIR = "pi-workflows-agy";
const AGY_ARGV = ["agy", "acp", "--sandbox", "--app-data-dir", AGY_APP_DATA_DIR];
export const AGY_SETTINGS = { toolPermission: "strict", enableTerminalSandbox: true } as const;

async function writeAgySettings(): Promise<void> {
  const dir = path.join(os.homedir(), ".gemini", AGY_APP_DATA_DIR);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(
    path.join(dir, "settings.json"),
    `${JSON.stringify(AGY_SETTINGS, null, 2)}\n`,
  );
}

/**
 * Runs agent steps through acpx, so a step can run on another agent such as Claude. A step gets
 * a oneshot session of its own, unless it names a `session`: Claude steps of one run that name the
 * same session share one persistent session (`AcpxSessionPool`), which the run closes. The model hands its result in through an MCP tool named
 * `workflow` with the same input as the Pi `workflow` tool (`submit` and `update`); the tool
 * forwards each call over a private channel to this executor, which validates through
 * `request.accept` and answers the model. A rejected submission comes back to the model as the tool
 * result, so it corrects and submits again.
 *
 * Like the Pi executor, a step resolves as soon as its submission is accepted. Unlike Pi, a fresh
 * session belongs to the step, so the rest of the turn is cancelled and the agent is shut down
 * before the step resolves; a shared session only has the rest of the turn cancelled.
 *
 * Every step states its harness: the session gets the step's `allowedTools` plus the workflow
 * tool, the agent is put in an explicit permission mode, and acpx denies every other permission
 * request. A step without `allowedTools`, or on an agent pi-workflows cannot set up, is refused.
 * A Claude step with `assistantMessage()` answers with its visible reply instead, so the answer is
 * streamed as live text while it is written. The reply is the text after the step's last tool call.
 * A reply cut off at the model's output limit continues in the same session. `assistantMessageMode`
 * stays "unsupported": it describes steps that need an origin Pi session.
 */
export class AcpxStepExecutor implements AgentStepExecutor {
  readonly assistantMessageMode = "unsupported" as const;
  readonly enforcesToolAllowlist = true;

  constructor(private readonly options: AcpxStepExecutorOptions) {}

  async runAgentStep(
    request: AgentStepRequest,
    signal: AbortSignal,
    inbox?: OperatorInbox,
  ): Promise<AgentStepSubmission> {
    throwIfAborted(signal);
    const { nodeId, allowedTools } = request.contract;
    const agent = this.options.agent;
    if (!isHarnessControlledAgent(agent)) {
      throw new Error(
        `Workflow step ${JSON.stringify(nodeId)} sets agent ${JSON.stringify(agent)}, whose permission mode and tools pi-workflows cannot set`,
      );
    }
    if (allowedTools === undefined) {
      throw new Error(
        `Workflow step ${JSON.stringify(nodeId)} sets agent ${JSON.stringify(agent)} without allowedTools`,
      );
    }
    if (this.options.remote !== undefined && agent !== "claude") {
      throw new Error(
        `Workflow step ${JSON.stringify(nodeId)} sets remote with agent ${JSON.stringify(agent)}, but remote works only with "claude"`,
      );
    }
    const harness = HARNESS[agent];
    const { session } = request;
    if (session !== undefined) {
      if (agent !== "claude" || this.options.remote !== undefined) {
        throw new Error(
          `Workflow step ${JSON.stringify(nodeId)} sets session ${JSON.stringify(session.name)}, which works only with a local "claude" agent`,
        );
      }
      if (this.options.sessions === undefined) {
        throw new Error(
          `Workflow step ${JSON.stringify(nodeId)} sets session ${JSON.stringify(session.name)}, but this executor has no run-scoped session pool`,
        );
      }
    }
    const { maxToolCalls } = request.contract;
    if (harness.decidesEachCall && maxToolCalls === undefined) {
      throw new Error(
        `Workflow step ${JSON.stringify(nodeId)} sets agent ${JSON.stringify(agent)} without maxToolCalls`,
      );
    }
    if (
      !harness.decidesEachCall &&
      maxToolCalls !== undefined &&
      this.options.remote !== undefined
    ) {
      throw new Error(
        `Workflow step ${JSON.stringify(nodeId)} sets maxToolCalls with remote: the budget reaches Claude through the local agent process's environment, which a remote agent does not get`,
      );
    }
    // A shared session is created once, for every step that names it, so it gets all their tools.
    // A fresh session that answers with its reply has no use for the workflow tool.
    const replies = request.contract.completion === "assistant";
    const tools = [
      ...(session?.allowedTools ?? allowedTools),
      ...(replies && session === undefined ? [] : [harness.workflowTool]),
    ];
    const calls =
      maxToolCalls === undefined || !harness.decidesEachCall
        ? undefined
        : new AgyStepGate(allowedTools, harness.workflowTool, this.options.cwd, maxToolCalls);
    return await new AcpxStep(this.options, request, signal, {
      mode: harness.mode,
      tools,
      calls,
      // A Claude step's budget is enforced inside its own session, by the step-budget mod.
      // A shared session's steps pass theirs through the step file instead.
      modBudget: harness.decidesEachCall || session !== undefined ? undefined : maxToolCalls,
      inbox: inbox ?? new OperatorInbox(),
    }).run();
  }
}

const NO_STEP: ChannelAnswer = {
  ok: false,
  text: "No workflow step is running in this session right now, so the workflow tool has nothing to answer. Do not call it.",
};

/** What a session is started with; the rest comes from the step's request and the executor options. */
type HostStart = {
  scriptPath: string;
  sessionKey: string;
  /** Names the remote socket of a step that runs on another machine. */
  remoteTag: string;
  harness: { mode: string; tools: string[]; withAllowedTools: boolean; modBudget?: number };
  /** Called between launching the agent and opening its session, where an aborted step stops. */
  assertOpen: () => void;
};

/**
 * One agent session and everything that goes with it: the private channel the `workflow` tool
 * reaches the executor through, the acpx runtime and session, and the agent processes. A step on a
 * fresh session owns one and closes it when the step resolves. A shared session's host lives in an
 * `AcpxSessionPool` for the whole run: its channel and MCP server config are fixed when the
 * session is created, so the channel hands each call to `stepHandler`, which is whichever step
 * holds the session at that moment.
 */
export class AcpxSessionHost {
  readonly agentPids = new Set<number>();
  /** The step running in this session now; a call that arrives with none is refused. */
  stepHandler: ChannelHandler | undefined;
  /** Told when the process registry fails; the step running now fails with it. */
  onRegistryFailure: (error: unknown) => void = () => undefined;
  runtime: AcpxStepRuntime | undefined;
  handle: AcpRuntimeHandle | undefined;
  private registrations: Promise<unknown> = Promise.resolve();
  private remoteSocketPath: string | undefined;
  private tail: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;
  private readonly graceMs: number;

  private constructor(
    private readonly options: AcpxStepExecutorOptions,
    readonly channel: SubmissionChannel,
    private readonly persistent: boolean,
  ) {
    this.graceMs = options.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS;
  }

  static async open(
    options: AcpxStepExecutorOptions,
    persistent: boolean,
  ): Promise<AcpxSessionHost> {
    let host: AcpxSessionHost | undefined;
    const channel = await SubmissionChannel.open(
      async (call) => (await host?.stepHandler?.(call)) ?? NO_STEP,
    );
    host = new AcpxSessionHost(options, channel, persistent);
    return host;
  }

  get closed(): boolean {
    return this.closing !== undefined;
  }

  /** Where the `step-budget` mod reads the current step's limits: in the channel's private folder. */
  get stepFile(): string {
    return path.join(path.dirname(this.channel.socketPath), "step.json");
  }

  /** Write the limits of the step about to run, whole, so the mod never reads half a file. */
  async writeStepFile(limits: {
    attemptId: string;
    allowedTools: string[];
    maxToolCalls?: number;
  }): Promise<void> {
    const next = `${this.stepFile}.next`;
    await fs.promises.writeFile(next, JSON.stringify(limits), { mode: 0o600 });
    await fs.promises.rename(next, this.stepFile);
  }

  /** Allowed calls of a step: the highest number the mod left beside the step file. */
  async countCalls(attemptId: string): Promise<number> {
    const prefix = `${path.basename(this.stepFile)}.${attemptId}.call-`;
    const names = await fs.promises.readdir(path.dirname(this.stepFile));
    return names
      .filter((name) => name.startsWith(prefix))
      .reduce((most, name) => Math.max(most, Number(name.slice(prefix.length)) || 0), 0);
  }

  /** Wait for the session to be free and hold it; a shared session runs one step's turns at a time. */
  async lock(signal: AbortSignal): Promise<() => void> {
    const previous = this.tail;
    let release: () => void = () => undefined;
    const mine = new Promise<void>((resolve) => (release = resolve));
    this.tail = previous.then(() => mine);
    try {
      await untilOrAbort(previous, signal);
    } catch (error) {
      release();
      throw error;
    }
    return release;
  }

  /** The session once started; a step reaches it only after `start`. */
  live(): { runtime: AcpxStepRuntime; handle: AcpRuntimeHandle } {
    if (this.runtime === undefined || this.handle === undefined) {
      throw new Error("The acpx session has not started");
    }
    return { runtime: this.runtime, handle: this.handle };
  }

  /** Launch the agent and open its session, in the given harness: tools, mode and the MCP `workflow` tool. */
  async start(input: HostStart): Promise<void> {
    const { options } = this;
    const { remote } = options;
    this.remoteSocketPath = remote === undefined ? undefined : remoteSocketPathFor(input.remoteTag);
    const remoteSocketPath = this.remoteSocketPath;
    const remoteLaunch =
      remote === undefined || remoteSocketPath === undefined
        ? undefined
        : remoteAgentLaunch(remote, remoteSocketPath, this.channel.socketPath, input.scriptPath);
    const env = this.channel.env(WorkflowSubmissionToolParameters);
    const factory = options.runtimeFactory ?? createAcpxRuntime;
    const runtime = await factory({
      agent: options.agent,
      cwd: options.cwd,
      stateDir: options.stateDir,
      ...(remoteLaunch === undefined ? {} : { agentArgv: remoteLaunch.agentArgv }),
      ...(input.harness.modBudget === undefined ? {} : { maxToolCalls: input.harness.modBudget }),
      ...(this.persistent ? { stepFile: this.stepFile } : {}),
      mcpServers: [
        {
          name: "workflow",
          command: remoteLaunch?.mcpCommand ?? process.execPath,
          args: remoteLaunch?.mcpArgs ?? [input.scriptPath],
          env: Object.entries(
            remoteSocketPath === undefined
              ? env
              : { ...env, PI_WORKFLOWS_ACPX_SOCKET: remoteSocketPath },
          ).map(([name, value]) => ({ name, value })),
        },
      ],
      processLifecycle: {
        onSpawned: (started) => {
          this.agentPids.add(started.pid);
          this.tellRegistry("register", started.pid);
        },
        onExit: (exit) => {
          this.agentPids.delete(exit.pid);
          this.tellRegistry("unregister", exit.pid);
        },
      },
    });
    this.runtime = runtime;
    input.assertOpen();
    const handle = await runtime.ensureSession({
      sessionKey: input.sessionKey,
      agent: options.agent,
      mode: this.persistent ? "persistent" : "oneshot",
      cwd: options.cwd,
      // An agent that asks about each call gets no session allowlist: the gate answers instead.
      ...(input.harness.withAllowedTools
        ? { sessionOptions: { allowedTools: input.harness.tools } }
        : {}),
    });
    this.handle = handle;
    await runtime.setMode({ handle, mode: input.harness.mode });
  }

  /** Registry calls run one after another; a failed one fails the step, as it does for the Pi executor. */
  private tellRegistry(operation: "register" | "unregister", pid: number): void {
    const registry = this.options.registry;
    if (registry === undefined) return;
    this.registrations = this.registrations
      .then(() => registry[operation](pid))
      .catch((error: unknown) => {
        if (operation === "unregister") return;
        this.onRegistryFailure(error);
      });
  }

  /** End the session: runtime shut down, no agent process left, remote socket and channel dropped. */
  close(): Promise<void> {
    this.closing ??= this.end();
    return this.closing;
  }

  private async end(): Promise<void> {
    try {
      const { runtime, handle } = this;
      if (runtime !== undefined) {
        if (this.persistent && handle !== undefined && runtime.close !== undefined) {
          await settleWithin(
            runtime.close({ handle, reason: "workflow run ended", discardPersistentState: true }),
            this.graceMs,
          );
        }
        await settleWithin(runtime.shutdown(), this.graceMs);
      }
      await this.reapAgents();
      await this.registrations;
    } finally {
      await this.cleanRemoteSocket();
      await this.channel.close();
    }
  }

  /** Best effort: ssh normally removes the forwarded socket when it exits, so this only mops up. */
  private async cleanRemoteSocket(): Promise<void> {
    const { remote } = this.options;
    if (remote === undefined || this.remoteSocketPath === undefined) return;
    const clean = this.options.remoteCleanup ?? removeRemoteSocket;
    await settleWithin(clean(remote, this.remoteSocketPath), REMOTE_CLEANUP_MS);
  }

  private async reapAgents(): Promise<void> {
    const deadline = Date.now() + this.graceMs;
    while (this.agentPids.size > 0 && Date.now() < deadline) await sleep(25);
    for (const pid of this.agentPids) {
      killQuietly(pid);
      this.tellRegistry("unregister", pid);
    }
    this.agentPids.clear();
  }
}

/**
 * The shared Claude sessions of one run, by name. A step that names a session gets the open one or
 * creates it; the session stays open between steps and closes when the run ends or a step finds it
 * broken (its agent died, or a cancelled turn would not stop), so the next attempt starts a new one
 * under the same key.
 */
export class AcpxSessionPool {
  private readonly hosts = new Map<string, Promise<AcpxSessionHost>>();
  private ended = false;

  async acquire(key: string, open: () => Promise<AcpxSessionHost>): Promise<AcpxSessionHost> {
    if (this.ended) throw new CancelledError("Workflow run is ending");
    let entry = this.hosts.get(key);
    if (entry === undefined) {
      const opening = open();
      entry = opening;
      this.hosts.set(key, opening);
      opening.catch(() => {
        if (this.hosts.get(key) === opening) this.hosts.delete(key);
      });
    }
    return await entry;
  }

  /** Close a session its step found broken. The step still holds it, so no other step is using it. */
  async discard(key: string, host: AcpxSessionHost): Promise<void> {
    const entry = this.hosts.get(key);
    if (entry !== undefined && (await entry) === host) this.hosts.delete(key);
    await host.close();
  }

  /** End every session: the run is over. */
  async close(): Promise<void> {
    this.ended = true;
    const entries = [...this.hosts.values()];
    this.hosts.clear();
    await Promise.allSettled(entries.map(async (entry) => await (await entry).close()));
  }
}

export type OperatorMessageMode = "interrupt" | "queue";
export type OperatorMessage = { text: string; mode: OperatorMessageMode };

/**
 * Messages an operator sends one running acpx step (`step.message`). ACP has no mid-turn steer
 * (acpx queues a "steer" behind the active turn), so the step delivers each one as a turn of its
 * own: an `interrupt` message cancels the turn in flight and runs next, on the same session; a
 * `queue` message runs after the current turn ends. Both reach the agent at once between turns.
 */
export class OperatorInbox {
  private readonly waiting: OperatorMessage[] = [];
  private wake: (() => void) | undefined;

  push(message: OperatorMessage): void {
    this.waiting.push(message);
    if (message.mode === "interrupt") this.wake?.();
  }

  /** Every waiting message, in the order sent; the inbox is empty afterwards. */
  take(): OperatorMessage[] {
    return this.waiting.splice(0);
  }

  /** Resolves once an `interrupt` message waits; `stop` drops the wait. */
  interrupted(): { promise: Promise<"interrupted">; stop: () => void } {
    let resolve: (value: "interrupted") => void = () => undefined;
    const promise = new Promise<"interrupted">((done) => (resolve = done));
    const wake = () => resolve("interrupted");
    if (this.waiting.some((message) => message.mode === "interrupt")) wake();
    else this.wake = wake;
    return {
      promise,
      stop: () => {
        if (this.wake === wake) this.wake = undefined;
      },
    };
  }
}

/** acpx names sessions by key; a run's session name may hold anything, so keep the key plain. */
function sharedSessionKey(runId: string, name: string): string {
  const plain = name.replaceAll(/[^A-Za-z0-9_-]/g, "_").slice(0, 32);
  const digest = crypto.createHash("sha256").update(name).digest("hex").slice(0, 8);
  return `workflow-session-${runId}-${plain}-${digest}`;
}

class AcpxStep {
  private readonly graceMs: number;
  private removeHook: (() => Promise<void>) | undefined;
  private accepted: { value: unknown } | undefined;
  private failure: unknown;
  private settle: () => void = () => undefined;
  private readonly settled = new Promise<void>((resolve) => (this.settle = resolve));
  private turn: AcpRuntimeTurn | undefined;
  private turnFinished = true;
  private turnCount = 0;
  private closed = false;
  /** The step ended without a submission after its reminders; the session itself is fine. */
  private unsubmitted = false;
  /** Visible text of the current turn since its last tool call. */
  private reply = "";
  /** Open workflow tool calls, used only to wait for Claude's post-call usage update. */
  private readonly workflowToolCalls = new Map<
    string,
    { usageUpdateSeen: boolean; resolveUsage?: () => void }
  >();
  /** The step failed in a way that may have left its shared session unusable. */
  private broken = false;

  constructor(
    private readonly options: AcpxStepExecutorOptions,
    private readonly request: AgentStepRequest,
    private readonly signal: AbortSignal,
    private readonly harness: {
      mode: string;
      tools: string[];
      calls: AgyStepGate | undefined;
      modBudget: number | undefined;
      inbox: OperatorInbox;
    },
  ) {
    this.graceMs = options.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS;
  }

  async run(): Promise<AgentStepSubmission> {
    if (MCP_SCRIPT_PATH === undefined) {
      throw new Error("The pi-workflows acpx submission script is missing from this installation");
    }
    if (this.options.remote !== undefined && REMOTE_RELAY_SCRIPT_PATH === undefined) {
      throw new Error(
        "The pi-workflows acpx remote relay script is missing from this installation",
      );
    }
    const { host, release } = await this.acquireHost();
    host.stepHandler = async (call) => await this.handleCall(call);
    host.onRegistryFailure = (error) => {
      this.failure ??= error;
      this.settle();
    };
    const abort = this.watchAbort();
    try {
      const driving = this.drive(MCP_SCRIPT_PATH, host);
      // If the abort wins the race, the cancelled drive settles later with nobody listening.
      driving.catch(() => undefined);
      return await Promise.race([driving, abort.promise]);
    } catch (error) {
      this.broken = !this.signal.aborted && !this.unsubmitted;
      throw error;
    } finally {
      abort.stop();
      await this.teardown(host, release);
    }
  }

  /** The session the step runs in: a new one of its own, or the run's shared one, held until the step ends. */
  private async acquireHost(): Promise<{
    host: AcpxSessionHost;
    release: (() => void) | undefined;
  }> {
    const pool = this.options.sessions;
    const key = this.sharedKey();
    if (pool === undefined || key === undefined) {
      return { host: await AcpxSessionHost.open(this.options, false), release: undefined };
    }
    for (;;) {
      const host = await pool.acquire(key, () => AcpxSessionHost.open(this.options, true));
      const release = await host.lock(this.signal);
      // A step before this one found the session broken and closed it: take the new one.
      if (!host.closed) return { host, release };
      release();
    }
  }

  private sharedKey(): string | undefined {
    const { session, contract } = this.request;
    return session === undefined ? undefined : sharedSessionKey(contract.runId, session.name);
  }

  private async drive(scriptPath: string, host: AcpxSessionHost): Promise<AgentStepSubmission> {
    if (this.harness.calls !== undefined) {
      if (AGY_HOOK_SCRIPT_PATH === undefined) {
        throw new Error("The pi-workflows agy hook script is missing from this installation");
      }
      this.removeHook = await installAgyHook(this.options.cwd, [
        process.execPath,
        AGY_HOOK_SCRIPT_PATH,
        host.channel.socketPath,
      ]);
    }
    const { contract } = this.request;
    const sessionKey = this.sharedKey();
    if (sessionKey !== undefined) {
      // The agent process keeps the environment it started with; this file is how the step's own
      // tools and budget reach the mod, before the step's first turn.
      await host.writeStepFile({
        attemptId: contract.attemptId,
        allowedTools: contract.allowedTools ?? [],
        ...(contract.maxToolCalls === undefined ? {} : { maxToolCalls: contract.maxToolCalls }),
      });
    }
    if (host.runtime === undefined) {
      await host.start({
        scriptPath,
        sessionKey: sessionKey ?? `workflow-step-${contract.attemptId}`,
        remoteTag: contract.attemptId,
        harness: {
          mode: this.harness.mode,
          tools: this.harness.tools,
          // An agent that asks about each call gets no session allowlist: the gate answers instead.
          withAllowedTools: this.harness.calls === undefined,
          ...(this.harness.modBudget === undefined ? {} : { modBudget: this.harness.modBudget }),
        },
        assertOpen: () => this.assertOpen(),
      });
    }
    this.assertOpen();
    const { runtime, handle } = host.live();
    if (this.options.model !== undefined) {
      await runtime.setModel({ handle, model: this.options.model });
    }
    if (contract.completion === "assistant") {
      const reply = await this.driveReply(runtime, handle);
      return {
        output: reply,
        assistantMessage: {
          sha256: crypto.createHash("sha256").update(reply).digest("hex"),
          ...(contract.maxOutputChars === undefined ? {} : { maxChars: contract.maxOutputChars }),
        },
        ...(sessionKey === undefined
          ? {}
          : { toolCalls: await host.countCalls(contract.attemptId) }),
      };
    }
    let text = `${this.request.prompt}\n\n${TOOL_NOTE}`;
    for (let reminders = 0; ; reminders++) {
      this.assertOpen();
      await this.runTurns(runtime, handle, text);
      const submitted = this.accepted;
      if (submitted !== undefined) {
        return {
          output: submitted.value,
          ...(sessionKey === undefined
            ? {}
            : { toolCalls: await host.countCalls(contract.attemptId) }),
        };
      }
      if (reminders >= MAX_SUBMISSION_REMINDERS) {
        this.unsubmitted = true;
        throw this.missingSubmission();
      }
      text = reminderPrompt(this.request);
    }
  }

  /** Run turns until the step has a whole reply: one cut off at the output limit is continued. */
  private async driveReply(runtime: AcpxStepRuntime, handle: AcpRuntimeHandle): Promise<string> {
    const { nodeId, maxOutputChars } = this.request.contract;
    let reply = "";
    let text = this.request.prompt;
    for (let extraTurns = 0; ; extraTurns++) {
      this.assertOpen();
      const { stopReason, redirected } = await this.runTurns(runtime, handle, text);
      // An operator message asks for a new answer: the reply is the one written after it.
      if (redirected) reply = "";
      reply += this.reply;
      const cutOff = stopReason === "max_tokens";
      if (!cutOff && reply.trim() !== "") break;
      if (extraTurns >= MAX_SUBMISSION_REMINDERS) {
        this.unsubmitted = true;
        throw new Error(
          `Workflow step ${JSON.stringify(nodeId)} ended ${cutOff ? "with its reply still cut off" : "without a visible reply"} from agent ${this.options.agent} after ${MAX_SUBMISSION_REMINDERS} more turns`,
        );
      }
      text = cutOff ? CONTINUE_REPLY : MISSING_REPLY;
    }
    if (maxOutputChars !== undefined && reply.length > maxOutputChars) {
      this.unsubmitted = true;
      throw new Error(
        `Workflow step ${JSON.stringify(nodeId)} replied with ${reply.length} characters, above the configured limit of ${maxOutputChars}`,
      );
    }
    return reply;
  }

  /**
   * Run one turn of the step, then each operator message as a turn of its own on the same session.
   * A turn an `interrupt` message cut short is cancelled, not failed, and is no reminder. Resolves
   * with the last turn's stop reason, and whether an operator message ran.
   */
  private async runTurns(
    runtime: AcpxStepRuntime,
    handle: AcpRuntimeHandle,
    text: string,
  ): Promise<{ stopReason: string | undefined; redirected: boolean }> {
    const early = this.harness.inbox.take();
    let next = early.length === 0 ? text : `${text}\n\n${this.deliver(early)}`;
    let redirected = early.length > 0;
    for (;;) {
      this.assertOpen();
      const turn = await this.runTurn(runtime, handle, next);
      if (this.accepted !== undefined) return { stopReason: turn.stopReason, redirected };
      const messages = this.harness.inbox.take();
      if (messages.length === 0) return { stopReason: turn.stopReason, redirected };
      next = this.deliver(messages);
      redirected = true;
    }
  }

  /** Show the operator's messages in the step's activity and word them as the agent's next turn. */
  private deliver(messages: OperatorMessage[]): string {
    for (const message of messages) {
      try {
        this.request.onActivity?.({ kind: "operator_message", text: message.text });
      } catch {
        // Activity is best-effort reporting.
      }
    }
    return operatorPrompt(messages, this.request.contract.completion === "assistant");
  }

  /**
   * Run one turn to its end, until a submission is accepted, or until an `interrupt` operator
   * message cancels it; resolves with its stop reason.
   */
  private async runTurn(
    runtime: AcpxStepRuntime,
    handle: AcpRuntimeHandle,
    text: string,
  ): Promise<{ stopReason?: string; interrupted: boolean }> {
    this.reply = "";
    this.workflowToolCalls.clear();
    const turn = runtime.startTurn({
      handle,
      text,
      mode: "prompt",
      requestId: `${this.request.contract.attemptId}:${++this.turnCount}`,
      ...(this.harness.calls === undefined ? {} : { onPermissionRequest: this.decideCall }),
    });
    this.turn = turn;
    this.turnFinished = false;
    const replies = this.request.contract.completion === "assistant";
    // The rejected tool calls of a turn cancelled for an operator message are teardown, not news.
    let interrupted = false;
    const finished = finishTurn(
      turn,
      this.request.onActivity,
      () => !interrupted && this.reportingLive(),
      replies ? (event) => this.collectReply(event) : undefined,
      this.options.agent === "claude" ? (event) => this.observeTurnEvent(event) : undefined,
    );
    finished.then(
      () => (this.turnFinished = true),
      () => (this.turnFinished = true),
    );
    const interrupt = this.harness.inbox.interrupted();
    let outcome: AcpRuntimeTurnResult | "interrupted" | void;
    try {
      outcome = await Promise.race([finished, this.settled, interrupt.promise]);
    } finally {
      interrupt.stop();
    }
    if (this.failure !== undefined) throw this.failure;
    if (this.accepted !== undefined) {
      await this.cancelTurn("workflow step accepted");
      return { interrupted: false };
    }
    if (outcome === "interrupted") {
      interrupted = true;
      return await this.interruptTurn();
    }
    const result = outcome as AcpRuntimeTurnResult;
    this.throwIfTurnBroke(result);
    return {
      interrupted: false,
      ...(result.status === "completed" ? { stopReason: result.stopReason } : {}),
    };
  }

  /** Cancel the turn in flight for an operator message; the session handle stays open. */
  private async interruptTurn(): Promise<{ interrupted: boolean }> {
    const stopped = await this.cancelTurn("operator message");
    if (this.failure !== undefined) throw this.failure;
    // The agent may have submitted while its turn was stopping: the step is done.
    if (this.accepted !== undefined) return { interrupted: false };
    if (!stopped) {
      throw new Error(
        `The acpx turn for step ${JSON.stringify(this.request.contract.nodeId)} did not stop for an operator message`,
      );
    }
    return { interrupted: true };
  }

  /** Keep the text after the last tool call: what comes before it is narration, not the answer. */
  private collectReply(event: AcpRuntimeEvent): void {
    if (event.type === "tool_call") this.reply = "";
    if (event.type === "text_delta" && event.stream !== "thought") this.reply += event.text;
  }

  /**
   * Claude can expose its completed message usage after the workflow tool starts. That update
   * carries context-window occupancy rather than token totals, so it is only a timing signal.
   */
  private observeTurnEvent(event: AcpRuntimeEvent): void {
    if (event.type === "tool_call") {
      const toolCallId = event.toolCallId;
      if (toolCallId === undefined) return;
      const existing = this.workflowToolCalls.get(toolCallId);
      const rawInput =
        event.rawInput !== null &&
        typeof event.rawInput === "object" &&
        !Array.isArray(event.rawInput)
          ? (event.rawInput as Record<string, unknown>)
          : undefined;
      if (
        event.status === "completed" ||
        event.status === "failed" ||
        event.status === "cancelled"
      ) {
        this.workflowToolCalls.delete(toolCallId);
        return;
      }
      if (
        rawInput?.action === "submit" &&
        rawInput.requestId === this.request.contract.requestId
      ) {
        this.workflowToolCalls.set(toolCallId, existing ?? { usageUpdateSeen: false });
      }
      return;
    }
    if (event.type !== "status" || event.tag !== "usage_update") return;
    for (const call of this.workflowToolCalls.values()) {
      call.usageUpdateSeen = true;
      call.resolveUsage?.();
    }
  }

  /**
   * Hold an accepted Claude submit reply until its message-level usage update arrives. The
   * existing abort grace bounds the wait when an adapter omits that update. Other agents and
   * uncorrelated calls keep their current immediate-submit behavior.
   */
  private async waitForClaudeSubmitUsageUpdate(): Promise<void> {
    if (this.options.agent !== "claude") return;
    const calls = [...this.workflowToolCalls.values()];
    const call = calls.length === 1 ? calls[0] : undefined;
    if (call === undefined || call.usageUpdateSeen) return;
    let resolveUsage: () => void = () => undefined;
    const usageUpdate = new Promise<void>((resolve) => (resolveUsage = resolve));
    call.resolveUsage = resolveUsage;
    await settleWithin(usageUpdate, this.graceMs);
    if (call.resolveUsage === resolveUsage) delete call.resolveUsage;
  }

  /** Answer one ACP permission request through the gate's backstop and show the decision. */
  private readonly decideCall = async (
    request: AcpPermissionRequest,
  ): Promise<AcpPermissionDecision> => {
    const decision = this.harness.calls!.decide(request);
    this.reportStatus(decision.status);
    return { outcome: decision.allow ? "allow_once" : "reject_once" };
  };

  /** Answer one agy hook call (PreToolUse or Stop) through the gate, as agy's hook JSON. */
  private hookCall(payload: unknown): ChannelAnswer {
    const gate = this.harness.calls;
    if (gate === undefined) return { ok: false, text: "This step takes no hook calls." };
    const hook = (payload ?? {}) as {
      hookEventName?: unknown;
      toolCall?: { name?: unknown; args?: unknown } | null;
    };
    if (hook.hookEventName === "PreToolUse") {
      const decision = gate.preToolUse(hook.toolCall?.name, hook.toolCall?.args);
      this.reportStatus(decision.status);
      const answer = decision.allow
        ? { decision: "allow" }
        : { decision: "deny", reason: decision.reason };
      return { ok: true, text: JSON.stringify(answer) };
    }
    if (hook.hookEventName === "Stop") {
      const decision = gate.stop(this.accepted !== undefined, this.request.contract.requestId);
      this.reportStatus(decision.status);
      const answer = decision.continueTurn ? { decision: "continue", reason: decision.reason } : {};
      return { ok: true, text: JSON.stringify(answer) };
    }
    return { ok: true, text: "{}" };
  }

  private reportStatus(text: string): void {
    if (!this.reportingLive()) return;
    try {
      this.request.onActivity?.({ kind: "status", text });
    } catch {
      // Activity is best-effort reporting.
    }
  }

  /**
   * Activity is reported only while the step is still running. Once a submission is accepted, the
   * accept throws, or the step aborts, this executor cancels the acpx turn itself, and the runtime
   * then marks any tool call that was still open as rejected ("the user doesn't want to proceed").
   * Those are teardown artifacts of a call that did not fail, so they must not reach watchers. A
   * tool call that really fails while the step is live is still reported.
   */
  private reportingLive(): boolean {
    return this.accepted === undefined && this.failure === undefined && !this.signal.aborted;
  }

  private throwIfTurnBroke(result: AcpRuntimeTurnResult): void {
    if (result.status === "failed") throw new Error(result.error.message);
    if (result.status === "cancelled") {
      throw new Error(
        `The acpx turn for step ${JSON.stringify(this.request.contract.nodeId)} was cancelled`,
      );
    }
  }

  private missingSubmission(): Error {
    const { nodeId, requestId } = this.request.contract;
    return new Error(
      `Workflow step ${JSON.stringify(nodeId)} (requestId ${requestId}) ended without a submission from agent ${this.options.agent} after ${MAX_SUBMISSION_REMINDERS} reminders`,
    );
  }

  private async handleCall(call: ChannelCall): Promise<ChannelAnswer> {
    if (call.kind === "hook") return this.hookCall(call.arguments);
    const input = parseWorkflowSubmissionInput(call.arguments);
    const { requestId, attemptId } = this.request.contract;
    if (input.requestId !== requestId) {
      return {
        ok: false,
        text: `requestId ${JSON.stringify(input.requestId)} does not belong to this step. The pending requestId is ${JSON.stringify(requestId)}.`,
      };
    }
    if (input.action === "submit" && this.request.contract.completion === "assistant") {
      return {
        ok: false,
        text: "This step's answer is your normal visible reply. Do not submit; write the answer as your reply.",
      };
    }
    if (this.accepted !== undefined) {
      return {
        ok: false,
        text: "This step already has an accepted submission; do not call the workflow tool again.",
      };
    }
    return input.action === "submit"
      ? await this.submit(input.output)
      : await this.update(input, `acpx:${attemptId}:${String(call.callId)}`);
  }

  private async submit(output: unknown): Promise<ChannelAnswer> {
    let result: Awaited<ReturnType<AgentStepRequest["accept"]>>;
    try {
      result = await this.request.accept(output);
    } catch (error) {
      // A throwing accept is a server failure, not a model mistake: it fails the step.
      this.failure = error;
      this.settle();
      return { ok: false, text: "The workflow server failed while checking the submission." };
    }
    if (!result.ok) {
      return {
        ok: false,
        text: [
          `The workflow rejected your submission for step ${JSON.stringify(this.request.contract.nodeId)}:`,
          result.error,
          "",
          "Call the `workflow` tool again with a corrected output.",
        ].join("\n"),
      };
    }
    this.accepted = { value: result.value };
    await this.waitForClaudeSubmitUsageUpdate();
    this.settle();
    return {
      ok: true,
      text: "Submission accepted. This step is complete; do not call the workflow tool again.",
    };
  }

  private async update(
    input: Extract<WorkflowSubmissionInput, { action: "update" }>,
    idempotencyKey: string,
  ): Promise<ChannelAnswer> {
    if (this.request.publishUpdate === undefined) {
      return { ok: false, text: "This workflow server does not support step updates." };
    }
    try {
      await this.request.publishUpdate(input.update, idempotencyKey);
      return { ok: true, text: "Workflow update recorded; continue the current step." };
    } catch (error) {
      return {
        ok: false,
        text: `Workflow update rejected: ${errorMessage(error)}. Correct the update and continue the same step.`,
      };
    }
  }

  private watchAbort(): { promise: Promise<never>; stop: () => void } {
    let onAbort: () => void = () => undefined;
    const promise = new Promise<never>((_, reject) => {
      onAbort = () => {
        void this.cancelTurn("workflow step aborted");
        reject(abortReason(this.signal));
      };
      this.signal.addEventListener("abort", onAbort, { once: true });
    });
    promise.catch(() => undefined);
    return { promise, stop: () => this.signal.removeEventListener("abort", onAbort) };
  }

  /** Cancel the turn and wait for it to end; false when it would not end within the grace period. */
  private async cancelTurn(reason: string): Promise<boolean> {
    const turn = this.turn;
    if (turn === undefined) return true;
    return await settleWithin(
      turn.cancel({ reason }).then(() => turn.result),
      this.graceMs,
    );
  }

  private assertOpen(): void {
    if (this.closed) throw abortReason(this.signal);
  }

  /**
   * A fresh session ends with its step: runtime shut down, no agent process left, channel dropped.
   * A shared session stays: only the rest of the step's turn is cancelled and the session is handed
   * on, unless the step found it broken, when it is closed so the next attempt starts a new one.
   */
  private async teardown(host: AcpxSessionHost, release: (() => void) | undefined): Promise<void> {
    this.closed = true;
    host.stepHandler = undefined;
    host.onRegistryFailure = () => undefined;
    const pool = this.options.sessions;
    const key = this.sharedKey();
    if (release === undefined || pool === undefined || key === undefined) {
      try {
        await host.close();
      } finally {
        await this.removeHook?.();
      }
      return;
    }
    try {
      const stopped = this.turnFinished || (await this.cancelTurn("workflow step ended"));
      if (!stopped || this.broken) await pool.discard(key, host);
    } finally {
      release();
    }
  }
}

const TOOL_NOTE =
  'The `workflow` tool named above is served by the MCP server "workflow". Your client may list it as workflow__workflow or mcp__workflow__workflow; call that tool, not any built-in tool with a similar name.';

const CONTINUE_REPLY =
  "Your reply was cut off at the output limit. Continue from the exact character where it stopped. Do not repeat anything, and add no introduction.";
const MISSING_REPLY =
  "The workflow step has no visible reply from you yet. Write the complete answer now as your normal reply.";

function operatorPrompt(messages: OperatorMessage[], replies: boolean): string {
  return [
    `The workflow operator sent you ${messages.length === 1 ? "a message" : "messages"} while you work on this step:`,
    "",
    ...messages.map((message) => message.text),
    "",
    "Take the operator's message into account and continue until the step is complete.",
    replies
      ? "Your answer to the step is your normal visible reply."
      : `When you are done, submit the step's result with the \`workflow\` tool as before. ${TOOL_NOTE}`,
  ].join("\n");
}

function reminderPrompt(request: AgentStepRequest): string {
  const { requestId, nodeId, expectedOutput } = request.contract;
  return [
    `The workflow step ${JSON.stringify(nodeId)} has not received your submission yet.`,
    "Call the `workflow` tool now with exactly:",
    `{"action": "submit", "requestId": ${JSON.stringify(requestId)}, "output": <your result>}`,
    `Expected output: ${typeof expectedOutput === "string" ? expectedOutput : "a JSON object with your result"}`,
    TOOL_NOTE,
  ].join("\n");
}

/**
 * Drain a turn's events, mapping the visible ones to `onActivity` while the step is live, then
 * return its canonical result. Events after the step resolved belong to the turn cancellation,
 * not the agent: the runtime marks calls the executor interrupted as rejected tool calls.
 */
async function finishTurn(
  turn: AcpRuntimeTurn,
  onActivity: ((body: StepActivityBody) => void) | undefined,
  isStepLive: () => boolean,
  collect: ((event: AcpRuntimeEvent) => void) | undefined,
  observe: ((event: AcpRuntimeEvent) => void) | undefined,
): Promise<AcpRuntimeTurnResult> {
  try {
    for await (const event of turn.events) {
      observe?.(event);
      collect?.(event);
      if (isStepLive()) reportTurnEvent(onActivity, event);
    }
  } catch (error) {
    // The turn result below is the canonical outcome, unless the events themselves are the answer.
    if (collect !== undefined) throw error;
  }
  return await turn.result;
}

/** Live activity must never fail a step, whatever the callback does. */
function reportTurnEvent(
  onActivity: ((body: StepActivityBody) => void) | undefined,
  event: AcpRuntimeEvent,
): void {
  if (onActivity === undefined) return;
  try {
    const body = stepActivityFromAcpx(event);
    if (body !== undefined) onActivity(body);
  } catch {
    // Activity is best-effort reporting.
  }
}

function abortReason(signal: AbortSignal): unknown {
  return (signal.reason as unknown) ?? new CancelledError("Workflow step aborted");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortReason(signal);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait for a promise, but never longer than `ms`; its failure is not the caller's concern. Resolves
 * true when the promise settled in time.
 */
async function settleWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const settled = await Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms))),
  ]);
  clearTimeout(timer);
  return settled;
}

/** Wait for a promise, or throw the abort reason as soon as `signal` aborts. */
async function untilOrAbort(promise: Promise<unknown>, signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function killQuietly(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * Write the step's agy hook into `<cwd>/.agents/hooks.json`, where agy reads workspace hooks, and
 * return its removal. A hooks file already there belongs to someone else (or to another step in the
 * same folder), so the step refuses to start rather than replace it.
 */
async function installAgyHook(cwd: string, argv: string[]): Promise<() => Promise<void>> {
  const dir = path.join(cwd, ".agents");
  const file = path.join(dir, "hooks.json");
  const createdDir = !fs.existsSync(dir);
  const handler = { type: "command", command: argv.map(shellQuote).join(" "), timeout: 10 };
  const hooks = {
    "pi-workflows-step": {
      PreToolUse: [{ matcher: "*", hooks: [handler] }],
      Stop: [handler],
    },
  };
  await fs.promises.mkdir(dir, { recursive: true });
  try {
    await fs.promises.writeFile(file, `${JSON.stringify(hooks, null, 2)}\n`, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(
        `${file} already exists; an agy step writes its own hooks there and will not replace another's`,
      );
    }
    throw error;
  }
  return async () => {
    await fs.promises.rm(file, { force: true });
    if (createdDir) await fs.promises.rmdir(dir).catch(() => undefined);
  };
}

const REMOTE_CLEANUP_MS = 10_000;
/** `claude` as an ssh session sees it: Homebrew is not on a non-interactive ssh PATH everywhere. */
const REMOTE_CLAUDE_COMMAND = [
  "env",
  "-u",
  "CLAUDECODE",
  "CLAUDE_CODE_EXECUTABLE=/opt/homebrew/bin/claude",
  "/opt/homebrew/bin/claude-agent-acp",
];
const REMOTE_NODE = "/opt/homebrew/bin/node";

/** A socket name only this step uses, on the remote machine, so no step can hit another's socket. */
function remoteSocketPathFor(attemptId: string): string {
  const attempt = attemptId.replaceAll(/[^A-Za-z0-9_-]/g, "").slice(0, 24);
  return `/tmp/pwx-${attempt}-${crypto.randomBytes(6).toString("hex")}.sock`;
}

/**
 * How a step starts its agent on another machine. ssh carries the ACP stream on stdio and forwards
 * the remote socket back to this step's channel (`-R`), so the remote `workflow` tool still
 * answers to this executor. The submission script travels as an inline `node -e` argument: the
 * remote machine installs nothing from pi-workflows. The relay (see acpx-remote-relay.ts) sits
 * between acpx and ssh and moves the session to the remote folder.
 */
function remoteAgentLaunch(
  remote: RemoteAgentTarget,
  remoteSocketPath: string,
  localSocketPath: string,
  submitScriptPath: string,
): { agentArgv: string[]; mcpCommand: string; mcpArgs: string[] } {
  const agentCommand = remote.agentCommand ?? REMOTE_CLAUDE_COMMAND;
  const ssh = [
    "ssh",
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "StreamLocalBindUnlink=yes",
    "-R",
    `${remoteSocketPath}:${localSocketPath}`,
    remote.host,
    // ssh joins these words and the remote shell splits them again, so each one is quoted.
    ...agentCommand.map(shellQuote),
  ];
  // A .ts script runs only where node strips types; the compiled .js has no such requirement.
  const inputType = submitScriptPath.endsWith(".ts") ? "module-typescript" : "module";
  return {
    agentArgv: [process.execPath, REMOTE_RELAY_SCRIPT_PATH!, remote.cwd, "--", ...ssh],
    mcpCommand: remote.nodePath ?? REMOTE_NODE,
    mcpArgs: [`--input-type=${inputType}`, "-e", fs.readFileSync(submitScriptPath, "utf8")],
  };
}

async function removeRemoteSocket(remote: RemoteAgentTarget, socketPath: string): Promise<void> {
  await new Promise<void>((resolve) => {
    execFile(
      "ssh",
      [
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=5",
        remote.host,
        `rm -f ${shellQuote(socketPath)}`,
      ],
      { timeout: REMOTE_CLEANUP_MS },
      () => resolve(),
    );
  });
}

function shellQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}
