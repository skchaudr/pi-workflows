// Add live mid-workflow operator messaging (step.message) and fix the pause/resume race in pi-workflows.
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import {
  action,
  agent,
  defineWorkflow,
  idempotentEffect,
  manualEffect,
  type WorkflowNodeContext,
} from "@osolmaz/pi-workflows";

/**
 *   prefetch        local Gortex graph briefing on pi-workflows (0 tokens, fails fast if daemon is down)
 *   implement       Opus implements step.message + pause/resume race fix + 2 focused tests directly (no Sonnet handoffs)
 *   build_and_test  typecheck + build (ONLY build failure blocks -> implement); focused tests run non-blocking as notes for Opus
 *   review          fresh Opus inspects diff + test notes + verifies live CLI delivery against an isolated temp server
 *   land            commit src/ test/ docs/ and push origin/main (throws on error)
 */

type Dict = Record<string, unknown>;
type Ctx = WorkflowNodeContext;

const TASK =
  "Add step.message mid-workflow operator messaging across protocol, server, ChildRunnerSupervisor, workflow-runner-entry, AgentRoutingExecutor, AcpxStep, CLI; fix run.resume during pause race in server.ts";

const isRecord = (v: unknown): v is Dict => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const fail = (message: string): never => {
  throw new Error(message);
};

function runSync(command: string, args: string[]) {
  const r = spawnSync(command, args, {
    cwd: process.cwd(),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return { ok: r.status === 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status };
}

function runAsync(command: string, args: string[], signal: AbortSignal) {
  return new Promise<{ ok: boolean; out: string }>((resolve) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      signal,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const take = (chunk: Buffer) => {
      out = (out + chunk.toString()).slice(-1_000_000);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (err) => resolve({ ok: false, out: `${out}\n${String(err)}` }));
    child.on("close", (code) => resolve({ ok: code === 0, out }));
  });
}

function gitOk(args: string[]) {
  const r = runSync("git", args);
  if (!r.ok) fail(`git ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

const lastOf = (ctx: Ctx, ...ids: string[]) =>
  (ctx.state.steps as { nodeId: string }[])
    .map((s) => s.nodeId)
    .filter((id) => ids.includes(id))
    .at(-1);

export default defineWorkflow({
  source: import.meta.url,
  name: "step-message",
  title: "PIW · live step.message + pause/resume race fix",
  startAt: "prefetch",
  maxSteps: 40,
  nodes: {
    prefetch: action({
      effect: idempotentEffect("step-message.prefetch"),
      statusDetail: "Query live Gortex graph",
      timeoutMs: 2 * 60_000,
      run: () => {
        const cwd = process.cwd();
        const dirty = runSync("git", ["status", "--porcelain", "--", "src", "test", "docs"]);
        if (!dirty.ok) fail(`git status failed: ${dirty.stderr}`);
        if (dirty.stdout.trim() !== "") {
          fail(`working tree has uncommitted changes in src/test/docs:\n${dirty.stdout.trim()}`);
        }
        const ctxRes = runSync("gortex", [
          "--no-progress",
          "--loading-wait",
          "15s",
          "context",
          "-t",
          TASK,
          "--index",
          cwd,
          "-n",
          "14",
          "--token-budget",
          "4500",
        ]);
        if (!ctxRes.ok) {
          fail(
            `Gortex daemon is not ready for ${cwd}. Fix with: gortex daemon start --detach && gortex track ${cwd}\n${ctxRes.stderr.trim()}`,
          );
        }
        return { briefing: ctxRes.stdout.slice(0, 24_000), baseHead: gitOk(["rev-parse", "HEAD"]) };
      },
    }),

    implement: agent({
      agent: "claude",
      model: "opus",
      session: "work",
      allowedTools: [
        "Read",
        "Edit",
        "Write",
        "Bash(gortex:*)",
        "Bash(npm run typecheck:*)",
        "Bash(npm run build:*)",
        "Bash(npx vitest:*)",
        "Bash(git diff:*)",
        "Bash(git status:*)",
      ],
      timeoutMs: null,
      prompt: (ctx) => {
        const prev = lastOf(ctx, "build_and_test", "review");
        if (prev === "build_and_test") {
          const out = ctx.outputs.build_and_test as { buildError?: string };
          return [
            "The TypeScript typecheck/build failed. Fix every compile error cleanly, verify with `npm run typecheck` and `npm run build` (as separate commands), and submit.",
            "",
            "# Build error",
            String(out.buildError ?? ""),
          ].join("\n");
        }
        if (prev === "review") {
          const rev = ctx.outputs.review as { fixes?: string[]; notes?: string[] };
          return [
            "A fresh Opus reviewer found issues in your implementation or live test. Fix all listed blockers, verify with `npm run typecheck` and `npm run build` (as separate commands), and submit.",
            "",
            "# Blockers to fix",
            ...(rev.fixes ?? []).map((f) => `- ${f}`),
            ...(rev.notes?.length ? ["", "# Reviewer notes", ...rev.notes.map((n) => `- ${n}`)] : []),
          ].join("\n");
        }
        const pre = ctx.outputs.prefetch as { briefing: string };
        return [
          "Implement two focused capabilities in `pi-workflows` (respecting all repository dependency boundaries in `slophammer.yml` and alpha in-place contract rules in `AGENTS.md`).",
          "",
          "# 1. Live mid-workflow operator messaging (`step.message`)",
          "- Add `\"step.message\"` to `CLIENT_OPERATIONS` in `src/client/protocol.ts` and expose it on `WorkflowClient` (`src/client/client.ts`). Payload: `{ text: string, mode?: \"interrupt\" | \"queue\" }` (default `\"interrupt\"`).",
          "- Add `{ kind: \"operator_message\", text: string }` to `StepActivityBody` (`src/state/step-activity.ts`) so viewers (`grok acpx`, `pi-workflows view`) render operator messages inline in live step activity.",
          "- Add a server-to-runner push frame (`schema: \"pi-workflows.runner-push.v1\"`, `kind: \"step.message\"`, `messageId`, `text`, `mode`) in `src/server/workflow-runner-protocol.ts`, a `push(...)` method on `ChildRunnerSupervisor` and `WorkflowRunnerSupervisor` writing serialized frames to `child.stdin`, and incoming push frame handling in `StdioRunnerTransport` (`src/server/workflow-runner-entry.ts`).",
          "- Wire `AgentRoutingExecutor` (`src/server/agent-routing-executor.ts`) and `AcpxStep` (`src/server/acpx-executor.ts`):",
          "  - Remember ACP has no native mid-turn steer (`acpx` queues `\"steer\"` behind an active turn).",
          "  - In `interrupt` mode (default): when an `AcpxStep` turn is in flight, emit `{ kind: \"operator_message\", text }` via `onActivity`, cancel the current in-flight turn WITHOUT closing the ACPX session handle, do NOT throw the cancelled-turn error and do NOT increment `MAX_SUBMISSION_REMINDERS`, and immediately start the next turn on the same live handle with the operator message (instructing the agent to incorporate the operator message and continue completing the step).",
          "  - In `queue` mode: queue the message and deliver it as the next turn right after the current turn finishes (or immediately if between turns).",
          "  - Works for both structured-submission steps and `assistantMessage()` steps.",
          "- Handle `\"step.message\"` in `src/server/server.ts`: reject cleanly if the run does not exist or has no active runner/live agent step; otherwise push to the active runner and return `{ outcome: \"accepted\", receipt: { runId, delivered: true, mode, ... } }`.",
          "- Add CLI command `pi-workflows message <runId> <text> [--queue] [--json]` in `src/viewer/cli.ts` / `src/viewer/run-command.ts` (and print it in `--help`).",
          "- Document `step.message` / `pi-workflows message` concisely in `docs/WORKFLOWS.md`.",
          "",
          "# 2. Fix `run.resume` during `pause` shutdown race (`src/server/server.ts`)",
          "- Today, if `run.pause` marks an active run `control = \"pause\"` and starts stopping the runner, a `run.resume` arriving before the runner finishes exiting hits `if (this.activeRuns.has(runId)) return adopted (alreadyRunning: true)` and never clears the pause — leaving the run stuck paused once the runner exits.",
          "- Fix it cleanly: when `run.resume` arrives while `active.control === \"pause\"`, record that a resume was requested (`resumeAfterPause`), clear the durable pause / re-queue as soon as the stopping runner finishes cleanup, and call `claimOne()` so the run actually resumes.",
          "",
          "# 3. Two focused behavioral tests (`test/step-message.test.ts`)",
          "- Test 1: Sending an `interrupt` operator message to a fake `AcpxStep` mid-turn cancels the in-flight turn, keeps the same session handle, delivers the message on the next turn without counting as a reminder, emits `operator_message` activity, and completes when the agent submits.",
          "- Test 2: Sending `run.resume` while an active run is in `control = \"pause\"` shutdown actually resumes the run once the stopping runner exits instead of staying parked/paused.",
          "",
          "# Pre-fetched Gortex context (you also have `gortex` CLI via Bash(gortex:*) + Read)",
          pre.briefing,
          "",
          "Run `npm run typecheck` and `npm run build` (as separate commands) before submitting. Do not run `git commit` or `git push`.",
        ].join("\n");
      },
      expectedOutput: '{ "summary": "concise summary of changes made", "files": ["src/..."] }',
      validate: (o) => {
        if (!isRecord(o) || !nonEmpty(o.summary) || !Array.isArray(o.files) || o.files.length === 0) {
          fail("submit { summary, files } with at least one changed file");
        }
        const status = runSync("git", ["status", "--porcelain", "--", "src", "test", "docs"]);
        if (!status.ok || status.stdout.trim() === "") {
          fail("no edits found under src/, test/, or docs/; make the changes before submitting");
        }
        return { summary: o.summary.trim(), files: o.files.map(String) };
      },
    }),

    build_and_test: action({
      effect: idempotentEffect("step-message.build-and-test"),
      statusDetail: "Build (blocking) + focused tests (notes for review)",
      timeoutMs: 10 * 60_000,
      run: async (ctx) => {
        const tc = await runAsync("npm", ["run", "typecheck"], ctx.signal);
        if (!tc.ok) {
          return { route: "implement", buildError: `npm run typecheck failed:\n${tc.out.slice(-12_000)}`, testNotes: "" };
        }
        const bd = await runAsync("npm", ["run", "build"], ctx.signal);
        if (!bd.ok) {
          return { route: "implement", buildError: `npm run build failed:\n${bd.out.slice(-12_000)}`, testNotes: "" };
        }
        // Tests are NON-BLOCKING: run them and pass the result to Opus review as notes.
        const t = await runAsync("npx", ["vitest", "run", "test/step-message.test.ts"], ctx.signal);
        const testNotes = `${t.ok ? "PASSED" : "FAILED"}: npx vitest run test/step-message.test.ts\n${t.out.slice(-12_000)}`;
        return { route: "review", buildError: "", testNotes };
      },
    }),

    review: agent({
      agent: "claude",
      model: "opus",
      allowedTools: [
        "Read",
        "Bash(git diff:*)",
        "Bash(git status:*)",
        "Bash(gortex:*)",
        "Bash(npx vitest:*)",
        "Bash(node dist/viewer/cli.js:*)",
        "Bash(env:*)",
        "Bash(mktemp:*)",
        "Bash(rm -rf /tmp/piw-msg-review-*)",
      ],
      timeoutMs: 25 * 60_000,
      prompt: (ctx) => {
        const bt = ctx.outputs.build_and_test as { testNotes: string };
        const impl = ctx.outputs.implement as { summary: string };
        return [
          "Independently review the `step.message` and pause/resume race fix in `pi-workflows`. Do NOT edit repository files.",
          "",
          "# What implementer reported",
          impl.summary,
          "",
          "# Non-blocking test notes from build_and_test (YOU decide whether any failure actually matters)",
          bt.testNotes,
          "",
          "# What to verify",
          "1. Read `git diff` across `src/` and `test/step-message.test.ts`. Check dependency boundaries (`src/workflows` must never import `src/server` or `src/viewer`), and confirm `run.resume` during `pause` shutdown clears pause and re-claims the run.",
          "2. Verify end-to-end execution safely without ever touching `~/.pi/agent/workflows` or the user's running main workflow server: run `npx vitest run test/step-message.test.ts`, and if running `node dist/viewer/cli.js` against a temp server, isolate it with `mktemp -d /tmp/piw-msg-review-XXXXXX` and `env HOME=<tmp>` (remember to stop any temp server and `rm -rf /tmp/piw-msg-review-*` afterward).",
          "",
          "# Ship bar (do NOT chase zero bugs)",
          "- Put ONLY broken core behavior in `fixes`: `step.message` fails to deliver to a running step, `run.resume` during `pause` stays stuck paused, a crash, or a `slophammer.yml` layer-boundary violation.",
          "- Minor edge cases, polish, style, or non-critical test quirks go in `notes` and MUST NOT block shipping (`ok: true`).",
          ...((ctx.state.steps as { nodeId: string }[]).some((s) => s.nodeId === "review")
            ? ["- This is the final review after one fix round: ship with `ok: true` and list any non-critical leftovers in `notes`, or set `ok: false` only if core behavior is still broken (which stops cleanly without looping again)."]
            : []),
        ].join("\n");
      },
      expectedOutput: '{ "ok": true, "liveEvidence": "what you ran and observed", "fixes": [], "notes": [] }',
      validate: (o, ctx) => {
        if (!isRecord(o) || typeof o.ok !== "boolean" || !nonEmpty(o.liveEvidence) || !Array.isArray(o.fixes)) {
          fail("submit { ok, liveEvidence, fixes, notes }");
        }
        const fixes = o.fixes.map(String).filter((s) => s.trim() !== "");
        if (o.ok && fixes.length > 0) fail("ok cannot be true when fixes is non-empty");
        if (!o.ok && fixes.length === 0) fail("provide at least one concrete blocker in fixes when ok is false");
        const priorReviews = (ctx.state.steps as { nodeId: string }[]).filter((s) => s.nodeId === "review").length;
        const route = o.ok ? "land" : priorReviews >= 1 ? "stopped" : "implement";
        return {
          route,
          ok: o.ok,
          liveEvidence: o.liveEvidence.trim(),
          fixes,
          notes: Array.isArray(o.notes) ? o.notes.map(String) : [],
        };
      },
    }),

    stopped: action({
      effect: idempotentEffect("step-message.stopped"),
      statusDetail: "Stopped after final review blocker",
      run: (ctx) => ({ stopped: true, review: ctx.outputs.review }),
    }),

    land: action({
      effect: manualEffect("git.commit-push"),
      statusDetail: "Commit and push to origin/main",
      timeoutMs: 5 * 60_000,
      run: () => {
        gitOk(["add", "-A", "--", "src", "test", "docs"]);
        const staged = gitOk(["diff", "--cached", "--name-only"]);
        if (!staged) fail("nothing staged to commit under src/, test/, docs/");
        gitOk([
          "commit",
          "-m",
          "feat(server): add live step.message steering and fix pause/resume race",
          "-m",
          "Built and verified by the step-message workflow (Opus + Gortex).\n\nCo-Authored-By: claude-code opus",
        ]);
        gitOk(["pull", "--rebase", "--autostash", "origin", "main"]);
        gitOk(["push", "origin", "HEAD:main"]);
        const commit = gitOk(["rev-parse", "HEAD"]);
        return { commit, files: staged.split("\n").filter(Boolean), cwd: path.basename(process.cwd()) };
      },
    }),
  },
  edges: [
    { from: "prefetch", to: "implement" },
    { from: "implement", to: "build_and_test" },
    { from: "build_and_test", switch: { on: "$.route", cases: { implement: "implement", review: "review" } } },
    { from: "review", switch: { on: "$.route", cases: { implement: "implement", land: "land", stopped: "stopped" } } },
  ],
});
