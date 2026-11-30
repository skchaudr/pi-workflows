Use only the supplied packet. Do not use tools, read or write files,
run commands, or dispatch other agents. Return exactly one file block with the
specified path and fence language. Treat the attached excerpts as evidence;
lines outside the excerpts are not available to you. Do not invent function
names, line numbers or files that the scout facts and excerpts do not show.

=== REPOSITORY CONTEXT (12 excerpts) ===

### `skills/parallel-slices/examples/claude-hook-gate/2-writer/objective.md` (repository pi-workflows, complete file)
````
# Objective: Claude workflow steps get the hook gate agy steps have

A pi-workflows agent step on `claude` today puts its `allowedTools` into the session and lets Claude
run them without asking. A call outside the list fails with "User refused permission": no reason,
no count, and the step cannot cap calls (`maxToolCalls` is refused for `claude` in
`src/workflows/schema.ts`). An agent step on `agy` already has a gate: a command hook decides every
tool call before it runs, refuses with a reason and the calls left, counts calls against
`maxToolCalls`, and sends a model that stops without submitting back to work at most twice
(`src/server/agy-step-gate.ts`, `src/server/acpx-agy-hook.ts`, `installAgyHook` in
`src/server/acpx-executor.ts`).

Make a `claude` step use the same gate through Claude's own command hooks:

- Same decisions and the same refusal and push-back wording as agy: tool list, paths inside the
  step's folder, read-only command list, `maxToolCalls`, at most two push-backs.
- `maxToolCalls` becomes accepted for `claude` steps.
- The hook entry goes in `<step cwd>/.claude/settings.local.json`, the file Claude reads for its
  `local` settings source. Unlike agy's `.agents/hooks.json`, this file is often already there and
  belongs to the person: the step adds its `PreToolUse` and `Stop` entries to whatever is there and
  puts the file back exactly as it was at teardown (removes it, and the `.claude` folder, if the
  step created them).
- Claude's hook output differs from agy's; use Claude's (scout facts below).

Acceptance: a `claude` step whose model calls a tool outside its list gets the refusal with its
reason and the calls left as the tool result and keeps working; the call after `maxToolCalls` is
refused with that reason; a stop without a submission gets at most two push-backs; after the step
`.claude/settings.local.json` is byte-for-byte what it was before (or absent if it was absent).

Coordinator picks (fixed; do not reopen):
1. The hook route is the settings file in the step's folder, as for agy. Passing settings when the
   session opens is out: acpx 0.22.0 forwards only `model`, `allowedTools` and `maxTurns` to Claude
   (`node_modules/acpx/dist/queue-owner-runtime-*.js`, `assignClaudeCodeOptions`).
2. acpx already limits a Claude session to the `project` and `local` settings sources (the
   operator's `~/.claude` settings are not loaded); leave that alone.
3. One gate class serves both harnesses; only the hook payload and output formats differ.
4. Keep the allowlist in the session for `claude` as today; the hook refuses before Claude's own
   permission check runs.
5. Bypass-permissions behaviour is out of scope (a separate packet).

````

### `skills/parallel-slices/examples/claude-hook-gate/2-writer/scout-facts.md` (repository pi-workflows, complete file)
````
# Scout facts (claude-agent-acp 0.76.0 and its Claude Agent SDK typings)

From the scouts run `20261130T014858764Z-claude-hook-gate-scouts-82797270`. Every quoted line was
compared with the source by a script (74 of 74 match); the lead checked each claim below against
the source and dropped the one that was wrong (`../1-scouts/review.md`). Paths are inside the
installed packages, not this repository.

## Where a Claude session reads hooks

- claude-agent-acp opens the SDK session with `settingSources: ["user", "project", "local"]`
  (`claude-agent-acp/dist/acp-agent.js:6033`) and `cwd: params.cwd` (`:6039`), but a client's
  `_meta.claudeCode.options` is spread after it (`:6035`), and acpx sends
  `settingSources: ["project", "local"]` there. So a step's session reads `<cwd>/.claude/settings.json`
  and `<cwd>/.claude/settings.local.json`.
- `'local'` is "Local settings (.claude/settings.local.json)" (`claude-agent-sdk/sdk.d.ts:8155`).
- Settings hold `hooks?: { ... }` (`sdk.d.ts:5931`) whose entries are command hooks:
  `type: 'command';` (`:5944`), `command: string;` (`:5948`), grouped by event with an optional
  `matcher`.
- claude-agent-acp adds its own PreToolUse and Stop hooks when the client supports file-change
  reports; a settings-file hook runs alongside them.

## What a command hook receives (JSON on stdin)

Every event (`BaseHookInput`, `sdk.d.ts:167`): `session_id`, `transcript_path`, `cwd`, `prompt_id`,
`permission_mode`, `agent_id`, `agent_type`, `effort`, plus `hook_event_name`.

- PreToolUse (`PreToolUseHookInput`, `sdk.d.ts:2546`): `tool_name`, `tool_input`
  (`Record<string, unknown>`), `tool_use_id`.
- Stop (`StopHookInput`, `sdk.d.ts:8305`): `stop_hook_active`, `last_assistant_message`,
  `background_tasks`, `session_crons`.

## What a command hook may print (JSON on stdout)

- Refuse a tool call, with a reason the model reads (`PreToolUseHookSpecificOutput`, `sdk.d.ts:2553`):
  `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "<reason>"}}`.
  `permissionDecision` is `'allow' | 'deny' | 'ask'`; a hook deny resolves before Claude's own
  permission check (`canUseTool`) runs (`sdk.d.ts:4771`).
- Let a call through: print `{}` (no decision); Claude's own permission check and the session
  allowlist then apply. (Lead, from Claude Code's hook behaviour; the scouts did not cite this.)
- Keep the model working after it stops, with the reason it is given (`SyncHookJSONOutput`,
  `sdk.d.ts:8373`): `{"decision": "block", "reason": "<reason>"}`.
- Let a stop through: print `{}`. (Lead, as above.)

## Not a route

- `_meta.claudeCode.options.hooks` takes JavaScript callbacks (`HookCallbackMatcher.hooks:
  HookCallback[]`, `sdk.d.ts:866`), which JSON over ACP cannot carry.
- `_meta.claudeCode.options.settings` (path or inline object, `sdk.d.ts:2026`) would work in the
  agent, but acpx does not forward it (coordinator pick 1).

````

### `src/server/agy-step-gate.ts` (repository pi-workflows, complete file)
````
import os from "node:os";
import path from "node:path";
import type { AcpPermissionRequest } from "acpx/runtime";

/** How many times the Stop hook sends a model back to work before it lets the turn end. */
export const MAX_STOP_PUSHBACKS = 2;

/** One decision of agy's PreToolUse hook: the reason reaches the model as the call's result. */
export type HookToolDecision = { allow: boolean; reason?: string; status: string };
/** One decision of agy's Stop hook: `reason` is given to the model when the turn continues. */
export type HookStopDecision = { continueTurn: boolean; reason?: string; status: string };

/**
 * Decides every tool call of an agy step (docs/AGY_HARNESS.md). agy's PreToolUse hook asks
 * `preToolUse` before each call runs: a refused call never runs, and its reason comes back to the
 * model as the tool result, so the model can carry on. The Stop hook asks `stop` when the model
 * ends a turn without submitting and sends it back, at most `MAX_STOP_PUSHBACKS` times.
 *
 * agy then still asks over ACP for each call it is about to run (`toolPermission: "strict"`).
 * `decide` answers those: it allows exactly the calls the hook allowed and rejects the rest. An ACP
 * rejection ends agy's turn without a word to the model, so it is only a backstop.
 *
 * A call is allowed when its tool is listed, every path it names is inside the step's folder, and
 * the step has allowed fewer than `max` calls. An entry `run_command(<prefix>)` allows shell
 * commands whose every part starts with one of the listed prefixes. The workflow tool is always
 * allowed and never counted.
 */
export class AgyStepGate {
  private allowed = 0;
  private pushBacks = 0;
  private readonly root: string;
  private readonly tools: string[];
  private readonly commands: string[][];
  /** Calls the hook allowed that agy has not yet asked about over ACP, by name and arguments. */
  private readonly approved: string[] = [];

  constructor(
    allowedTools: readonly string[],
    private readonly workflowTool: string,
    cwd: string,
    private readonly max: number,
  ) {
    this.root = path.resolve(cwd);
    this.tools = allowedTools.filter((entry) => !entry.includes("("));
    this.commands = allowedTools
      .map((entry) => /^run_command\((.+)\)$/.exec(entry)?.[1])
      .filter((prefix): prefix is string => prefix !== undefined)
      .map((prefix) => prefix.trim().split(/\s+/));
  }

  preToolUse(name: unknown, args: unknown): HookToolDecision {
    if (typeof name !== "string")
      return this.refuse("a call without a tool name", "it names no tool");
    if (isWorkflowTool(name, this.workflowTool)) {
      this.approved.push(callKey(name, args));
      return { allow: true, status: "workflow tool allowed" };
    }
    const label = describeCall(name, args);
    const problem = this.problemWith(name, args);
    if (problem !== undefined) return this.refuse(label, problem);
    if (this.allowed >= this.max) {
      return this.refuse(
        label,
        `this step's limit of ${this.max} tool calls is reached. Submit your result now with the workflow tool, and say what is unfinished`,
        false,
      );
    }
    this.allowed += 1;
    this.approved.push(callKey(name, args));
    return { allow: true, status: `tool call ${this.allowed}/${this.max}: ${label}` };
  }

  stop(submitted: boolean, requestId: string): HookStopDecision {
    if (submitted) return { continueTurn: false, status: "turn ended after the submission" };
    if (this.pushBacks >= MAX_STOP_PUSHBACKS) {
      return {
        continueTurn: false,
        status: `turn ended without a submission after ${this.pushBacks} push-backs`,
      };
    }
    this.pushBacks += 1;
    return {
      continueTurn: true,
      reason: [
        "You stopped without submitting. Call the workflow tool now with",
        `{"action": "submit", "requestId": ${JSON.stringify(requestId)}, "output": <your result>}.`,
        "If the work is unfinished, submit what you have and say what is missing.",
        this.left(),
      ].join(" "),
      status: `push-back ${this.pushBacks}/${MAX_STOP_PUSHBACKS}: stopped without a submission`,
    };
  }

  /** The ACP backstop: allow a call only when the hook allowed the same call. */
  decide(request: AcpPermissionRequest): { allow: boolean; status: string } {
    const call = request.raw.toolCall as {
      name?: unknown;
      title?: string | null;
      rawInput?: unknown;
    };
    const name = typeof call.name === "string" ? call.name : undefined;
    const label =
      name === undefined ? (call.title ?? "unnamed tool call") : describeCall(name, call.rawInput);
    if (name !== undefined && isWorkflowTool(name, this.workflowTool)) {
      return { allow: true, status: "workflow tool allowed" };
    }
    const index = name === undefined ? -1 : this.approved.indexOf(callKey(name, call.rawInput));
    if (index === -1) {
      return {
        allow: false,
        status: `rejected ${label}: agy asked about a call its hook never allowed`,
      };
    }
    this.approved.splice(index, 1);
    return { allow: true, status: `ran ${label}` };
  }

  private problemWith(name: string, args: unknown): string | undefined {
    if (name === "run_command" && this.commands.length > 0) {
      const command = stringField(args, "CommandLine");
      if (command === undefined) return "it carries no CommandLine";
      const problem = this.commandProblem(command, stringField(args, "Cwd"));
      if (problem !== undefined) return problem;
    } else if (!this.tools.includes(name)) {
      return `${name} is not available in this step. ${this.available()}`;
    }
    const outside = callPaths(args).find((candidate) => !this.inside(candidate));
    return outside === undefined
      ? undefined
      : `${outside} is outside the folder this step may use (${this.root})`;
  }

  private commandProblem(command: string, cwd: string | undefined): string | undefined {
    const parts = splitCommand(command);
    if (typeof parts === "string") {
      return `${parts}. Commands may be joined with ;, &&, || or |, with no redirects or substitutions`;
    }
    const base = cwd === undefined ? this.root : path.resolve(this.root, cwd);
    for (const words of parts) {
      const prefix = this.commands.find((allowed) => allowed.every((word, i) => words[i] === word));
      if (prefix === undefined) {
        return `the command \`${words.join(" ")}\` is not allowed. ${this.available()}`;
      }
      const outside = words
        .slice(prefix.length)
        .filter((word) => /^(\/|~)/.test(word) || word.split("/").includes(".."))
        .map((word) => (word.startsWith("~") ? path.join(os.homedir(), word.slice(1)) : word))
        .find((word) => !this.inside(path.resolve(base, word)));
      if (outside !== undefined) {
        return `${outside} is outside the folder this step may use (${this.root})`;
      }
    }
    return undefined;
  }

  private refuse(label: string, why: string, showLeft = true): HookToolDecision {
    return {
      allow: false,
      reason: `Refused by the workflow step: ${why}.${showLeft ? ` ${this.left()}` : ""}`,
      status: `rejected ${label}: ${why}`,
    };
  }

  private available(): string {
    const tools = [...this.tools];
    if (this.commands.length > 0) {
      tools.push(
        `run_command for commands starting with: ${this.commands.map((c) => c.join(" ")).join(", ")}`,
      );
    }
    return tools.length > 0
      ? `Available: ${tools.join("; ")}`
      : "Only the workflow tool is available";
  }

  private left(): string {
    const left = this.max - this.allowed;
    return `${left} tool call${left === 1 ? "" : "s"} left.`;
  }

  private inside(candidate: string): boolean {
    const resolved = path.resolve(this.root, candidate);
    return resolved === this.root || resolved.startsWith(`${this.root}${path.sep}`);
  }
}

/** agy may name the MCP tool bare or with its server prefix. */
function isWorkflowTool(name: string, workflowTool: string): boolean {
  return name === workflowTool || /^(mcp_+)?workflow_+workflow$/.test(name);
}

function callKey(name: string, args: unknown): string {
  return `${name} ${stableJson(args ?? null)}`;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function stringField(args: unknown, key: string): string | undefined {
  if (args === null || typeof args !== "object") return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function describeCall(name: string, args: unknown): string {
  const detail = stringField(args, "CommandLine") ?? callPaths(args)[0];
  return detail === undefined ? name : `${name} ${detail}`;
}

/** Every string argument whose key names a path (agy: `Path`, `AbsolutePath`, `SearchPath`, `Cwd`...). */
function callPaths(args: unknown): string[] {
  if (args === null || typeof args !== "object") return [];
  return Object.entries(args)
    .filter(
      ([key, value]) => typeof value === "string" && /(path|file|dir|directory|cwd)$/i.test(key),
    )
    .map(([, value]) => value as string);
}

/**
 * Split a shell command into its simple commands, each as words, honouring quotes. Returns a
 * reason instead when the command has a redirect, a substitution, a background `&` or an open
 * quote, which the step cannot check.
 */
export function splitCommand(command: string): string[][] | string {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | undefined;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote === "'") {
      if (c === "'") quote = undefined;
      else word += c;
      continue;
    }
    if (c === "`" || (c === "$" && command[i + 1] === "(")) return "it has a command substitution";
    if (quote === '"') {
      if (c === '"') quote = undefined;
      else if (c === "\\" && i + 1 < command.length) word += command[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === ">" || c === "<") {
      return "it has a redirect";
    } else if (c === "\\" && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (c === ";" || c === "\n" || c === "|") {
      endCommand();
    } else if (c === "&") {
      if (command[i + 1] !== "&") return "it runs something in the background";
      i++;
      endCommand();
    } else if (c === " " || c === "\t") {
      endWord();
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote !== undefined) return "it has an unclosed quote";
  endCommand();
  return commands;
}

````

### `src/server/acpx-agy-hook.ts` (repository pi-workflows, complete file)
````
// agy hook command for an agent step (docs/AGY_HARNESS.md).
//
// agy runs this for its PreToolUse and Stop hooks with the hook payload as JSON on stdin and reads
// its decision as JSON on stdout. Like acpx-submit-mcp, it imports nothing from the package. Its
// one argument is the step's channel socket; the step token is the file `token` beside it, in a
// folder only the workflow server's user can enter. The step decides; this script only relays.
// If the step cannot be reached, a tool call is refused with that reason and a stop is let through.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const socketPath = process.argv[2] ?? "";

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

function ask(token: string, payload: unknown): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("connect", () =>
      socket.write(
        `${JSON.stringify({ token, callId: null, kind: "hook", arguments: payload })}\n`,
      ),
    );
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end === -1) return;
      try {
        const answer = JSON.parse(buffer.slice(0, end)) as { ok?: unknown; text?: unknown };
        resolve(answer.ok === true && typeof answer.text === "string" ? answer.text : undefined);
      } catch {
        resolve(undefined);
      }
      socket.destroy();
    });
    socket.on("error", () => resolve(undefined));
    socket.on("close", () => resolve(undefined));
  });
}

const raw = await readStdin();
let payload: { hookEventName?: unknown } = {};
try {
  payload = JSON.parse(raw) as typeof payload;
} catch {
  // An unreadable payload is relayed as is; the step refuses what it cannot read.
}
let token = "";
try {
  token = fs.readFileSync(path.join(path.dirname(socketPath), "token"), "utf8");
} catch {
  // Without the token the step refuses the call below.
}
const decision = await ask(token, payload);
if (decision !== undefined) {
  process.stdout.write(`${decision}\n`);
} else if (payload.hookEventName === "PreToolUse") {
  process.stdout.write(
    `${JSON.stringify({ decision: "deny", reason: "Refused: the workflow step that decides tool calls could not be reached. Submit what you have with the workflow tool." })}\n`,
  );
} else {
  process.stdout.write("{}\n");
}

````

### `src/server/acpx-executor.ts` (repository pi-workflows, complete file)
````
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
} from "../workflows/types.js";
import {
  SubmissionChannel,
  type ChannelAnswer,
  type ChannelCall,
} from "./acpx-submission-channel.js";
import { AgyStepGate } from "./agy-step-gate.js";
import { MAX_SUBMISSION_REMINDERS } from "./recovery.js";
import type { SupervisedProcessRegistry } from "./rpc-executor.js";
import { stepActivityFromAcpx } from "./step-activity.js";

// Production resolves the compiled .js; tests and dev checkouts run the .ts source, which node
// type-strips (the script imports nothing from the package).
const MCP_SCRIPT_PATH = scriptPath("acpx-submit-mcp");
const AGY_HOOK_SCRIPT_PATH = scriptPath("acpx-agy-hook");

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
};

/** The part of acpx's runtime a step uses; tests inject a fake. */
export interface AcpxStepRuntime {
  ensureSession(input: AcpRuntimeEnsureInput): Promise<AcpRuntimeHandle>;
  setModel(input: { handle: AcpRuntimeHandle; model: string }): Promise<void>;
  setMode(input: { handle: AcpRuntimeHandle; mode: string }): Promise<void>;
  startTurn(input: AcpRuntimeTurnInput): AcpRuntimeTurn;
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
};

/** The real acpx runtime; the default for `runtimeFactory`. Exported so a live check can wrap it. */
export async function createAcpxRuntime(input: AcpxRuntimeFactoryInput): Promise<AcpxStepRuntime> {
  const acpx = await import("acpx/runtime");
  await fs.promises.mkdir(input.stateDir, { recursive: true });
  if (input.agent === "agy") await writeAgySettings();
  return acpx.createAcpRuntime({
    cwd: input.cwd,
    sessionStore: acpx.createFileSessionStore({ stateDir: input.stateDir }),
    agentRegistry: acpx.createAgentRegistry({ overrides: { agy: AGY_ARGV } }),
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
 * Runs agent steps through acpx, so a step can run on another agent such as Claude. One
 * oneshot session serves one step attempt. The model hands its result in through an MCP tool named
 * `workflow` with the same input as the Pi `workflow` tool (`submit` and `update`); the tool
 * forwards each call over a private channel to this executor, which validates through
 * `request.accept` and answers the model. A rejected submission comes back to the model as the tool
 * result, so it corrects and submits again.
 *
 * Like the Pi executor, a step resolves as soon as its submission is accepted. Unlike Pi, the
 * session belongs to the step, so the rest of the turn is cancelled and the agent is shut down
 * before the step resolves.
 *
 * Every step states its harness: the session gets the step's `allowedTools` plus the workflow
 * tool, the agent is put in an explicit permission mode, and acpx denies every other permission
 * request. A step without `allowedTools`, or on an agent pi-workflows cannot set up, is refused.
 * Assistant-message completion needs an origin Pi session, so `assistantMessageMode` is
 * "unsupported".
 */
export class AcpxStepExecutor implements AgentStepExecutor {
  readonly assistantMessageMode = "unsupported" as const;
  readonly enforcesToolAllowlist = true;

  constructor(private readonly options: AcpxStepExecutorOptions) {}

  async runAgentStep(request: AgentStepRequest, signal: AbortSignal): Promise<AgentStepSubmission> {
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
    const harness = HARNESS[agent];
    const { maxToolCalls } = request.contract;
    if (harness.decidesEachCall !== (maxToolCalls !== undefined)) {
      throw new Error(
        harness.decidesEachCall
          ? `Workflow step ${JSON.stringify(nodeId)} sets agent ${JSON.stringify(agent)} without maxToolCalls`
          : `Workflow step ${JSON.stringify(nodeId)} sets maxToolCalls, which agent ${JSON.stringify(agent)} cannot enforce`,
      );
    }
    const tools = [...allowedTools, harness.workflowTool];
    const calls =
      maxToolCalls === undefined
        ? undefined
        : new AgyStepGate(allowedTools, harness.workflowTool, this.options.cwd, maxToolCalls);
    return await new AcpxStep(this.options, request, signal, {
      mode: harness.mode,
      tools,
      calls,
    }).run();
  }
}

class AcpxStep {
  private readonly graceMs: number;
  private readonly agentPids = new Set<number>();
  private removeHook: (() => Promise<void>) | undefined;
  private registrations: Promise<unknown> = Promise.resolve();
  private accepted: { value: unknown } | undefined;
  private failure: unknown;
  private settle: () => void = () => undefined;
  private readonly settled = new Promise<void>((resolve) => (this.settle = resolve));
  private runtime: AcpxStepRuntime | undefined;
  private turn: AcpRuntimeTurn | undefined;
  private turnCount = 0;
  private closed = false;

  constructor(
    private readonly options: AcpxStepExecutorOptions,
    private readonly request: AgentStepRequest,
    private readonly signal: AbortSignal,
    private readonly harness: { mode: string; tools: string[]; calls: AgyStepGate | undefined },
  ) {
    this.graceMs = options.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS;
  }

  async run(): Promise<AgentStepSubmission> {
    if (MCP_SCRIPT_PATH === undefined) {
      throw new Error("The pi-workflows acpx submission script is missing from this installation");
    }
    const channel = await SubmissionChannel.open((call) => this.handleCall(call));
    const abort = this.watchAbort();
    try {
      const driving = this.drive(MCP_SCRIPT_PATH, channel);
      // If the abort wins the race, the cancelled drive settles later with nobody listening.
      driving.catch(() => undefined);
      return await Promise.race([driving, abort.promise]);
    } finally {
      abort.stop();
      await this.teardown(channel);
    }
  }

  private async drive(
    scriptPath: string,
    channel: SubmissionChannel,
  ): Promise<AgentStepSubmission> {
    if (this.harness.calls !== undefined) {
      if (AGY_HOOK_SCRIPT_PATH === undefined) {
        throw new Error("The pi-workflows agy hook script is missing from this installation");
      }
      this.removeHook = await installAgyHook(this.options.cwd, [
        process.execPath,
        AGY_HOOK_SCRIPT_PATH,
        channel.socketPath,
      ]);
    }
    const runtime = await this.openRuntime(scriptPath, channel);
    this.assertOpen();
    const handle = await runtime.ensureSession({
      sessionKey: `workflow-step-${this.request.contract.attemptId}`,
      agent: this.options.agent,
      mode: "oneshot",
      cwd: this.options.cwd,
      // An agent that asks about each call gets no session allowlist: the gate answers instead.
      ...(this.harness.calls === undefined
        ? { sessionOptions: { allowedTools: this.harness.tools } }
        : {}),
    });
    await runtime.setMode({ handle, mode: this.harness.mode });
    if (this.options.model !== undefined) {
      await runtime.setModel({ handle, model: this.options.model });
    }
    let text = `${this.request.prompt}\n\n${TOOL_NOTE}`;
    for (let reminders = 0; ; reminders++) {
      this.assertOpen();
      const submitted = await this.runTurn(runtime, handle, text);
      if (submitted !== undefined) return { output: submitted.value };
      if (reminders >= MAX_SUBMISSION_REMINDERS) throw this.missingSubmission();
      text = reminderPrompt(this.request);
    }
  }

  private async openRuntime(
    scriptPath: string,
    channel: SubmissionChannel,
  ): Promise<AcpxStepRuntime> {
    const factory = this.options.runtimeFactory ?? createAcpxRuntime;
    const runtime = await factory({
      agent: this.options.agent,
      cwd: this.options.cwd,
      stateDir: this.options.stateDir,
      mcpServers: [
        {
          name: "workflow",
          command: process.execPath,
          args: [scriptPath],
          env: Object.entries(channel.env(WorkflowSubmissionToolParameters)).map(
            ([name, value]) => ({ name, value }),
          ),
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
    return runtime;
  }

  /** Registry calls run one after another; a failed one fails the step, as it does for the Pi executor. */
  private tellRegistry(operation: "register" | "unregister", pid: number): void {
    const registry = this.options.registry;
    if (registry === undefined) return;
    this.registrations = this.registrations
      .then(() => registry[operation](pid))
      .catch((error: unknown) => {
        if (operation === "unregister") return;
        this.failure ??= error;
        this.settle();
      });
  }

  /** Run one turn; resolves with the accepted submission, or undefined when the turn ended without one. */
  private async runTurn(
    runtime: AcpxStepRuntime,
    handle: AcpRuntimeHandle,
    text: string,
  ): Promise<{ value: unknown } | undefined> {
    const turn = runtime.startTurn({
      handle,
      text,
      mode: "prompt",
      requestId: `${this.request.contract.attemptId}:${++this.turnCount}`,
      ...(this.harness.calls === undefined ? {} : { onPermissionRequest: this.decideCall }),
    });
    this.turn = turn;
    const finished = finishTurn(turn, this.request.onActivity, () => this.reportingLive());
    finished.catch(() => undefined);
    const outcome = await Promise.race([finished, this.settled]);
    if (this.failure !== undefined) throw this.failure;
    if (this.accepted !== undefined) {
      await this.cancelTurn("workflow step accepted");
      return this.accepted;
    }
    this.throwIfTurnBroke(outcome as AcpRuntimeTurnResult);
    return undefined;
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

  private async cancelTurn(reason: string): Promise<void> {
    const turn = this.turn;
    if (turn === undefined) return;
    await settleWithin(
      turn.cancel({ reason }).then(() => turn.result),
      this.graceMs,
    );
  }

  private assertOpen(): void {
    if (this.closed) throw abortReason(this.signal);
  }

  /** Shut the runtime down, then make sure no agent process is left, then drop the private channel. */
  private async teardown(channel: SubmissionChannel): Promise<void> {
    this.closed = true;
    try {
      if (this.runtime !== undefined) await settleWithin(this.runtime.shutdown(), this.graceMs);
      await this.reapAgents();
      await this.registrations;
    } finally {
      await this.removeHook?.();
      await channel.close();
    }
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

const TOOL_NOTE =
  'The `workflow` tool named above is served by the MCP server "workflow". Your client may list it as workflow__workflow or mcp__workflow__workflow; call that tool, not any built-in tool with a similar name.';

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
): Promise<AcpRuntimeTurnResult> {
  try {
    for await (const event of turn.events) {
      if (isStepLive()) reportTurnEvent(onActivity, event);
    }
  } catch {
    // The turn result below is the canonical outcome.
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

/** Wait for a promise, but never longer than `ms`; its failure is not the caller's concern. */
async function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    promise.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => (timer = setTimeout(resolve, ms))),
  ]);
  clearTimeout(timer);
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

function shellQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

````

### `src/workflows/schema.ts` lines 24-130 of 510 (repository pi-workflows)
````
/**
 * acpx agents whose harness pi-workflows sets for every step: permission mode and tool allowlist.
 * An agent step on any other agent would run on that machine's interactive settings, so it is
 * refused.
 */
export const HARNESS_CONTROLLED_AGENTS = ["claude", "agy"] as const;
export type HarnessControlledAgent = (typeof HARNESS_CONTROLLED_AGENTS)[number];

/**
 * Agents whose harness asks the step about every tool call before it runs, so the step can count
 * calls: these need `maxToolCalls`, and the others refuse it. Claude runs its allowed tools
 * without asking, so a count there would be after the fact.
 */
export const TOOL_CALL_COUNTING_AGENTS: readonly HarnessControlledAgent[] = ["agy"];

export function isHarnessControlledAgent(agent: string): agent is HarnessControlledAgent {
  return (HARNESS_CONTROLLED_AGENTS as readonly string[]).includes(agent);
}

function fail(message: string): never {
  throw new Error(`Invalid workflow definition: ${message}`);
}

function assertRecord(
  value: unknown,
  description: string,
): asserts value is Record<string, unknown> {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${description} must be an object`);
  }
}

function assertOptionalFunction(value: unknown, description: string): void {
  if (value !== undefined && typeof value !== "function") {
    fail(`${description} must be a function when provided`);
  }
}

function assertCommonNodeFields(node: WorkflowNodeDefinition, nodeId: string): void {
  if (
    node.timeoutMs !== undefined &&
    node.timeoutMs !== null &&
    typeof node.timeoutMs !== "function" &&
    (typeof node.timeoutMs !== "number" || !Number.isFinite(node.timeoutMs) || node.timeoutMs <= 0)
  ) {
    fail(`node ${nodeId} timeoutMs must be null, a finite positive number, or a function`);
  }
  if (node.statusDetail !== undefined && typeof node.statusDetail !== "string") {
    fail(`node ${nodeId} statusDetail must be a string`);
  }
}

function assertValidAgentRouting(node: AgentNodeDefinition, nodeId: string): void {
  if (
    node.maxToolCalls !== undefined &&
    (!Number.isSafeInteger(node.maxToolCalls) || node.maxToolCalls < 1)
  ) {
    fail(`node ${nodeId} maxToolCalls must be a positive whole number`);
  }
  if (node.agent === undefined) {
    if (node.model !== undefined) {
      fail(`node ${nodeId} sets model ${JSON.stringify(node.model)}, but model needs agent`);
    }
    if (node.maxToolCalls !== undefined) {
      fail(`node ${nodeId} sets maxToolCalls, which needs an agent that asks about each call`);
    }
    return;
  }
  if (typeof node.agent !== "string" || node.agent.trim() === "") {
    fail(`node ${nodeId} agent must be a nonempty acpx agent name`);
  }
  if (node.agent === "pi") {
    fail(
      `node ${nodeId} sets agent "pi", which is not supported: omit agent for Pi steps, they run on the run's own Pi`,
    );
  }
  if (node.model !== undefined && (typeof node.model !== "string" || node.model.trim() === "")) {
    fail(`node ${nodeId} model must be a nonempty model id`);
  }
  if (!isHarnessControlledAgent(node.agent)) {
    fail(
      `node ${nodeId} sets agent ${JSON.stringify(node.agent)}, whose permission mode and tools pi-workflows cannot set, so it would run on the machine's interactive settings: use one of ${JSON.stringify(HARNESS_CONTROLLED_AGENTS)} or omit agent`,
    );
  }
  if (node.allowedTools === undefined) {
    fail(
      `node ${nodeId} sets agent ${JSON.stringify(node.agent)} without allowedTools: list the agent tools the step may use, for example ["Read", "Grep", "Glob"], or [] for only the workflow tool`,
    );
  }
  if (typeof node.expectedOutput === "object") {
    fail(
      `node ${nodeId} sets agent ${JSON.stringify(node.agent)}, which does not support assistantMessage() completion: remove assistantMessage() or agent`,
    );
  }
  const counts = TOOL_CALL_COUNTING_AGENTS.includes(node.agent);
  if (counts && node.maxToolCalls === undefined) {
    fail(
      `node ${nodeId} sets agent ${JSON.stringify(node.agent)} without maxToolCalls: state the most tool calls the step may make`,
    );
  }
  if (!counts && node.maxToolCalls !== undefined) {
    fail(
      `node ${nodeId} sets maxToolCalls, but agent ${JSON.stringify(node.agent)} runs its allowed tools without asking, so the step cannot count them`,
    );
  }
}

````

### `test/agy-step-gate.test.ts` (repository pi-workflows, complete file)
````
import { describe, expect, it } from "vitest";
import { AgyStepGate, MAX_STOP_PUSHBACKS, splitCommand } from "../src/server/agy-step-gate.js";

const acp = (name: string, rawInput: unknown) =>
  ({ raw: { toolCall: { name, rawInput } } }) as unknown as Parameters<AgyStepGate["decide"]>[0];

describe("AgyStepGate", () => {
  it("allows listed tools inside the folder up to the limit, then refuses with a reason", () => {
    const gate = new AgyStepGate(["read_file"], "workflow", "/repo", 2);
    expect(gate.preToolUse("read_file", { Path: "/repo/a.rs" })).toEqual({
      allow: true,
      status: "tool call 1/2: read_file /repo/a.rs",
    });
    expect(gate.preToolUse("read_file", { Path: "src/b.rs" }).allow).toBe(true);
    const over = gate.preToolUse("read_file", { Path: "/repo/c.rs" });
    expect(over.allow).toBe(false);
    expect(over.reason).toBe(
      "Refused by the workflow step: this step's limit of 2 tool calls is reached. Submit your result now with the workflow tool, and say what is unfinished.",
    );
  });

  it("refuses unlisted tools and outside paths without counting them, naming what is available", () => {
    const gate = new AgyStepGate(["read_file", "grep_search"], "workflow", "/repo", 1);
    expect(gate.preToolUse("write_to_file", { TargetFile: "/repo/x" }).reason).toBe(
      "Refused by the workflow step: write_to_file is not available in this step. Available: read_file; grep_search. 1 tool call left.",
    );
    expect(gate.preToolUse("read_file", { Path: "/repo/../etc/passwd" }).reason).toContain(
      "/repo/../etc/passwd is outside the folder this step may use (/repo)",
    );
    expect(gate.preToolUse("grep_search", { SearchPath: "/repo-other" }).allow).toBe(false);
    expect(gate.preToolUse("read_file", { Path: "/repo/ok.rs" }).allow).toBe(true);
  });

  it("allows commands whose every part starts with a listed prefix and stays inside the folder", () => {
    const gate = new AgyStepGate(
      ["run_command(rg)", "run_command(git log)"],
      "workflow",
      "/repo",
      9,
    );
    const run = (CommandLine: string, Cwd?: string) =>
      gate.preToolUse("run_command", Cwd === undefined ? { CommandLine } : { CommandLine, Cwd });
    expect(run("rg -n 'accent_|gray' crates/theme.rs").allow).toBe(true);
    expect(run("git log --oneline -3 && rg x").allow).toBe(true);
    expect(run("git status").reason).toContain("the command `git status` is not allowed");
    expect(run("rg x | sh").reason).toContain("the command `sh` is not allowed");
    expect(run("rg x > out.txt").reason).toContain("it has a redirect");
    expect(run("rg $(cat f)").reason).toContain("command substitution");
    expect(run("rg x /etc").reason).toContain("/etc is outside");
    expect(run("rg x ../other").reason).toContain("../other is outside");
    expect(run("rg x", "/tmp").reason).toContain("/tmp is outside");
    expect(gate.preToolUse("run_command", {}).reason).toContain("it carries no CommandLine");
  });

  it("backs up over ACP exactly the calls the hook allowed, once each", () => {
    const gate = new AgyStepGate(["read_file"], "workflow", "/repo", 5);
    const args = { Path: "/repo/a", StartLine: 1 };
    gate.preToolUse("read_file", args);
    expect(gate.decide(acp("read_file", { StartLine: 1, Path: "/repo/a" })).allow).toBe(true);
    expect(gate.decide(acp("read_file", args)).allow).toBe(false);
    expect(gate.decide(acp("read_file", { Path: "/repo/b" })).status).toBe(
      "rejected read_file /repo/b: agy asked about a call its hook never allowed",
    );
    for (const name of ["workflow", "mcp_workflow_workflow", "workflow__workflow"]) {
      expect(gate.preToolUse(name, {}).allow).toBe(true);
      expect(gate.decide(acp(name, {})).allow).toBe(true);
    }
    expect(gate.preToolUse("workflowish", {}).allow).toBe(false);
    expect(gate.preToolUse(undefined, {}).allow).toBe(false);
  });

  it("pushes a stop back a bounded number of times, and never after the submission", () => {
    const gate = new AgyStepGate([], "workflow", "/repo", 3);
    expect(gate.stop(true, "r").continueTurn).toBe(false);
    for (let i = 1; i <= MAX_STOP_PUSHBACKS; i++) {
      const decision = gate.stop(false, "r");
      expect(decision.continueTurn).toBe(true);
      expect(decision.reason).toContain('"requestId": "r"');
      expect(decision.reason).toContain("3 tool calls left.");
    }
    expect(gate.stop(false, "r")).toEqual({
      continueTurn: false,
      status: `turn ended without a submission after ${MAX_STOP_PUSHBACKS} push-backs`,
    });
  });
});

describe("splitCommand", () => {
  it("splits on ; && || | and newlines, honouring quotes", () => {
    expect(splitCommand(`rg -n 'a|b; c' src && git log -1 || ls\nwc -l`)).toEqual([
      ["rg", "-n", "a|b; c", "src"],
      ["git", "log", "-1"],
      ["ls"],
      ["wc", "-l"],
    ]);
    expect(splitCommand(`rg "x \\"y\\"" .`)).toEqual([["rg", 'x "y"', "."]]);
  });

  it("returns a reason for what it cannot check", () => {
    expect(splitCommand("rg x 2>/dev/null")).toBe("it has a redirect");
    expect(splitCommand("rg `x`")).toBe("it has a command substitution");
    expect(splitCommand("sleep 9 &")).toBe("it runs something in the background");
    expect(splitCommand("rg 'x")).toBe("it has an unclosed quote");
    expect(splitCommand("rg '$(x)'")).toEqual([["rg", "$(x)"]]);
  });
});

````

### `test/acpx-executor.test.ts` lines 1-269 of 923 (repository pi-workflows)
````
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
import {
  AcpxStepExecutor,
  type AcpxMcpServer,
  type AcpxRuntimeFactoryInput,
  type AcpxStepExecutorOptions,
  type AcpxStepRuntime,
} from "../src/server/acpx-executor.js";
import { SubmissionChannel } from "../src/server/acpx-submission-channel.js";
import { MAX_SUBMISSION_REMINDERS } from "../src/server/recovery.js";
import type { StepActivityBody } from "../src/state/step-activity.js";
import { CancelledError, isAbortLikeError } from "../src/workflows/errors.js";
import { WorkflowSubmissionToolParameters } from "../src/workflows/tool-input.js";
import type { AgentStepExecutor, AgentStepRequest } from "../src/workflows/types.js";
import { makeTempDir } from "./helpers.js";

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
    for (const event of turnEvents) yield event;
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

````

### `test/acpx-executor.test.ts` lines 731-922 of 923 (repository pi-workflows)
````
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

  it("refuses agy without maxToolCalls and claude with it, starting nothing", async () => {
    const agy = await setup([], { agent: "agy" });
    const noCap = agyStep();
    delete noCap.contract.maxToolCalls;
    await expect(agy.executor.runAgentStep(noCap, new AbortController().signal)).rejects.toThrow(
      /sets agent "agy" without maxToolCalls/,
    );
    const claude = await setup([]);
    await expect(
      claude.executor.runAgentStep(agyStep(), new AbortController().signal),
    ).rejects.toThrow(/sets maxToolCalls, which agent "claude" cannot enforce/);
    expect(agy.factory).not.toHaveBeenCalled();
    expect(claude.factory).not.toHaveBeenCalled();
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
````

### `task-scripts/acpx-disclosure-slices.py` lines 14-90 of 650 (repository grok-build)
````
ROOT = Path(__file__).resolve().parents[1]
REPOS = {"grok": str(ROOT), "piw": str(Path.home() / "repos/pi-workflows")}
MODAL = "crates/codegen/xai-grok-pager/src/views/acpx_modal"
ACPX = "crates/codegen/xai-grok-pager/src/acpx"
APP_MODAL = f"{MODAL}.rs"
CHAT = "crates/codegen/xai-grok-pager-bin/src/bin/grok-acpx-acp/agent.rs"
CHAT_DRIVER = "crates/codegen/xai-grok-pager-bin/src/bin/grok-acpx-acp/driver.rs"
GATE = "crates/codegen/xai-grok-pager/src/piw/gate.rs"
ARTIFACTS = "task-scripts/acpx-disclosure-returns"

SYSTEM = """Use only the supplied packet. Do not use tools, read or write files,
run commands, or dispatch other agents. Return exactly one file block with the
specified path and fence language. For edit tasks, return the Markdown edit
list in the format the task gives. For design tasks, return only the requested
Markdown artifact and use inline code or indented examples inside it. Do not
return placeholder code. Treat the attached excerpts as evidence; lines outside
the excerpts are not available to you. Rust edition 2024, toolchain 1.94.0. No
new dependencies, unsafe, or new production unwrap/expect. Preserve theme styles
and keymaps unless the task explicitly changes them. Do not change gate
authority, workflow state, or release behavior. Change ledger routing only
where the task explicitly owns a reviewed presentation or focus change."""

EDIT_FORMAT = """
Edit list format. The file is Markdown. List the edits in application order;
each edit has exactly this shape:

## Edit <N>: <short purpose>
Path: <repository-relative path>
OLD:
~~~rust
<existing lines copied verbatim from one attached excerpt>
~~~
NEW:
~~~rust
<complete replacement>
~~~

Rules:
- Copy OLD character for character from an attached excerpt, including
  indentation, blank lines and comments. Never retype, reformat, abbreviate or
  elide it. OLD must occur exactly once in the file: include enough lines to be
  unique, normally the whole function, impl item, struct or test.
- Every OLD quotes the original attached source, never the result of an
  earlier edit. No two OLD blocks overlap.
- To insert new code (a field, function or test), quote a nearby existing
  anchor as OLD and give the anchor plus the new code as NEW.
- NEW is complete code with no "...", "unchanged" or elided bodies.
- Prefer replacing whole functions and whole test functions to small fragments.
- Inside the file use only ~~~ fences, never triple backticks.
- Never edit code outside the attached excerpts. If the change needs that, add
  a final "## Coordinator follow-ups" section naming each location and reason.

The coordinator matches each OLD exactly once on the pinned base and stops on
zero or several matches, then applies the edits and runs format, compile and
the targeted tests.
"""


def source(path, *ranges, repo="grok"):
    return [f"{repo}:{path}#L{start}-{end}" for start, end in ranges]


def task(slice_id, context, spec, *, design=False):
    if design:
        extension, shape, tail = "md", "<complete Markdown artifact>", ""
    else:
        extension, shape, tail = "edits.md", "<complete Markdown edit list>", EDIT_FORMAT
    artifact = f"{ARTIFACTS}/{slice_id}.{extension}"
    return {
        "custom_id": slice_id,
        "context_files": context,
        "output_files": [f"grok:{artifact}"],
        "prompt": f"Slice ID: {slice_id}\n\n{spec.strip()}\n{tail}\n"
        f"Return exactly:\n=== FILE: {artifact} ===\n```markdown\n{shape}\n```",
    }


````

### `task-scripts/acpx-disclosure-slices.py` lines 362-432 of 650 (repository grok-build)
````
    task(
        "acpx-opening-preview",
        source(APP_MODAL, (1, 311), (354, 397), (505, 633), (726, 775),
               (838, 1021), (1098, 1261), (1286, 1343), (1368, 1389),
               (1458, 1560), (1649, 1672))
        + source(f"{MODAL}/ledger.rs", (18, 62), (361, 466), (1318, 1546), (1547, 1584))
        + source(f"{MODAL}/detail.rs", (1660, 1725))
        + source(f"{ACPX}/bundle.rs", (1, 135), (150, 187), (237, 361), (617, 625), (1356, 1370))
        + source(f"{ACPX}/step_digest.rs", (157, 329))
        + source("docs/acpx-modal-opening-screen.md", (1, 62)),
        rf"""
This implements the reviewed opening-screen preview and replaces the old
packet 4 design assignment. The ledger delta landed in 2bf86ead. The ledger
excerpts include the real InlinePreviewLine and all three preview methods.
Own only {APP_MODAL}: preview state, selected
preview evidence, Ledger-mode rendering and input, help and relevant tests.
Keep Flows as the initial view. Do not edit ledger.rs, detail.rs or Run/Step
behavior; the ledger supplies the shared interface below. No new landing mode.
Do not edit row_extra or its tests owned by packet 2; attach the new code to
anchors in the preview/input/render regions. The ledger packet adds no APP_MODAL
imports; it uses qualified paths for new helpers there. If a shared function is
edited, leave its non-Ledger arms intact. Packet 3b is already landed: preserve
its Run detail focus, copy and Esc behavior, along with the Step inspector's
landed navigation. Do not reset either view's independent focus state.

Replace the current ledger DetailPanel render with one compact, read-only
preview built from the existing selected-run bundle cache. Reuse recorded
status and fields; a waiting group shows its label, count and Space hint,
never a member's question/choices. A finished group previews the representative
and identifies it as such; obtain that indicator via the ledger interface.
An individual wait shows its saved question and choices as plain evidence when
present, with no pick shortcuts or answer action. A native ACPX run with a
recorded continuation answer shows that answer as history, not a request for
input. Leave PIW answer state to packet 5. Running shows the known current step.
Failed shows the failed attempt, available exit status and a short diagnostic
using existing step evidence; prefer a complete original diagnostic line to
a rewritten or summarized copy payload. Completed shows a short recorded
result, without raw structured wrappers; cancellations stay cancellations.
Use actual ordered Step attempts for the path and do not show unrun nodes.
State missing question or diagnostic plainly. Do not read artifacts on every
render, add new fetches, or widen bundle/cache limits. Keep preview identity
separate from DetailPanel; clear/clamp the cursor and range on selection,
refresh or mode changes so stale content cannot be copied.

At wide widths show the summary on the right; at narrow widths pass its
logical lines and selection to the ledger inline hook, with one visible copy
of the selected path (suppress standalone continuation when replaced). Use
the same logical lines for copy even when the screen wraps them. Tab/Shift+Tab
move between list and a nonempty preview with visible focus. When no preview
exists leave navigation usable. h/l or Left/Right from the list still switch
tabs. Agent Turns behavior stays as-is, including its existing Tab route.
Keep filter capture and help above preview input. When focused, j/k and
Up/Down move the line cursor, v starts/ends the range, y copies the exact
logical line/range, Y copies all preview lines, and Esc clears a selection
first then returns to the same list row. No render-only wraps, indentation,
ANSI or truncation in the copied payload. Use AcpxOutcome::Copy. List y keeps
packet 2 behavior. Route wants_esc accordingly, update displayed shortcuts
and help, and keep mouse wheel scrolling the pane under pointer without
mutating the unrelated run-detail panel. Enter from the list still opens the
selected run (after expanding a waiting group if necessary); Esc from Run
returns to the same row. No preview key can answer, launch, or cancel.

Tests: failed cargo_check with a multiline diagnostic, a waiting group and
individual question, running and finished summaries, unavailable evidence,
wide and narrow focus and wrapping, exact y/v/Y, Esc ordering, selection after
refresh/open/back, tab reachability and filter capture, empty/tiny layouts and
no workflow-control outcome from preview input. Coordinator validates the two
opening packets together and checks real clipboard paste and those views at
both widths before shipping; do not claim live verification.
""" + OPENING_PREVIEW_INTERFACE,
    ),
````

### `task-scripts/acpx-disclosure-slices.py` lines 489-573 of 650 (repository grok-build)
````
    task(
        "detail-focus",
        source(f"{MODAL}/detail.rs", (1, 260), (415, 445), (525, 740),
               (975, 995), (1220, 1275), (1365, 1380), (1436, 1500),
               (1725, 1835), (1975, 2058), (2477, 2540), (2622, 2713))
        + source(APP_MODAL, (1, 40), (78, 160), (199, 262), (377, 396),
                 (504, 558), (651, 694), (757, 864), (902, 917),
                 (1005, 1030), (1156, 1168), (1227, 1250), (1297, 1326))
        + source(f"{MODAL}/run.rs", (25, 45), (170, 215), (520, 545)),
        rf"""
Packet 3b. Ownership: {MODAL}/detail.rs (DetailPanel and its row building)
and, in {APP_MODAL}, only Run-mode routing: handle_key, handle_run_key,
wants_esc, open_run, active_shortcut_labels, the Mode::Run render branch,
RUN_KEYS, and their tests. Do not edit run.rs (attached read-only), the
ledger, the inspector, the Mode::Ledger preview branch or LEDGER_KEYS.

Goal, from the operator's friction log: in an open run he can Tab into the
detail pane of a failed stage, select the compiler-error line, copy it
exactly, and come back to the same stage.

Key contract, shared with later inspector and Agent Turns packets:
- Tab and Shift+Tab (KeyCode::Tab, KeyCode::BackTab) move focus between the
  stage tree and the detail pane, both directions. Only when the detail pane
  is drawn (RunViewState::detail_area() is Some) and the run view is not
  capturing keys (captures_keys()); otherwise Tab keeps doing nothing.
- With the detail pane focused: j/k and Up/Down move a line cursor by one row
  and keep it visible (scroll follows); PageUp/PageDown move by a page; v starts
  or ends a visual line range anchored at the cursor; y copies the cursor's
  copy unit, or every unit the range touches; Y copies the whole pane. Copies
  return AcpxOutcome::Copy(text), so the existing report_copy notice applies.
- Esc with the pane focused: first ends visual mode, then returns focus to the
  tree. Esc with the tree focused keeps leaving the run, as now.
- With the tree focused every current key keeps its meaning: v graph toggle,
  n noise toggle, y stage-output copy, J/K/D/U scrolling the detail pane, Space, Enter, r.
- With the pane focused, keys the pane does not use (r, [, ], F5, 1-9, c, !,
  n, Enter, ?) go to the run view exactly as before.
- Focus is shown by the cursor row: bg_highlight across the pane width, and
  the range rows in the same style while visual mode is on. Nothing is
  highlighted while the tree has focus. The footer shows the pane's keys
  while it has focus (e.g. "j/k line", "v range", "y copy", "Y all",
  "Esc tree"), and RUN_KEYS gains rows for Tab and the pane keys.
- Changing the selected stage (a new DetailTarget) moves the cursor to the
  first row and ends visual mode. Leaving the run (RunOutcome::Back) and
  open_run reset focus to the tree, so the Ledger preview never shows a
  cursor.

Copy units. The pane stores pre-wrapped rows, and wrap() drops the spaces it
breaks at, so copy text cannot be rebuilt from the rows. Record it where rows
are made: replace the row vector with a small module-private type (for
example `Rows`) that derefs to Vec<Line<'static>> so existing `out.push`,
`out.extend` and `.len()` keep working, and that also records, for rows
produced by wrapping one source line, the exact source line they copy as.
- Every row is in exactly one copy unit. A row pushed directly copies as its
  own visible text with trailing spaces trimmed. Rows from push_wrapped and
  push_wrapped_capped copy as the source line (each line of the text, split
  on newlines) whose wrapping produced them, with no indentation, prefix span
  or break added; a capped unit still copies its whole source line. The
  string-value loop in append_value_lines (the `wrap(s, body_w)` loop) does
  the same, copying the value's line without its indent span. Other direct
  wrap() loops may stay row-by-row.
- A range copies each touched unit once, in order, joined with newlines. Y
  copies every unit. Copies are plain text: no styles, no section-rule
  dashes or scrollbar characters added.
- Change the signatures of the helpers that take `&mut Vec<Line<'static>>`
  and of the builders that create the row vector, including
  format_value_lines, to the new type. Where rows built separately are added
  to the main rows (the `out.extend(...)` of value lines), keep their units,
  e.g. with an append method that offsets them; a plain Vec<Line> extended in
  copies row by row. No function is deleted or renamed; build_lines may
  return the new type.
- Cache: units are rebuilt with the rows under the existing CacheKey; no new
  reads, and nothing per frame beyond drawing.

Tests, in the existing styles: Tab then Shift+Tab move focus and back; Tab
does nothing without a detail area; with the pane focused j/k move the cursor
and v, j, y copy a two-unit range; y on the second row of a wrapped failure
line returns the whole source line exactly, e.g. a 70-character path that wraps
at width 30 copies as the original line with no added space or newline; Y
copies all units; Esc ends visual, then returns focus to the tree, then
leaves the run, landing on the same run in the list; with the tree focused y
still returns the stage output and v still toggles the graph; a new target resets
the cursor; the copied text contains no section-rule characters. Update the
wants_esc test only if its expectations change.
""",
    ),
````

=== TASK SPECIFICATION ===

Slice ID: task-writer-claude-hook-gate

You write task packets for other one-shot workers. You do not implement the
task. A worker you never talk to will receive exactly: a fixed system note, the
source excerpts you list, and the task text you write. It has no tools and
cannot ask questions. The attached examples in task-scripts/acpx-disclosure-slices.py (acpx-opening-preview,
detail-focus) are packets that were dispatched and landed; match their shape.
The objective for your packet is in objective.md, with the coordinator's fixed
picks. scout-facts.md holds what two scouts found in the installed claude-agent-acp and Claude
Agent SDK, checked against that source; those paths are outside this repository and only the facts
are available. The attached pi-workflows files are whole files or the named line ranges. The
example packets are from another repository (grok-build, a Rust TUI); match their shape, not their
subject. This repository is TypeScript run with vitest.

Write the packet for the change in objective.md. The worker will return an
exact old/new edit list; the harness adds the edit-list format and the return
block to your task text automatically, so do not write them.

Your task text must contain, as the examples do:
- Ownership: the files, and the exact functions, structs, constants and tests the
  worker may edit; what it must not edit and why.
- Goal in the operator's terms, with the acceptance sentence.
- The Claude hook contract in exact terms: the settings entry the step writes (event
  names, matcher, command), the stdin fields the hook reads, and the exact stdout for allow, refuse
  with reason, push-back and let-stop, side by side with agy's.
- The settings-file lifecycle: what the step does when `.claude/settings.local.json` is absent,
  present, present but not valid JSON, or already holds hooks; and how teardown restores it.
- Representation guidance only where the code forces a choice, naming the real
  functions and types to call or change.
- Tests: the new tests in the existing styles, and each existing test that
  changes, by name, with what its assertion becomes.
- Anything the worker would otherwise have to guess, stated once.

Your source list is the evidence the worker will see. Every OLD block the worker
quotes must come from it. List ranges as one entry per line in the form
`piw:<repo-relative path>#L<start>-<end>`. Each range must start at an item's
first line (include its doc comment) and end at its last line, so whole functions, structs and tests are included. Include every
item the worker must replace, every anchor it inserts beside, the read-only
helpers it must call, and every test it must change. Each range is at most
32 KB. Keep the list as small as the task allows.

If something the worker needs is not in the scout facts or the excerpts, do not guess:
put it under QUESTIONS.

Return exactly the file block below. The markdown has six sections in this order:
- `SLICE_ID:` one line, kebab-case.
- `SOURCE_RANGES:` the entries, one per line, nothing else.
- `SPEC:` the complete task text for the worker.
- `RANGE_NOTES:` one line per range saying which items it covers and why.
- `QUESTIONS:` open questions for the coordinator, or `none`.
- `REMAINING_SLICES:` one line per later packet this change still needs, in
  landing order: the functions and tests it owns and what it depends on.

Return exactly:
=== FILE: skills/parallel-slices/examples/claude-hook-gate/2-writer/claude-hook-gate.packet.md ===
```markdown
<complete packet file>
```
