export type Budget = {
  /** Counted calls of the step `attemptId` (a shared session's step; a fresh session has one step). */
  calls: number;
  attemptId?: string;
};

declare module "claude-code" {
  interface PluginState {
    "step-budget": { budget: Budget };
  }
}
