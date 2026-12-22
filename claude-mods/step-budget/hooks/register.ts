import { atom, update } from "claude-code";
import type { Register } from "claude-code";
import type { Budget } from "../types";
import {
  callMarkPath,
  countCall,
  decideCall,
  decideStepCall,
  isAllowedTool,
  isExempt,
  parseBudget,
  parseStepFile,
} from "./budget.js";

// calls: tool calls the current step has asked to make (the exempt tools not counted); attemptId:
// the step they belong to, so a shared session's next step counts from zero.
const budget = atom({ plugin: "step-budget", key: "budget" } as const, { calls: 0 } as Budget);

export const register: Register = (on) => {
  on("tool.call", async ($, e, next) => {
    if (isExempt(e.tool)) return next(e);

    // A shared session's executor writes the current step's limits to this file before each step.
    const stepFile = await $.env.get("PI_WORKFLOWS_STEP_FILE");
    if (stepFile !== undefined && stepFile !== "") {
      const limits = parseStepFile(await $.fs.read(stepFile).catch(() => ""));
      if (limits === undefined) {
        return {
          deny: "step-budget: the step's limits could not be read; the call was refused.",
        };
      }
      // A tool outside the step's list is refused without being counted.
      if (!isAllowedTool(e.tool, limits.allowedTools)) {
        const refused = decideStepCall(e.tool, limits, 0);
        return {
          deny: refused.allow ? "step-budget: the call was refused." : refused.deny,
        };
      }
      const { calls } = await update($, budget, (cur) => countCall(cur, limits.attemptId));
      const decision = decideStepCall(e.tool, limits, calls - 1);
      if (!decision.allow) return { deny: decision.deny };
      // The name carries the running count and the executor takes the highest, so a write that
      // fails is made good by the next one. Bookkeeping never stops the call.
      await $.fs.write(callMarkPath(stepFile, limits.attemptId, calls), "").catch(() => undefined);
      return next(e);
    }

    // A fresh session's step passes its budget in this variable. Without a valid one the mod does nothing.
    const max = parseBudget(await $.env.get("PI_WORKFLOWS_MAX_TOOL_CALLS"));
    if (max === undefined) return next(e);

    // Counted before the call runs, in one update, so a parallel batch cannot get past the budget.
    const { calls } = await update($, budget, (cur) => ({
      ...cur,
      calls: cur.calls + 1,
    }));
    const decision = decideCall(e.tool, calls - 1, max);
    if (!decision.allow) return { deny: decision.deny };

    return next(e);
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: "step-budget: its guard failed; the call was refused." },
  );
};
