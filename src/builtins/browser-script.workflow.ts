import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "psychoscript";
import {
  action,
  agent,
  choice,
  compute,
  defineHumanChoices,
  defineWorkflow,
  humanDecision,
  humanDecisionEdge,
  manualEffect,
  textInput,
} from "../workflows/index.js";
import {
  DEFAULT_ALLOWED_HOSTS,
  createCdpBrowserDriver,
  executeBrowserSegment,
  validatePsychoscriptSource,
  type BrowserDriver,
  type CheckpointPromptData,
  type GateReply,
} from "./browser-runtime.js";

export type BrowserScriptInput = {
  task: string;
  script?: string | undefined;
  allowedHosts?: string[] | undefined;
  cdpUrl?: string | undefined;
  bindings?: Record<string, Json> | undefined;
  artifactDir?: string | undefined;
};

export const browserCheckpointChoices = defineHumanChoices({
  continue: choice({ label: "Continue — resume Psychoscript from snapshot" }),
  continue_with_note: choice({
    label: "Continue with input — pass a note or URL back to operator.checkpoint()",
    input: textInput({
      name: "note",
      prompt: "Value returned as { choice, note } to operator.checkpoint() in JS:",
      minLength: 1,
      maxLength: 2_000,
    }),
  }),
  stop: choice({ label: "Stop — keep snapshot and audit log" }),
});

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

export function normalizeBrowserScriptInput(raw: unknown): BrowserScriptInput {
  if (typeof raw === "string" && raw.trim()) {
    return {
      task: raw.trim(),
      allowedHosts: [...DEFAULT_ALLOWED_HOSTS],
      bindings: {},
    };
  }
  const obj = record(raw);
  const task =
    typeof obj.task === "string" && obj.task.trim() ? obj.task.trim() : "Browser workflow run";
  const script =
    typeof obj.script === "string" && obj.script.trim() ? obj.script.trim() : undefined;
  const allowedHosts = Array.isArray(obj.allowedHosts)
    ? obj.allowedHosts.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : [...DEFAULT_ALLOWED_HOSTS];
  const cdpUrl =
    typeof obj.cdpUrl === "string" && obj.cdpUrl.trim() ? obj.cdpUrl.trim() : undefined;
  const bindings =
    obj.bindings && typeof obj.bindings === "object" && !Array.isArray(obj.bindings)
      ? (obj.bindings as Record<string, Json>)
      : {};
  const artifactDir =
    typeof obj.artifactDir === "string" && obj.artifactDir.trim()
      ? obj.artifactDir.trim()
      : undefined;
  return { task, script, allowedHosts, cdpUrl, bindings, artifactDir };
}

export function extractGateReply(gateOutput: unknown): GateReply {
  const obj = record(gateOutput);
  const choiceId = typeof obj.choice === "string" ? obj.choice : "continue";
  const input = record(obj.input);
  const note = typeof input.note === "string" ? input.note.trim() : "";
  return { choice: choiceId, note };
}

export function validateSubmittedBrowserScript(value: unknown) {
  const obj = record(value);
  if (obj.route === "blocked") {
    if (typeof obj.reason !== "string" || !obj.reason.trim()) {
      throw new Error("Blocked route requires a non-empty reason.");
    }
    return { route: "blocked" as const, reason: obj.reason.trim() };
  }
  if (obj.route !== "ready" || typeof obj.script !== "string" || !obj.script.trim()) {
    throw new Error(
      'Submit {"route":"ready","script":"...","summary":"..."} or {"route":"blocked","reason":"..."}.',
    );
  }
  const check = validatePsychoscriptSource(obj.script);
  if (!check.ok) {
    throw new Error(
      `Psychoscript compile rejected script (${check.error.kind}): ${check.error.message}`,
    );
  }
  return {
    route: "ready" as const,
    script: obj.script,
    summary: typeof obj.summary === "string" ? obj.summary.trim() : "",
  };
}

const HOST_CONTRACT_PROMPT = `Write plain JavaScript (no TypeScript types, no export statements, no eval, no setTimeout, no callbacks passed to host calls) for the Psychoscript confined VM. Top-level await and top-level return are supported.

Host globals available inside the VM:
- config: plain JSON bindings passed in workflow input
- await browser.open(url) -> { url, title } (restricted to allowedHosts)
- await browser.snapshot(selector?) -> bounded DOM summary string
- await browser.inspect(selector) -> { exists, tagName, text, rawHref, href, value, className, styles }
- await browser.inspectAll(selector, limit?) -> Array<{ text, rawHref, href, className }>
- await browser.click(selector) -> { url, hash, title, headingText, targetInView }
- await browser.fill(selector, value) -> { filled }
- await browser.screenshot(name) -> { name, path }
- await operator.checkpoint({ title, summary, details }) -> suspends the VM to disk bytes, parks at a durable Pi humanDecision gate, and resumes on the next line returning { choice, note } with all local JS variables preserved in memory!`;

export type CreateBrowserWorkflowOptions = {
  driverFactory?: ((input: BrowserScriptInput) => Promise<BrowserDriver>) | undefined;
};

export function createBrowserScriptWorkflow(options: CreateBrowserWorkflowOptions = {}) {
  const makeDriver =
    options.driverFactory ??
    ((input: BrowserScriptInput) => createCdpBrowserDriver({ cdpHttpUrl: input.cdpUrl }));

  return defineWorkflow({
    name: "browser-script",
    title: ({ input }) => `Browser script: ${normalizeBrowserScriptInput(input).task}`,
    startAt: "route_entry",
    maxSteps: 32,
    input: normalizeBrowserScriptInput,
    nodes: {
      route_entry: compute({
        run: ({ input }) => {
          const normalized = normalizeBrowserScriptInput(input);
          if (!normalized.script) return { route: "author" };
          const compiled = validatePsychoscriptSource(normalized.script);
          if (!compiled.ok) {
            return {
              route: "invalid_script",
              reason: `${compiled.error.kind}: ${compiled.error.message}`,
            };
          }
          return { route: "execute", script: normalized.script };
        },
      }),
      author_script: agent({
        agent: "claude",
        allowedTools: ["Read", "Grep", "Glob"],
        timeoutMs: 10 * 60_000,
        statusDetail: "authoring multi-step Psychoscript browser program",
        prompt: ({ input }) => {
          const normalized = normalizeBrowserScriptInput(input);
          return `Author a multi-step Psychoscript browser program for this task:
Task: ${normalized.task}
Allowed hosts: ${JSON.stringify(normalized.allowedHosts)}
Config bindings: ${JSON.stringify(normalized.bindings)}

${HOST_CONTRACT_PROMPT}

Use operator.checkpoint({ title, summary, details }) whenever a step requires an environment switch, login/manual action, or operator confirmation before continuing.
Submit {"route":"ready","script":"<plain JS source>","summary":"<short summary>"} or {"route":"blocked","reason":"<why>"}.`;
        },
        expectedOutput: `{ "route": "ready" | "blocked", "script": "plain JS for psychoscript", "summary": "brief plan", "reason": "if blocked" }`,
        validate: validateSubmittedBrowserScript,
      }),
      run_segment: action({
        effect: manualEffect("psychoscript.browser-segment"),
        statusDetail: "running confined Psychoscript browser segment",
        run: async ({ input, outputs, state, signal, publishUpdate }) => {
          const normalized = normalizeBrowserScriptInput(input);
          const artifactDir =
            normalized.artifactDir ?? join(tmpdir(), `piw-browser-script-${state.runId}`);
          const prevSegment = record(outputs.run_segment);
          const isResume = prevSegment.route === "checkpoint";
          const nextStepIndex = isResume ? Number(prevSegment.stepIndex ?? 1) + 1 : 1;

          await publishUpdate({
            type: "progress",
            key: "segment",
            data: {
              schema: "pi-workflows.progress.v1",
              status: "running",
              label: isResume
                ? `Resuming Psychoscript segment #${nextStepIndex} from snapshot`
                : "Starting Psychoscript segment #1",
              completed: nextStepIndex - 1,
            },
          });

          const driver = await makeDriver(normalized);
          try {
            if (!isResume) {
              const authored = record(outputs.author_script);
              const script =
                normalized.script ?? (typeof authored.script === "string" ? authored.script : "");
              return await executeBrowserSegment({
                kind: "start",
                script,
                bindings: normalized.bindings,
                allowedHosts: normalized.allowedHosts,
                artifactDir,
                signal,
                driver,
              });
            }

            const prevCheckpoint = record(prevSegment.checkpoint) as CheckpointPromptData;
            return await executeBrowserSegment({
              kind: "resume",
              stepIndex: nextStepIndex,
              snapshotPath: String(prevSegment.snapshotPath),
              resumedCheckpointId: String(prevCheckpoint.checkpointId),
              gateReply: extractGateReply(outputs.operator_gate),
              bindings: normalized.bindings,
              allowedHosts: normalized.allowedHosts,
              artifactDir,
              signal,
              driver,
            });
          } finally {
            await driver.close();
          }
        },
      }),
      operator_gate: humanDecision({
        audience: "operator",
        choices: browserCheckpointChoices,
        request: ({ outputs }) => {
          const seg = record(outputs.run_segment);
          const cp = record(seg.checkpoint);
          const stepIndex = Number(seg.stepIndex ?? 1);
          const title =
            typeof cp.title === "string" && cp.title
              ? cp.title
              : `Browser checkpoint #${stepIndex}`;
          const summary =
            typeof cp.summary === "string" && cp.summary
              ? cp.summary
              : "Psychoscript VM is suspended on disk. Continue when ready.";
          const details = typeof cp.details === "string" ? cp.details : "";
          return {
            title,
            subject: {
              stepIndex,
              checkpointId: cp.checkpointId ?? null,
              snapshotSha256: seg.snapshotSha256 ?? null,
              snapshotBytes: seg.snapshotBytes ?? null,
              auditLogPath: seg.auditLogPath ?? null,
            },
            presentation: {
              schema: "pi-workflows.decision-presentation.v1",
              summary,
              blocks: [
                ...(details ? [{ kind: "preformatted" as const, text: details }] : []),
                {
                  kind: "fields" as const,
                  items: [
                    { label: "Segment", value: `#${stepIndex}` },
                    { label: "Snapshot bytes", value: String(seg.snapshotBytes ?? 0) },
                    { label: "Audit log", value: String(seg.auditLogPath ?? "") },
                  ],
                },
              ],
            },
          };
        },
      }),
      finish: compute({
        run: ({ outputs }) => {
          const seg = record(outputs.run_segment);
          return {
            status: "completed",
            segmentsExecuted: Number(seg.stepIndex ?? 1),
            output: seg.output ?? null,
            auditLogPath: seg.auditLogPath ?? null,
          };
        },
      }),
      stopped_node: compute({
        run: ({ outputs }) => {
          const seg = record(outputs.run_segment);
          return {
            status: "stopped",
            atSegment: Number(seg.stepIndex ?? 1),
            snapshotPath: seg.snapshotPath ?? null,
            snapshotSha256: seg.snapshotSha256 ?? null,
            auditLogPath: seg.auditLogPath ?? null,
          };
        },
      }),
      blocked_node: compute({
        run: ({ outputs }) => {
          const entry = record(outputs.route_entry);
          const authored = record(outputs.author_script);
          const seg = record(outputs.run_segment);
          return {
            status: "blocked",
            reason: entry.reason ?? authored.reason ?? seg.error ?? "Execution failed",
            auditLogPath: seg.auditLogPath ?? null,
          };
        },
      }),
    },
    edges: [
      {
        from: "route_entry",
        switch: {
          on: "$.route",
          cases: {
            execute: "run_segment",
            author: "author_script",
            invalid_script: "blocked_node",
          },
        },
      },
      {
        from: "author_script",
        switch: {
          on: "$.route",
          cases: {
            ready: "run_segment",
            blocked: "blocked_node",
          },
        },
      },
      {
        from: "run_segment",
        switch: {
          on: "$.route",
          cases: {
            checkpoint: "operator_gate",
            completed: "finish",
            failed: "blocked_node",
          },
        },
      },
      humanDecisionEdge({
        from: "operator_gate",
        choices: browserCheckpointChoices,
        cases: {
          continue: "run_segment",
          continue_with_note: "run_segment",
          stop: "stopped_node",
        },
      }),
    ],
  });
}

export const browserScriptWorkflow = createBrowserScriptWorkflow();
export default browserScriptWorkflow;
