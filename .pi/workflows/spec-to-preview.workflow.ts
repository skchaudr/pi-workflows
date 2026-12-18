// @workflow-input repo text Absolute path to a dedicated Aqua Stone checkout with dependencies installed.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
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
type Edit = { before: string; after: string };
type Change = { component: Edit[]; tests: Edit[]; copy: string };

const execute = promisify(execFile);
async function command(cwd: string, signal: AbortSignal, bin: string, ...args: string[]) {
  const { stdout } = await execute(bin, args, { cwd, signal, maxBuffer: Infinity });
  return stdout;
}

function replace(source: string, edits: Edit[], file: string) {
  for (const { before, after } of edits) {
    if (
      !before ||
      source.indexOf(before) < 0 ||
      source.indexOf(before) !== source.lastIndexOf(before)
    ) {
      throw Error("Expected one exact match in " + file + " for " + before);
    }
    source = source.replace(before, () => after);
  }
  return source;
}

const driver = fileURLToPath(new URL("./estimator-browser.mjs", import.meta.url));
async function browser(repo: string, signal: AbortSignal, runId: string, url?: string) {
  const dir = resolve("node_modules/.cache/spec-to-preview", runId, url ? "preview" : "local");
  return JSON.parse(await command(repo, signal, process.execPath, driver, dir, url ?? ""));
}

async function previewUrl(repo: string, signal: AbortSignal, sha: string) {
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
  for (;;) {
    const [deployment] = await api("?sha=" + sha + "&environment=Preview");
    if (deployment) {
      const [status] = await api("/" + deployment.id + "/statuses");
      if (status?.state === "success" && status.environment_url)
        return status.environment_url as string;
      if (["error", "failure", "inactive"].includes(status?.state))
        throw Error("Vercel " + sha + ": " + status.description);
    }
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
      allowedTools: [],
      prompt: ({ outputs }) =>
        [
          "Implement the estimator spec and its tests from these sources. The approved mockup wins for presentation. Omit demo controls. Preserve review mode, real contact submission, maintenance pricing and prefill.",
          "Provide all three outputs with nonempty changes. Submit ordered exact, unique before/after replacements for the component and its test, and full estimatorCopy.ts source in copy. Only call workflow submit.",
          "Playwright contract: data-estimator on the scrolling modal, data-range around the price including any per year suffix, data-gallery around all three project photos and both links below, data-card on each alternative. Match the mockup's data-type, data-size, data-budget, data-mf, data-freq, data-fit and data-act (next, restart, book) buttons. Keep contact placeholders. Show the same result and Start over in review mode, omitting the lead form and booking.",
          ...Object.entries((outputs.prepare as Packet).sources).map(
            ([file, source]) => file + "\n" + source,
          ),
        ].join("\n\n"),
      expectedOutput:
        '{"component":[{"before":"...","after":"..."}],"tests":[{"before":"...","after":"..."}],"copy":"..."}',
    }),
    apply: action({
      effect: manualEffect("estimator.apply"),
      run: async ({ outputs, signal }) => {
        const { repo, sources } = outputs.prepare as Packet;
        const change = outputs.generate as Change;
        const updates = [
          [component, replace(sources[component]!, change.component, component)],
          [tests, replace(sources[tests]!, change.tests, tests)],
          [copy, change.copy],
        ] as const;
        await command(repo, signal, "git", "switch", "-c", branch, base);
        for (const [file, source] of updates) await writeFile(join(repo, file), source, { signal });
        return { branch, files: updates.map(([file]) => file) };
      },
    }),
    check: action({
      effect: idempotentEffect("estimator.check"),
      run: async ({ outputs, signal }) => {
        const { repo } = outputs.prepare as Packet;
        const [vitest, lint, build] = await Promise.all([
          command(repo, signal, "npx", "vitest", "run"),
          command(repo, signal, "npm", "run", "lint"),
          command(repo, signal, "npm", "run", "build"),
        ]);
        return { vitest, lint, build };
      },
    }),
    browser: action({
      effect: idempotentEffect("estimator.browser"),
      run: ({ outputs, state, signal }) =>
        browser((outputs.prepare as Packet).repo, signal, state.runId),
    }),
    visual_review: agent({
      agent: "claude",
      model: "sonnet",
      allowedTools: ["Read"],
      prompt: ({ outputs }) =>
        "Read every reference and implementation PNG pair. Compare layout, typography, imagery, contrast, spacing, stacking and clipping on both viewports. Report concrete defects by screen and viewport. Return pass=false for defects or unreadable pairs, pass=true after inspecting all pairs with no defects.\n" +
        JSON.stringify(outputs.browser),
      expectedOutput: '{"pass":true,"findings":[]}',
    }),
    land: shell({
      effect: manualEffect("estimator.land"),
      exec: ({ outputs }) => {
        const review = outputs.visual_review as { pass: boolean; findings: string[] };
        if (review.pass !== true) throw Error("Visual review: " + JSON.stringify(review.findings));
        return {
          cwd: (outputs.prepare as Packet).repo,
          command: "sh",
          args: [
            "-ec",
            [
              'git add -- "$@"',
              'git commit -m "feat(estimator): show project examples and options within budget" -m "Co-authored-by: pi-workflows fable-5.2" -- "$@" >&2',
              "git push -u origin HEAD:refs/heads/" + branch + " >&2",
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
    preview: action({
      effect: idempotentEffect("estimator.preview"),
      run: async ({ outputs, state, signal }) => {
        const { repo } = outputs.prepare as Packet;
        const { sha } = outputs.land as { sha: string };
        const url = await previewUrl(repo, signal, sha);
        const checks = await browser(repo, signal, state.runId, url);
        return { url: url + "/?estimate", branch, sha, checks };
      },
    }),
  },
  edges: [
    { from: "prepare", to: "generate" },
    { from: "generate", to: "apply" },
    { from: "apply", to: "check" },
    { from: "check", to: "browser" },
    { from: "browser", to: "visual_review" },
    { from: "visual_review", to: "land" },
    { from: "land", to: "preview" },
  ],
});
