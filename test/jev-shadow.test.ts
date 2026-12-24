import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  JEV_SHADOW_LOG,
  JevShadow,
  failedCheckState,
  isFailedCheck,
} from "../src/server/jev-shadow.js";
import type { WorkflowStepRecord } from "../src/workflows/types.js";

const step = (value: Partial<WorkflowStepRecord>): WorkflowStepRecord => ({
  attemptId: "a1",
  nodeId: "check",
  nodeType: "action",
  outcome: "ok",
  startedAt: "",
  finishedAt: "",
  prompt: null,
  output: null,
  ...value,
});
const build = step({
  nodeId: "build",
  nodeType: "agent",
  prompt:
    "Add a reply line\n\nWorkflow context for this run:\n- none\n\n---\nWorkflow step contract",
  output: { changedFiles: ["src/a.ts"] },
});
const failed = step({ output: { ok: false, tail: "FAIL src/a.test.ts" } });

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "piw-jev-shadow-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true });
});
const open = (env: NodeJS.ProcessEnv = { TYPESAFE_API_KEY: "test" }) =>
  JevShadow.open({ stateDirectory: directory, runId: "r1", workflowName: "demo", env });
const entries = async () =>
  (await readFile(path.join(directory, JEV_SHADOW_LOG), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

describe("Jev shadow", () => {
  it("is off without its log file or a key", async () => {
    expect(await open()).toBeUndefined();
    await writeFile(path.join(directory, JEV_SHADOW_LOG), "");
    expect(await open({})).toBeUndefined();
    expect(await open({ HOME: directory })).toBeUndefined();
    await mkdir(path.join(directory, ".config/typesafe"), { recursive: true });
    await writeFile(path.join(directory, ".config/typesafe/key"), "test\n");
    expect(await open({ HOME: directory })).toBeDefined();
    expect(await open()).toBeDefined();
  });

  it("recognises failed checks only", () => {
    for (const output of [
      { ok: false },
      { pass: false },
      { passed: false },
      { exitCode: 1 },
      { failures: ["x"] },
    ]) {
      expect(isFailedCheck(step({ output }))).toBe(true);
    }
    expect(isFailedCheck(step({ outcome: "timed_out" }))).toBe(true);
    expect(isFailedCheck(step({ output: { ok: true, exitCode: 0, failures: [] } }))).toBe(false);
    expect(isFailedCheck(step({ nodeType: "compute", output: { pass: false } }))).toBe(false);
  });

  it("sends the change and the failure, without colours, home folders or secrets", () => {
    const noisy = step({
      output: { failures: ["\u001b[31mFAIL\u001b[0m /Users/someone/x.ts token=abcdefgh1234"] },
      action: { actionType: "shell", command: "npm", args: ["test"] },
    });
    expect(failedCheckState("demo", noisy, [build])).toEqual({
      task: "Add a reply line",
      changed_files: ["src/a.ts"],
      check: 'Step "check" of the workflow "demo", which runs: npm test',
      check_output: "FAIL ~/x.ts token=[secret]",
    });
    expect(failedCheckState("demo", failed, [])).toBeUndefined();
  });

  it("keeps the failure lines and the end of long output", () => {
    const error = "FAIL one\n" + "noise\n".repeat(5_000) + "Tests 1 failed";
    const state = failedCheckState("demo", step({ outcome: "failed", error }), [build]);
    const output = state?.check_output as string;
    expect(output.startsWith("FAIL one\n")).toBe(true);
    expect(output.endsWith("Tests 1 failed")).toBe(true);
    expect(output.length).toBeLessThan(6_100);
  });

  it("logs the answer, and logs a failed request instead of throwing", async () => {
    await writeFile(path.join(directory, JEV_SHADOW_LOG), "");
    const cause = { choice: "the_change", probabilities: { the_change: 0.9 } };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ model: "jev-test", answers: { cause } }))
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetch);
    const shadow = (await open())!;
    shadow.seed([build]);
    for (let count = 0; count < 3; count++) {
      shadow.finished(failed);
      await shadow.settle();
    }
    shadow.finished(step({ output: { ok: true } }));
    await shadow.settle();
    expect(await entries()).toMatchObject([
      { runId: "r1", nodeId: "check", cause: "the_change", model: "jev-test" },
      { error: "Jev answered 500" },
      { error: "offline" },
    ]);
  });
});
