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

/**
 * What a shared Claude session's current step may do, read from the file the executor writes before
 * each step (`PI_WORKFLOWS_STEP_FILE`). `maxToolCalls` is absent when the step has no budget.
 */
export type StepLimits = {
  attemptId: string;
  allowedTools: string[];
  maxToolCalls?: number;
};

/** The step file's text as limits, or undefined when it is not a complete step file. */
export function parseStepFile(raw: string): StepLimits | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const { attemptId, allowedTools, maxToolCalls } = parsed as Record<string, unknown>;
  if (typeof attemptId !== "string" || attemptId === "") return undefined;
  if (!Array.isArray(allowedTools) || !allowedTools.every((tool) => typeof tool === "string")) {
    return undefined;
  }
  const max = typeof maxToolCalls === "number" ? parseBudget(String(maxToolCalls)) : undefined;
  return {
    attemptId,
    allowedTools: allowedTools as string[],
    ...(max === undefined ? {} : { maxToolCalls: max }),
  };
}

/** The file that marks allowed call number `call` of a step, beside the step file. */
export const callMarkPath = (stepFile: string, attemptId: string, call: number): string =>
  `${stepFile}.${attemptId}.call-${call}`;

/** An allowlist entry names the tool, or the tool with an argument pattern such as `Bash(git status:*)`. */
export function isAllowedTool(tool: string, allowedTools: readonly string[]): boolean {
  return allowedTools.some((entry) => entry === tool || entry.startsWith(`${tool}(`));
}

/** The calls counted for the step `attemptId`: a new attempt starts again from zero. */
export function countCall(
  current: { attemptId?: string; calls: number },
  attemptId: string,
): { attemptId: string; calls: number } {
  return {
    attemptId,
    calls: (current.attemptId === attemptId ? current.calls : 0) + 1,
  };
}

/**
 * Decides one call of a shared session's current step. A tool outside the step's own list is
 * refused before it runs and is not counted; a listed one is counted against the step's budget,
 * if it has one, as `decideCall` does. The exempt tools always pass.
 */
export function decideStepCall(tool: string, limits: StepLimits, used: number): CallDecision {
  if (isExempt(tool)) return { allow: true, used };
  if (!isAllowedTool(tool, limits.allowedTools)) {
    const listed = limits.allowedTools.length === 0 ? "none" : limits.allowedTools.join(", ");
    return {
      allow: false,
      deny: `Refused by the workflow step: ${tool} was not run. This step may use only these tools: ${listed}. Carry on with those, or submit your result now with the workflow tool.`,
    };
  }
  if (limits.maxToolCalls === undefined) return { allow: true, used: used + 1 };
  return decideCall(tool, used, limits.maxToolCalls);
}
