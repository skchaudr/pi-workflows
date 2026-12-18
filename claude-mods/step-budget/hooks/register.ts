import { atom, update } from "claude-code";
import type { Register } from "claude-code";
import type { Budget } from "../types";
import { WORKFLOW_TOOL, decideCall, parseBudget } from "./budget.js";

// calls: tool calls this session has asked to make (the workflow tool not counted).
const budget = atom({ plugin: "step-budget", key: "budget" } as const, { calls: 0 } as Budget);

export const register: Register = (on) => {
  on("tool.call", async ($, e, next) => {
    // The step passes its budget in this variable. Without a valid one the mod does nothing.
    const max = parseBudget(await $.env.get("PI_WORKFLOWS_MAX_TOOL_CALLS"));
    if (max === undefined || e.tool === WORKFLOW_TOOL) return next(e);

    // Counted before the call runs, in one update, so a parallel batch cannot get past the budget.
    const { calls } = await update($, budget, (cur) => ({ ...cur, calls: cur.calls + 1 }));
    const decision = decideCall(e.tool, calls - 1, max);
    if (!decision.allow) return { deny: decision.deny };

    return next(e);
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: "step-budget: its guard failed; the call was refused." },
  );
};
