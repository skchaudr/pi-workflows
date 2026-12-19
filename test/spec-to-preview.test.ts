import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveNext, validateWorkflowDefinition } from "../src/workflows/graph.js";
import { loadWorkflowFile } from "../src/workflows/loader.js";

const workflowPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.pi/workflows/spec-to-preview.workflow.ts",
);

const workflow = await loadWorkflowFile(workflowPath);
const { nodes, edges } = workflow;
const pair = ["/tmp/390-type-ripple-reference.png", "/tmp/390-type-ripple-implementation.png"];
const browser = { pairs: [], motion: { pairs: [pair], defects: [], passes: [] } };
const check = { failures: [], buildPassed: true };
const generate = { component: "fixture component", tests: "fixture tests", copy: "fixture copy" };

function assess(outputs: Record<string, unknown>, results = {}) {
  const node = nodes.assess;
  if (node?.nodeType !== "compute") throw Error("Missing assessment");
  return node.run({ outputs: { browser, check, ...outputs }, results } as never) as {
    route: string;
    issues: string[];
    pairs: string[][];
    recheck: string;
  };
}

async function runAction(name: string, outputs: Record<string, unknown>) {
  const node = nodes[name];
  if (node?.nodeType !== "action" || !("run" in node)) throw Error("Missing action " + name);
  return node.run({ outputs, signal: new AbortController().signal } as never);
}

let repo: string;
async function fixture(commands: Record<string, string>) {
  repo = await mkdtemp(path.join(tmpdir(), "piw-estimator-"));
  for (const [name, body] of Object.entries(commands)) {
    await writeFile(
      path.join(repo, name),
      '#!/bin/sh\necho "' + name + ' $*" >> calls\n' + body + "\n",
      { mode: 0o755 },
    );
  }
  vi.stubEnv("PATH", repo);
  return { prepare: { repo }, land: { sha: "abc" } };
}
afterEach(async () => {
  vi.unstubAllEnvs();
  if (repo) await rm(repo, { recursive: true, force: true });
  repo = "";
});

describe("spec-to-preview workflow", () => {
  it("keeps two agent steps on the clean path and reports incidental findings", () => {
    validateWorkflowDefinition(workflow);
    const decision = assess({
      visual_review: { defects: [], findings: ["minor spacing preference"] },
    });
    const path = [];
    let id: string | null = workflow.startAt;
    while (id && path.length <= Object.keys(nodes).length) {
      path.push(id);
      id = resolveNext(edges, id, id === "check" ? { route: "browser" } : decision, {
        outcome: "ok",
      } as never);
    }
    expect(path).toEqual([
      "prepare",
      "generate",
      "apply",
      "check",
      "browser",
      "visual_review",
      "assess",
      "land",
      "push",
      "preview",
    ]);
    expect(path.filter((name) => nodes[name]?.nodeType === "agent")).toEqual([
      "generate",
      "visual_review",
    ]);
  });

  it("builds the generation prompt from supplied sources", async () => {
    const writer = nodes.generate;
    if (writer?.nodeType !== "agent") throw Error("Expected generation agent");
    const prompt = await writer.prompt({
      outputs: {
        prepare: { sources: { "src/components/ProjectEstimator.tsx": "fixture component source" } },
      },
    } as never);
    expect(prompt).toContain("complete source files");
    expect(JSON.parse(String(writer.expectedOutput))).toEqual({
      component: expect.any(String),
      tests: expect.any(String),
      copy: expect.any(String),
    });
    expect(prompt).toContain("src/components/ProjectEstimator.tsx\nfixture component source");
  });

  it("routes a concrete defect to Fable once, then reviews the corrected pair", async () => {
    const visual_review = {
      defects: [{ pair: "390-type-ripple", issue: "missing blue ring" }],
      findings: [],
    };
    const decision = assess({ visual_review });
    expect(resolveNext(edges, "assess", decision)).toBe("repair");
    expect(decision).toMatchObject({ pairs: [pair], recheck: "motion" });
    const writer = nodes.repair;
    const reviewer = nodes.visual_review;
    if (writer?.nodeType !== "agent" || reviewer?.nodeType !== "agent")
      throw Error("Missing agent");
    const prompt = await writer.prompt({
      outputs: { prepare: { sources: {} }, generate, assess: decision },
    } as never);
    expect(prompt).toContain("missing blue ring");
    expect(prompt).toContain(generate.component);
    expect(prompt).toContain(pair[1]);
    const corrected = pair.map((file) => file.replace("/tmp/", "/corrected/"));
    const review = await reviewer.prompt({
      outputs: {
        assess: decision,
        browser: { pairs: [["other-view"]], motion: { pairs: [corrected], passes: [] } },
      },
    } as never);
    expect(review).toContain(corrected[1]);
    expect(review).not.toContain("other-view");
    expect(assess({ repair: generate, visual_review: { defects: [], findings: [] } }).route).toBe(
      "land",
    );
    expect(assess({ repair: generate, visual_review })).toMatchObject({ route: "land" });
    expect(assess({ repair: generate, visual_review }).issues.join()).toContain(
      "missing blue ring",
    );
  });

  it("uses reduced-motion evidence even when the reviewer sees no defect", () => {
    const motion = { ...browser.motion, defects: ["Reduced motion: size still shows ripple"] };
    expect(
      assess({ browser: { ...browser, motion }, visual_review: { defects: [] } }),
    ).toMatchObject({ route: "repair", recheck: "motion" });
  });

  it("recovers a failed browser check once", () => {
    const failure = { outcome: "failed", error: "unexpected total" };
    expect(resolveNext(edges, "browser", undefined, failure as never)).toBe("assess");
    expect(assess({}, { browser: failure }).issues).toEqual(["unexpected total"]);
    expect(assess({ repair: generate }, { browser: failure })).toEqual({
      route: "land",
      issues: ["unexpected total"],
    });
  });

  it("lands after a failed visual review or repair", () => {
    const failure = { outcome: "failed", error: "no submission" };
    expect(resolveNext(edges, "visual_review", undefined, failure as never)).toBe("assess");
    expect(assess({}, { visual_review: failure })).toEqual({ route: "land" });
    expect(resolveNext(edges, "repair", undefined, failure as never)).toBe("land");
  });

  it("sets no deadline on agent, check and preview nodes", () => {
    for (const name of ["generate", "check", "visual_review", "repair", "preview"])
      expect(nodes[name]?.timeoutMs).toBeNull();
  });

  it("always lands after the repair and lists failed tests or build", () => {
    const failed = { failures: ["failing-test", "build error"], buildPassed: false };
    expect(assess({ repair: generate, check: failed })).toEqual({
      route: "land",
      issues: ["failing-test", "build error"],
    });
  });

  it("preserves the branch and passed build for a tests-only repair", async () => {
    const outputs = await fixture({
      git: "exit 0",
      npx: "if [ ! -f ran ]; then echo failing-test; : > ran; exit 1; fi",
      npm: "exit 0",
    });
    for (const dir of ["src/components", "src/data"])
      await mkdir(path.join(repo, dir), { recursive: true });
    await runAction("apply", { ...outputs, generate });
    const first = await runAction("check", outputs);
    expect(first).toMatchObject({ route: "assess", buildPassed: true });
    const decision = assess({ check: first });
    expect(decision.issues[0]).toContain("failing-test");
    expect(resolveNext(edges, "repair", {}, { outcome: "ok" } as never)).toBe("apply");
    const repair = { tests: "corrected tests" };
    const apply = await runAction("apply", { ...outputs, generate, repair });
    expect(await runAction("check", { ...outputs, check: first, repair, apply })).toMatchObject({
      route: "browser",
    });
    const calls = await readFile(path.join(repo, "calls"), "utf8");
    expect(calls.match(/git switch/g)).toHaveLength(1);
    expect(calls.match(/npm run build/g)).toHaveLength(1);
    expect(calls.match(/npx vitest run/g)).toHaveLength(2);
    expect(await readFile(path.join(repo, "src/components/ProjectEstimator.tsx"), "utf8")).toBe(
      generate.component,
    );
    expect(
      await readFile(path.join(repo, "src/components/ProjectEstimator.test.tsx"), "utf8"),
    ).toBe(repair.tests);
  });

  it("adopts a confirmed remote commit after a lost push response", async () => {
    const outputs = await fixture({
      git: `if [ "$1" = push ]; then : > pushed; exit 1; fi
if [ -f pushed ]; then printf 'abc\\trefs/heads/feat/estimator-rework\\n'; fi`,
    });
    expect(await runAction("push", outputs)).toMatchObject({ sha: "abc" });
    await runAction("push", outputs);
    const calls = await readFile(path.join(repo, "calls"), "utf8");
    expect(calls.match(/git push/g)).toHaveLength(1);
    expect(calls).toContain("git push origin abc:refs/heads/feat/estimator-rework");
  });

  it("checks both the ref and deployment before a second push", async () => {
    const outputs = await fixture({
      git: 'if [ "$1" = push ] && [ ! -f tried ]; then : > tried; exit 1; fi',
      gh: "echo '[]'",
    });
    await runAction("push", outputs);
    const calls = await readFile(path.join(repo, "calls"), "utf8");
    expect(calls).toMatch(/git push .+\ngit ls-remote .+\ngh api .+sha=abc.+\ngit push /);
  });

  it("reports contradictory deployment evidence without repeating the push", async () => {
    const outputs = await fixture({
      git: 'if [ "$1" = push ]; then exit 1; fi',
      gh: `case "$2" in
*/statuses) echo '[{"state":"pending"}]';;
*) echo '[{"id":42}]';;
esac`,
    });
    await expect(runAction("push", outputs)).rejects.toThrow("preview pending");
    const calls = await readFile(path.join(repo, "calls"), "utf8");
    expect(calls.match(/git push/g)).toHaveLength(1);
  });
});
