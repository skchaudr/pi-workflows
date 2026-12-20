import { describe, expect, it } from "vitest";
import {
  EXEMPT_TOOLS,
  WORKFLOW_TOOL,
  countCall,
  decideCall,
  decideStepCall,
  isAllowedTool,
  parseBudget,
  parseStepFile,
  isExempt,
} from "../claude-mods/step-budget/hooks/budget.js";

describe("step-budget mod: parseBudget", () => {
  it.each([
    [undefined, undefined],
    ["", undefined],
    ["abc", undefined],
    ["0", undefined],
    ["-3", undefined],
    ["2.5", undefined],
    ["1e3", undefined],
    ["99999999999999999999", undefined],
    ["1", 1],
    ["2", 2],
    [" 15 ", 15],
  ])("reads %j as %j", (raw, expected) => {
    expect(parseBudget(raw)).toBe(expected);
  });
});

describe("step-budget mod: decideCall", () => {
  /** Runs `tools` in order against a budget, counting the way the mod's hook does. */
  function run(max: number, tools: string[]) {
    let used = 0;
    return tools.map((tool) => {
      const decision = decideCall(tool, used, max);
      if (!isExempt(tool)) used += 1;
      return decision;
    });
  }

  it("passes calls 1..N and refuses the rest before they run", () => {
    const decisions = run(2, ["Read", "Read", "Read", "Grep"]);
    expect(decisions.map((d) => d.allow)).toEqual([true, true, false, false]);
  });

  it("tells the model what was refused, that the budget is spent, and to submit", () => {
    const refused = decideCall("Read", 2, 2);
    expect(refused).toEqual({
      allow: false,
      deny: expect.stringContaining("Refused by the workflow step: Read was not run."),
    });
    if (refused.allow) throw new Error("expected a refusal");
    expect(refused.deny).toContain("limit of 2 tool calls is reached, 0 tool calls left");
    expect(refused.deny).toContain("Submit your result now with the workflow tool");
    expect(decideCall("Read", 1, 1)).toMatchObject({ allow: false });
    expect((decideCall("Read", 1, 1) as { deny: string }).deny).toContain("1 tool call is");
  });

  it("never refuses or counts the workflow tool, even with the budget spent", () => {
    expect(decideCall(WORKFLOW_TOOL, 5, 2)).toEqual({ allow: true, used: 5 });
    const decisions = run(1, [WORKFLOW_TOOL, "Read", WORKFLOW_TOOL, "Read", WORKFLOW_TOOL]);
    expect(decisions.map((d) => d.allow)).toEqual([true, true, true, false, true]);
  });

  it("never refuses or counts ToolSearch, so a step can still load the workflow tool and submit", () => {
    expect(EXEMPT_TOOLS).toEqual([WORKFLOW_TOOL, "ToolSearch"]);
    expect(decideCall("ToolSearch", 5, 2)).toEqual({ allow: true, used: 5 });
    const decisions = run(1, ["Read", "Read", "ToolSearch", "ToolSearch", WORKFLOW_TOOL, "Read"]);
    expect(decisions.map((d) => d.allow)).toEqual([true, false, true, true, true, false]);
  });
});

describe("step-budget mod: parseStepFile", () => {
  it("reads the step's attempt, tools and optional budget", () => {
    expect(
      parseStepFile(
        JSON.stringify({
          attemptId: "a1",
          allowedTools: ["Read"],
          maxToolCalls: 3,
        }),
      ),
    ).toEqual({ attemptId: "a1", allowedTools: ["Read"], maxToolCalls: 3 });
    expect(parseStepFile(JSON.stringify({ attemptId: "a1", allowedTools: [] }))).toEqual({
      attemptId: "a1",
      allowedTools: [],
    });
  });

  it.each([
    "",
    "not json",
    "null",
    "[]",
    JSON.stringify({ allowedTools: [] }),
    JSON.stringify({ attemptId: "", allowedTools: [] }),
    JSON.stringify({ attemptId: "a1" }),
    JSON.stringify({ attemptId: "a1", allowedTools: [1] }),
  ])("reads %j as no step", (raw) => {
    expect(parseStepFile(raw)).toBeUndefined();
  });

  it("ignores a budget that is not a positive whole number", () => {
    expect(
      parseStepFile(JSON.stringify({ attemptId: "a", allowedTools: [], maxToolCalls: 0 })),
    ).toEqual({ attemptId: "a", allowedTools: [] });
  });
});

describe("step-budget mod: a shared session's step limits", () => {
  const read = {
    attemptId: "scout",
    allowedTools: ["Read", "Grep"],
    maxToolCalls: 2,
  };
  const edit = { attemptId: "build", allowedTools: ["Read", "Edit"] };

  /** Runs `calls` against `limits` the way the mod's hook does: refused calls are not counted. */
  function run(
    state: { attemptId?: string; calls: number },
    limits: typeof read | typeof edit,
    tools: string[],
  ) {
    let current = state;
    const decisions = tools.map((tool) => {
      if (isExempt(tool)) return decideStepCall(tool, limits, 0);
      if (!isAllowedTool(tool, limits.allowedTools)) return decideStepCall(tool, limits, 0);
      current = countCall(current, limits.attemptId);
      return decideStepCall(tool, limits, current.calls - 1);
    });
    return { decisions, state: current };
  }

  it("refuses a tool outside the current step's list, naming the tools it may use", () => {
    const refused = decideStepCall("Edit", read, 0);
    expect(refused).toEqual({
      allow: false,
      deny: expect.stringContaining("Refused by the workflow step: Edit was not run."),
    });
    if (refused.allow) throw new Error("expected a refusal");
    expect(refused.deny).toContain("Read, Grep");
    expect(decideStepCall("Edit", { attemptId: "x", allowedTools: [] }, 0)).toMatchObject({
      allow: false,
      deny: expect.stringContaining("only these tools: none"),
    });
  });

  it("matches a tool to an allowlist entry that carries an argument pattern", () => {
    expect(isAllowedTool("Bash", ["Bash(git status:*)"])).toBe(true);
    expect(isAllowedTool("Bash", ["BashOutput"])).toBe(false);
    expect(isAllowedTool("Read", [])).toBe(false);
  });

  it("does not count a refused tool against the budget", () => {
    const { decisions, state } = run({ calls: 0 }, read, ["Edit", "Read", "Edit", "Grep", "Read"]);
    expect(decisions.map((d) => d.allow)).toEqual([false, true, false, true, false]);
    // Read, Grep and the refused third Read counted; the two Edit calls did not.
    expect(state).toEqual({ attemptId: "scout", calls: 3 });
  });

  it("starts the count again for each attempt", () => {
    const first = run({ calls: 0 }, read, ["Read", "Read", "Read"]);
    expect(first.decisions.map((d) => d.allow)).toEqual([true, true, false]);
    expect(first.state).toEqual({ attemptId: "scout", calls: 3 });
    // The next step has no budget but its own list, and counts from zero.
    const second = run(first.state, edit, ["Edit", "Edit", "Edit", "Grep"]);
    expect(second.decisions.map((d) => d.allow)).toEqual([true, true, true, false]);
    expect(second.state).toEqual({ attemptId: "build", calls: 3 });
    // A step run again under a new attempt id does not inherit the first attempt's spent budget.
    const retry = run(first.state, { ...read, attemptId: "scout-2" }, ["Read", "Read", "Read"]);
    expect(retry.decisions.map((d) => d.allow)).toEqual([true, true, false]);
    expect(countCall({ attemptId: "a", calls: 4 }, "a")).toEqual({
      attemptId: "a",
      calls: 5,
    });
    expect(countCall({ attemptId: "a", calls: 4 }, "b")).toEqual({
      attemptId: "b",
      calls: 1,
    });
  });

  it("never refuses the workflow tool or ToolSearch, whatever the step's list or budget", () => {
    const empty = { attemptId: "x", allowedTools: [], maxToolCalls: 1 };
    expect(decideStepCall(WORKFLOW_TOOL, empty, 9)).toEqual({
      allow: true,
      used: 9,
    });
    expect(decideStepCall("ToolSearch", empty, 9)).toEqual({
      allow: true,
      used: 9,
    });
  });
});
