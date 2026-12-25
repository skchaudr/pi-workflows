import path from "node:path";
import { CancelledError } from "../workflows/errors.js";
import type {
  AgentStepExecutor,
  AgentStepRequest,
  AgentStepSubmission,
  RemoteAgentTarget,
} from "../workflows/types.js";
import {
  AcpxSessionPool,
  AcpxStepExecutor,
  OperatorInbox,
  type AcpxStepExecutorOptions,
  type OperatorMessage,
} from "./acpx-executor.js";

/** Where a run keeps the acpx session records of its steps: inside the server's state, per run. */
export function acpxRunStateDir(serverStateDirectory: string, runId: string): string {
  return path.join(serverStateDirectory, "acpx", runId);
}

/** A step executor that also takes the step's operator messages (`step.message`). */
export interface AcpxRoutedExecutor extends AgentStepExecutor {
  runAgentStep(
    request: AgentStepRequest,
    signal: AbortSignal,
    inbox?: OperatorInbox,
  ): Promise<AgentStepSubmission>;
}

/**
 * Builds the executor for one step that names an agent. `close`, when present, ends what outlives
 * a step: the run's shared sessions.
 */
export type AcpxExecutorFactory = ((
  agent: string,
  model: string | undefined,
  remote?: RemoteAgentTarget,
) => AcpxRoutedExecutor) & { close?: () => Promise<void> };

/** An acpx executor whose cwd, state folder and process registry come from the run. */
export function acpxExecutorFactory(
  shared: Omit<AcpxStepExecutorOptions, "agent" | "model" | "remote">,
): AcpxExecutorFactory {
  // One pool for the run, so steps that name the same session reach the same Claude session.
  const sessions = shared.sessions ?? new AcpxSessionPool();
  const factory: AcpxExecutorFactory = (agent, model, remote) =>
    new AcpxStepExecutor({
      ...shared,
      sessions,
      agent,
      ...(model === undefined ? {} : { model }),
      ...(remote === undefined ? {} : { remote }),
    });
  factory.close = async () => await sessions.close();
  return factory;
}

/**
 * Sends a step that names an `agent` to an acpx executor and every other step to the run's own
 * executor, untouched. The capability flags are the run's own executor's: they describe the steps
 * without an agent, which are the only steps that reach it. The acpx executor enforces an agent
 * step's allowlist, and takes a Claude step's visible reply when it has assistant-message completion.
 *
 * `close()` cancels every running acpx step, which cancels its turn and leaves no agent process,
 * so a runner that is told to stop can end a run in the middle of an acpx step.
 */
export class AgentRoutingExecutor implements AgentStepExecutor {
  private readonly shutdown = new AbortController();
  private readonly running = new Set<Promise<unknown>>();
  /** The operator inbox of each acpx step running now. */
  private readonly inboxes = new Set<OperatorInbox>();

  readonly assistantMessageMode?: "visible" | "park" | "unsupported";
  readonly preservesActiveTimeBudget?: boolean;
  readonly enforcesToolAllowlist?: boolean;

  constructor(
    private readonly runExecutor: AgentStepExecutor,
    private readonly acpx: AcpxExecutorFactory,
  ) {
    const { assistantMessageMode, preservesActiveTimeBudget, enforcesToolAllowlist } = runExecutor;
    if (assistantMessageMode !== undefined) this.assistantMessageMode = assistantMessageMode;
    if (preservesActiveTimeBudget !== undefined) {
      this.preservesActiveTimeBudget = preservesActiveTimeBudget;
    }
    if (enforcesToolAllowlist !== undefined) this.enforcesToolAllowlist = enforcesToolAllowlist;
  }

  async runAgentStep(request: AgentStepRequest, signal: AbortSignal): Promise<AgentStepSubmission> {
    if (request.agent === undefined) return await this.runExecutor.runAgentStep(request, signal);
    const inbox = new OperatorInbox();
    const step = this.acpx(request.agent, request.model, request.remote).runAgentStep(
      request,
      AbortSignal.any([signal, this.shutdown.signal]),
      inbox,
    );
    this.running.add(step);
    this.inboxes.add(inbox);
    try {
      return await step;
    } finally {
      this.running.delete(step);
      this.inboxes.delete(inbox);
    }
  }

  /**
   * Hand an operator message to every acpx step running now; returns how many took it. Steps on
   * the run's own executor take no messages.
   */
  message(message: OperatorMessage): number {
    for (const inbox of this.inboxes) inbox.push(message);
    return this.inboxes.size;
  }

  /**
   * Cancel running acpx steps and wait until each has torn its agent down, then end the run's
   * shared sessions.
   */
  async close(): Promise<void> {
    this.shutdown.abort(new CancelledError("Workflow runner is shutting down"));
    await Promise.allSettled(this.running);
    await this.acpx.close?.();
  }
}
