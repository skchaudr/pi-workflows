/** The tool pi-workflows adds to a Claude step so the model can submit: never refused, never counted. */
export const WORKFLOW_TOOL = "mcp__workflow__workflow";

/**
 * Tools never refused and never counted: the workflow tool, and ToolSearch, which Claude uses to load the
 * deferred workflow tool. A step that spent its budget before loading it must still be able to submit.
 */
export const EXEMPT_TOOLS: readonly string[] = [WORKFLOW_TOOL, "ToolSearch"];

export const isExempt = (tool: string): boolean => EXEMPT_TOOLS.includes(tool);

/** The step's budget from `PI_WORKFLOWS_MAX_TOOL_CALLS`: a positive whole number, else undefined (no budget). */
export function parseBudget(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\s*\d+\s*$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

export type CallDecision = { allow: true; used: number } | { allow: false; deny: string };

/**
 * Decides one tool call given how many counted calls the session has made so far. Calls 1..max pass;
 * a call past `max` is refused with a reason the model reads as the tool result. The exempt tools
 * pass without counting, so a step can always submit. The wording follows agy's gate
 * (src/server/agy-step-gate.ts): what was refused, that the budget is spent, submit with the workflow tool.
 */
export function decideCall(tool: string, used: number, max: number): CallDecision {
  if (isExempt(tool)) return { allow: true, used };
  if (used >= max) {
    return {
      allow: false,
      deny: `Refused by the workflow step: ${tool} was not run. This step's limit of ${max} tool call${max === 1 ? "" : "s"} is reached, 0 tool calls left. Submit your result now with the workflow tool, and say what is unfinished.`,
    };
  }
  return { allow: true, used: used + 1 };
}
