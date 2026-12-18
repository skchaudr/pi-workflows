export type Budget = { calls: number };

declare module "claude-code" {
  interface PluginState {
    "step-budget": { budget: Budget };
  }
}
