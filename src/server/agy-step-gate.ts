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
    if (isWorkflowTool(name, args, this.workflowTool)) {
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
    if (name !== undefined && isWorkflowTool(name, call.rawInput, this.workflowTool)) {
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

/** agy may name the MCP tool bare, with its server prefix, or via lazy call_mcp_tool. */
function isWorkflowTool(name: string, args: unknown, workflowTool: string): boolean {
  if (name === workflowTool || /^(mcp_+)?workflow_+workflow$/.test(name)) return true;
  if (name === "call_mcp_tool") {
    return (
      stringField(args, "ServerName") === "workflow" &&
      stringField(args, "ToolName") === workflowTool
    );
  }
  return false;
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
