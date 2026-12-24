import { access, appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "../workflows/errors.js";
import type { WorkflowStepRecord } from "../workflows/types.js";

/** Asks and answers are appended here. The file turns the shadow on; delete it to turn it off. */
export const JEV_SHADOW_LOG = "jev-shadow.jsonl";

const MODEL = "jev-preview";
const TIMEOUT_MS = 5_000;
const OUTPUT_CHARS = 6_000;
const TASK_CHARS = 2_000;

const QUESTIONS = {
  cause: {
    type: "choice",
    instructions:
      "An agent made the change described in `task` by editing `changed_files`. The check described in `check` then failed with `check_output`. What caused the failure?",
    criteria: {
      the_change:
        "The agent's change caused it. What failed uses, shows or tests the behaviour that was just changed, so the agent's own work has to be edited to make the check pass.",
      already_broken:
        "The project was already failing before the change. What failed belongs to a part of the project that the changed files do not touch, so it would fail the same way without the change.",
      the_check_itself:
        "The check went wrong, not the project. Its tool crashed, or its own script has a mistake in it, so the failure does not show that the change is wrong.",
      cannot_tell: "The output does not show enough to say which of the other three it was.",
    },
  },
};

export type StepObserver = {
  /** Steps a resumed run finished in an earlier runner process. */
  seed(steps: WorkflowStepRecord[]): void;
  finished(step: WorkflowStepRecord): void;
};

/**
 * Records what Jev thinks caused each failed check. It only writes to its log: no step waits for
 * it, no route reads it, and none of its errors reach the run.
 */
export class JevShadow implements StepObserver {
  private steps: WorkflowStepRecord[] = [];
  private readonly pending = new Set<Promise<void>>();

  private constructor(
    private readonly log: string,
    private readonly key: string,
    private readonly runId: string,
    private readonly workflowName: string,
  ) {}

  static async open(options: {
    stateDirectory: string;
    runId: string;
    workflowName: string;
    env?: NodeJS.ProcessEnv;
  }): Promise<JevShadow | undefined> {
    const env = options.env ?? process.env;
    const log = join(options.stateDirectory, JEV_SHADOW_LOG);
    let key: string | undefined;
    try {
      await access(log);
      key = env.TYPESAFE_API_KEY ?? env.JEV_API_KEY ?? (await keyFile(env.HOME));
    } catch {
      return undefined;
    }
    if (!key) return undefined;
    return new JevShadow(log, key, options.runId, options.workflowName);
  }

  seed(steps: WorkflowStepRecord[]): void {
    this.steps = [...steps];
  }

  finished(step: WorkflowStepRecord): void {
    const before = this.steps;
    this.steps = [...before, step];
    if (!isFailedCheck(step)) return;
    const job = this.judge(step, before).catch(() => undefined);
    this.pending.add(job);
    void job.finally(() => this.pending.delete(job));
  }

  /** Lets the last answer land before the runner exits; bounded by the request timeout. */
  async settle(): Promise<void> {
    await Promise.all(this.pending);
  }

  private async judge(step: WorkflowStepRecord, before: WorkflowStepRecord[]): Promise<void> {
    const state = failedCheckState(this.workflowName, step, before);
    const answer =
      state === undefined ? { skipped: "no agent step before it" } : await this.ask(state);
    const entry = {
      at: new Date().toISOString(),
      runId: this.runId,
      workflow: this.workflowName,
      nodeId: step.nodeId,
      attemptId: step.attemptId,
      ...answer,
      state,
    };
    await appendFile(this.log, JSON.stringify(entry) + "\n");
  }

  private async ask(state: unknown): Promise<Record<string, unknown>> {
    try {
      const response = await fetch("https://api.typesafe.ai/v1/systemone", {
        method: "POST",
        headers: { Authorization: `Bearer ${this.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model: MODEL, state, questions: QUESTIONS }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) return { error: `Jev answered ${response.status}` };
      const body = (await response.json()) as {
        model: string;
        answers: { cause: { choice: string; probabilities: Record<string, number> } };
      };
      const { choice, probabilities } = body.answers.cause;
      return { cause: choice, probabilities, model: body.model };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }
}

async function keyFile(home: string | undefined): Promise<string | undefined> {
  if (home === undefined) return undefined;
  return (await readFile(join(home, ".config/typesafe/key"), "utf8")).trim();
}

/** An action that failed, or that finished and reported a failure in its output. */
export function isFailedCheck(step: WorkflowStepRecord): boolean {
  if (step.nodeType !== "action") return false;
  if (step.outcome === "failed" || step.outcome === "timed_out") return true;
  const output = record(step.output);
  return (
    output.ok === false ||
    output.pass === false ||
    output.passed === false ||
    (typeof output.exitCode === "number" && output.exitCode !== 0) ||
    (Array.isArray(output.failures) && output.failures.length > 0)
  );
}

/** What Jev sees, or undefined when no agent has worked yet, so no change can be to blame. */
export function failedCheckState(
  workflowName: string,
  step: WorkflowStepRecord,
  before: WorkflowStepRecord[],
): Record<string, unknown> | undefined {
  const agent = before.findLast((item) => item.nodeType === "agent" && item.outcome === "ok");
  if (agent === undefined) return undefined;
  const command = [step.action?.command, ...(step.action?.args ?? [])].filter(Boolean).join(" ");
  return {
    task: clean(ownPrompt(agent.prompt ?? "")).slice(0, TASK_CHARS),
    changed_files: changedFiles(before),
    check: clean(
      `Step "${step.nodeId}" of the workflow "${workflowName}"${command ? `, which runs: ${command}` : ""}`,
    ).slice(0, TASK_CHARS),
    check_output: excerpt(clean(failureText(step))),
  };
}

/** The prompt the workflow wrote, without the engine's submission instructions after it. */
function ownPrompt(prompt: string): string {
  return prompt.split(/\n+(?:Workflow context for this run:|---\nWorkflow step contract)/)[0]!;
}

function changedFiles(steps: WorkflowStepRecord[]): string[] | string {
  for (const step of steps.toReversed()) {
    const output = record(step.output);
    for (const files of [output.changedFiles, output.files]) {
      if (Array.isArray(files) && files.length && files.every((file) => typeof file === "string")) {
        return files.slice(0, 100).map(clean);
      }
    }
  }
  return "not recorded";
}

function failureText(step: WorkflowStepRecord): string {
  if (step.error !== undefined) return step.error;
  const output = record(step.output);
  if (Array.isArray(output.failures) && output.failures.length) {
    return output.failures.map(text).join("\n\n");
  }
  const parts = [output.error, output.tail, output.stdout, output.stderr].filter(Boolean);
  return parts.length ? parts.map(text).join("\n\n") : text(step.output);
}

/** Long output keeps its failure lines and its end, where test runners print their totals. */
function excerpt(output: string): string {
  if (output.length <= OUTPUT_CHARS) return output;
  const failing = output
    .split("\n")
    .filter((line) => /\bFAIL(ED)?\b|\bpanicked\b|\w*Error:|\berror(\[|:)/.test(line));
  const half = OUTPUT_CHARS / 2;
  return `${[...new Set(failing)].join("\n").slice(0, half)}\n\n[cut]\n\n${output.slice(-half)}`;
}

/** Removes terminal colours, home folder names and anything shaped like a credential. */
function clean(value: string): string {
  return (
    value
      // oxlint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;]*m/g, "")
      .replace(/\/(Users|home)\/[^/\s"']+/g, "~")
      .replace(/\b(sk|ghp|gho|ghs|github_pat|xox[abprs]|AKIA)[-_A-Za-z0-9]{12,}/g, "[secret]")
      .replace(/(bearer\s+)[\w.~+/=-]{12,}/gi, "$1[secret]")
      .replace(/((?:key|token|secret|password)["']?\s*[=:]\s*["']?)[^\s"',]{8,}/gi, "$1[secret]")
  );
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}
