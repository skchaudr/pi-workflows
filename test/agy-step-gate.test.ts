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
    const lazySubmit = { ServerName: "workflow", ToolName: "workflow", Arguments: { action: "submit" } };
    expect(gate.preToolUse("call_mcp_tool", lazySubmit).allow).toBe(true);
    expect(gate.decide(acp("call_mcp_tool", lazySubmit)).allow).toBe(true);
    expect(
      gate.preToolUse("call_mcp_tool", { ServerName: "other", ToolName: "workflow" }).allow,
    ).toBe(false);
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
