// @workflow-input repo text Absolute path to a dedicated Aqua Stone checkout with dependencies installed.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  action,
  agent,
  compute,
  defineWorkflow,
  idempotentEffect,
  manualEffect,
  shell,
} from "@osolmaz/pi-workflows";

const base = "f1a7f6380b0c64e4fe19cd4ef9a152a185a47bb6";
const branch = "feat/estimator-rework";
const component = "src/components/ProjectEstimator.tsx";
const tests = "src/components/ProjectEstimator.test.tsx";
const copy = "src/data/estimatorCopy.ts";
const files = [
  "docs/specs/2026-12-18-estimator-rework.md",
  "docs/specs/2026-12-18-estimator-rework-mockup.html",
  component,
  tests,
  "src/data/estimatorPricing.ts",
  "src/data/projects.ts",
  "src/lib/maintenancePricing.ts",
  "src/data/maintenance.ts",
];
type Packet = { repo: string; sources: Record<string, string> };
type Change = { component: string; tests: string; copy: string };

type Pair = [string, string];
type Review = { defects: { pair: string; issue: string }[]; findings: string[] };
type Evidence = { pairs: Pair[]; motion: { pairs: Pair[]; defects: string[]; passes: unknown[] } };
type Assessment = { issues: string[]; pairs: Pair[]; recheck: string };
const pairName = ([path]: Pair) => basename(path, "-reference.png");

const execute = promisify(execFile);
async function command(cwd: string, signal: AbortSignal, bin: string, ...args: string[]) {
  const { stdout } = await execute(bin, args, { cwd, signal, maxBuffer: Infinity });
  return stdout;
}

const driver = fileURLToPath(new URL("./estimator-browser.mjs", import.meta.url));
async function browser(repo: string, signal: AbortSignal, runId: string, url = "", recheck = "") {
  const dir = resolve(
    "node_modules/.cache/spec-to-preview",
    runId,
    url ? "preview" : recheck || "local",
  );
  return JSON.parse(await command(repo, signal, process.execPath, driver, dir, url, recheck));
}

const ref = "refs/heads/" + branch;
async function remoteHead(repo: string, signal: AbortSignal) {
  return (await command(repo, signal, "git", "ls-remote", "--heads", "origin", ref))
    .split("\t")[0]
    ?.trim();
}

async function deploymentStatus(repo: string, signal: AbortSignal, sha: string) {
  const api = async (path: string) =>
    JSON.parse(
      await command(
        repo,
        signal,
        "gh",
        "api",
        "repos/skchaudr/aqua-stone-studio/deployments" + path,
      ),
    );
  const [deployment] = await api("?sha=" + sha + "&environment=Preview");
  if (!deployment) return null;
  const [status] = await api("/" + deployment.id + "/statuses");
  return status ?? { state: "pending" };
}

async function push(repo: string, signal: AbortSignal, sha: string) {
  const before = await remoteHead(repo, signal);
  if (before === sha) return;
  for (let attempt = 0; ; attempt++) {
    try {
      await command(repo, signal, "git", "push", "origin", sha + ":" + ref);
      return;
    } catch (error) {
      signal.throwIfAborted();
      const head = await remoteHead(repo, signal);
      if (head === sha) return;
      const deployment = await deploymentStatus(repo, signal, sha);
      if (attempt || head !== before || deployment) {
        throw Error(
          `Push ${sha}: ${branch} at ${head || "absent"}, preview ${deployment?.state ?? "absent"}. ${error}`,
        );
      }
    }
  }
}

// Returns the preview URL, or the reason there is none. A failed or missing preview is reported
// in the result; it never fails the run (only a failed push does).
const previewDeadlineMs = 15 * 60_000;
async function previewUrl(
  repo: string,
  signal: AbortSignal,
  sha: string,
): Promise<{ url: string } | { error: string }> {
  const deadline = Date.now() + previewDeadlineMs;
  let last = "no deployment yet";
  for (;;) {
    try {
      const status = await deploymentStatus(repo, signal, sha);
      if (status?.state === "success" && status.environment_url)
        return { url: status.environment_url as string };
      last = status ? status.state + " " + (status.description ?? "") : "no deployment yet";
      if (["error", "failure", "inactive"].includes(status?.state))
        return { error: `Vercel preview for ${sha}: ${last}` };
    } catch (error) {
      signal.throwIfAborted();
      last = "lookup failed: " + String(error);
    }
    if (Date.now() > deadline)
      return { error: `No Vercel preview for ${sha} after 15 minutes. Last status: ${last}` };
    await sleep(5000, undefined, { signal });
  }
}

export default defineWorkflow({
  name: "spec-to-preview",
  title: "Aqua Stone · estimator preview",
  startAt: "prepare",
  nodes: {
    prepare: compute({
      run: async ({ input, signal }) => {
        const { repo } = input as { repo: string };
        const sources = Object.fromEntries(
          await Promise.all(
            files.map(async (file) => [
              file,
              await command(repo, signal, "git", "show", base + ":" + file),
            ]),
          ),
        );
        return { repo, sources };
      },
    }),
    generate: agent({
      agent: "claude",
      model: "claude-fable-5-2",
      timeoutMs: null,
      allowedTools: [],
      prompt: ({ outputs }) =>
        [
          "Implement the estimator spec and its tests from these sources. The approved mockup wins for presentation. Omit demo controls. Preserve review mode, real contact submission, maintenance pricing and prefill.",
          "Submit complete source files as plain strings. Put ProjectEstimator.tsx in component, ProjectEstimator.test.tsx in tests and estimatorCopy.ts in copy. Only call workflow submit.",
          "Playwright contract: data-estimator on the scrolling modal, data-range around the price including any per year suffix, data-gallery around all three project photos and both links below, data-card on each alternative. Match the mockup's data-type, data-size, data-budget, data-mf, data-freq, data-fit and data-act (next, restart, book) buttons. Keep contact placeholders. Show the same result and Start over in review mode, omitting the lead form and booking.",
          ...Object.entries((outputs.prepare as Packet).sources).map(
            ([file, source]) => file + "\n" + source,
          ),
        ].join("\n\n"),
      expectedOutput: '{"component":"...","tests":"...","copy":"..."}',
    }),
    apply: action({
      effect: manualEffect("estimator.apply"),
      run: async ({ outputs, signal }) => {
        const { repo } = outputs.prepare as Packet;
        const change = (outputs.repair ?? outputs.generate) as Change;
        const updates = [
          [component, change.component],
          [tests, change.tests],
          [copy, change.copy],
        ] as const;
        if (!outputs.repair) await command(repo, signal, "git", "switch", "-c", branch, base);
        const written = [];
        for (const [file, source] of updates) {
          if (source === undefined) continue;
          await writeFile(join(repo, file), source, { signal });
          written.push(file);
        }
        return { branch, files: written };
      },
    }),
    check: action({
      effect: idempotentEffect("estimator.check"),
      timeoutMs: null,
      run: async ({ outputs, signal }) => {
        const { repo } = outputs.prepare as Packet;
        const testsOnly =
          outputs.repair &&
          (outputs.apply as { files: string[] }).files.every((file) => file === tests);
        const previous = outputs.check as { buildPassed: boolean } | undefined;
        const jobs = [
          // Only the estimator's tests gate the run; unrelated suite failures must not block it.
          ["npx", "vitest", "run", tests],
          ["npm", "run", "lint"],
          ...(testsOnly && previous?.buildPassed ? [] : [["npm", "run", "build"]]),
        ];
        // One at a time: concurrent lint read the build's temporary vite config and crashed (run 2).
        const results: PromiseSettledResult<string>[] = [];
        for (const [bin, ...args] of jobs) {
          results.push(
            await command(repo, signal, bin!, ...args).then(
              (value) => ({ status: "fulfilled", value }) as const,
              (reason) => ({ status: "rejected", reason }) as const,
            ),
          );
        }
        signal.throwIfAborted();
        const failures = results.flatMap((result) =>
          result.status === "rejected"
            ? [String(result.reason) + "\n" + (result.reason.stdout ?? "")]
            : [],
        );
        return {
          failures,
          buildPassed: results[2]?.status !== "rejected",
          route: failures.length ? "assess" : "browser",
        };
      },
    }),
    browser: action({
      effect: idempotentEffect("estimator.browser"),
      run: ({ outputs, state, signal }) =>
        browser(
          (outputs.prepare as Packet).repo,
          signal,
          state.runId,
          "",
          (outputs.assess as Assessment | undefined)?.recheck,
        ),
    }),
    visual_review: agent({
      agent: "claude",
      model: "sonnet",
      timeoutMs: null,
      allowedTools: ["Read"],
      prompt: ({ outputs }) => {
        const { pairs, motion } = outputs.browser as Evidence;
        const prior = outputs.assess as Assessment | undefined;
        const corrected = prior?.pairs.map(pairName) ?? [];
        const all = [...pairs, ...motion.pairs];
        const focus = all.filter((pair) => corrected.includes(pairName(pair)));
        return [
          "Read each reference and implementation PNG pair below. Judge layout, typography, imagery, contrast, stacking, clipping and selection. For hover compare zoom and button lift. For each tap compare the single blue ring at mid-ripple, then the fade into the next step. Check reduced-motion observations for absent ripple and fade.",
          "Report only concrete spec violations in defects, naming the pair without the -reference.png suffix. Put incidental observations and unreadable pairs in findings. Empty defects means the reviewed views pass.",
          JSON.stringify({
            pairs: focus.length ? focus : all,
            motion: motion.passes,
            prior: prior?.issues,
          }),
        ].join("\n");
      },
      expectedOutput: '{"defects":[{"pair":"390-type-ripple","issue":"..."}],"findings":[]}',
    }),
    assess: compute({
      run: ({ outputs, results }) => {
        const { failures } = outputs.check as { failures: string[] };
        const browserFailed = ["failed", "timed_out"].includes(results.browser?.outcome ?? "");
        if (failures.length || browserFailed) {
          const issues = failures.length
            ? failures
            : [results.browser!.error ?? "Browser check failed"];
          // After the one repair, always land the preview and report what is still wrong.
          if (outputs.repair) return { route: "land", issues };
          return { route: "repair", issues, pairs: [], recheck: "recheck" };
        }
        // A failed review is advisory: judge on the motion evidence alone.
        const review = (outputs.visual_review as Review | undefined) ?? {
          defects: [],
          findings: [],
        };
        const { pairs, motion } = outputs.browser as Evidence;
        const issues = [...motion.defects, ...review.defects.map((d) => d.pair + ": " + d.issue)];
        if (!issues.length) return { route: "land" };
        // Visual review is advisory: after the one repair, land anyway and report what remains.
        if (outputs.repair) return { route: "land", issues };
        const affected = (pair: Pair) => review.defects.some((d) => d.pair === pairName(pair));
        const motionIssues = motion.defects.length || motion.pairs.some(affected);
        const staticIssues = pairs.some(affected);
        const recheck =
          motionIssues && !staticIssues
            ? "motion"
            : staticIssues && !motionIssues
              ? "static"
              : "recheck";
        return {
          route: "repair",
          issues,
          pairs: [...pairs, ...motion.pairs].filter(affected),
          recheck,
        };
      },
    }),
    repair: agent({
      agent: "claude",
      model: "claude-fable-5-2",
      timeoutMs: null,
      allowedTools: ["Read"],
      prompt: ({ outputs }) => {
        const { sources } = outputs.prepare as Packet;
        const change = outputs.generate as Change;
        return [
          "Repair only the reported defects. Inspect the relevant PNG pairs with Read. Preserve passing work. Submit only changed files as complete strings using component, tests and copy.",
          JSON.stringify(outputs.assess),
          ...Object.entries({
            ...sources,
            [component]: change.component,
            [tests]: change.tests,
            [copy]: change.copy,
          }).map(([file, source]) => file + "\n" + source),
        ].join("\n\n");
      },
      expectedOutput: '{"component":"...","tests":"...","copy":"..."}',
    }),
    land: shell({
      effect: manualEffect("estimator.land"),
      exec: ({ outputs }) => {
        return {
          cwd: (outputs.prepare as Packet).repo,
          command: "sh",
          args: [
            "-ec",
            [
              'git add -- "$@"',
              'git commit -m "feat(estimator): show project examples and options within budget" -m "Co-authored-by: pi-workflows fable-5.2" -- "$@" >&2',
              "git rev-parse HEAD",
            ].join("\n"),
            "land",
            component,
            tests,
            copy,
          ],
        };
      },
      parse: ({ stdout }) => ({ branch, sha: stdout.trim() }),
    }),
    push: action({
      effect: idempotentEffect("estimator.push"),
      run: async ({ outputs, signal }) => {
        const { sha } = outputs.land as { sha: string };
        await push((outputs.prepare as Packet).repo, signal, sha);
        return { branch, sha };
      },
    }),
    preview: action({
      effect: idempotentEffect("estimator.preview"),
      timeoutMs: null,
      run: async ({ outputs, results, state, signal }) => {
        const { repo } = outputs.prepare as Packet;
        const { sha } = outputs.land as { sha: string };
        const preview = await previewUrl(repo, signal, sha);
        const url = "url" in preview ? preview.url : undefined;
        // The preview already exists here: report a failed preview check, do not fail the run.
        const checks = url
          ? await browser(repo, signal, state.runId, url).catch((error: Error) => ({
              failed: error.message,
            }))
          : { skipped: "no preview" };
        // PIW rejects undefined fields (run 3 crashed here), so round-trip through JSON to drop them.
        const result = {
          url: url ? url + "/?estimate" : undefined,
          previewError: "error" in preview ? preview.error : undefined,
          branch,
          sha,
          checks,
          visualReview: outputs.visual_review ?? { failed: results.visual_review?.error },
          repairError: results.repair?.outcome === "failed" ? results.repair.error : undefined,
          remainingIssues: (outputs.assess as { issues?: string[] } | undefined)?.issues ?? [],
          elapsedMs: Date.now() - Date.parse(state.startedAt),
          agentSteps: state.steps.filter((step) => step.nodeType === "agent").length,
        };
        return JSON.parse(JSON.stringify(result));
      },
    }),
  },
  edges: [
    { from: "prepare", to: "generate" },
    { from: "generate", to: "apply" },
    { from: "apply", to: "check" },
    { from: "check", switch: { on: "$.route", cases: { browser: "browser", assess: "assess" } } },
    {
      from: "browser",
      switch: {
        on: "$result.outcome",
        cases: { ok: "visual_review", failed: "assess", timed_out: "assess" },
      },
    },
    {
      from: "visual_review",
      switch: { on: "$result.outcome", cases: { ok: "assess", failed: "assess" } },
    },
    { from: "assess", switch: { on: "$.route", cases: { land: "land", repair: "repair" } } },
    // A dead repair lands the checked first version and reports what remains.
    {
      from: "repair",
      switch: { on: "$result.outcome", cases: { ok: "apply", failed: "land" } },
    },
    { from: "land", to: "push" },
    { from: "push", to: "preview" },
  ],
});
