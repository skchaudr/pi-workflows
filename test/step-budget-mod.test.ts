import { describe, expect, it } from "vitest";
import {
  EXEMPT_TOOLS,
  WORKFLOW_TOOL,
  decideCall,
  parseBudget,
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
