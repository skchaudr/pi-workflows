/**
 * Offline check of loop.workflow.ts, no model calls: the definition compiles and its graph
 * validates, every agent prompt renders, the facts step checks quotes and cuts excerpts, the write
 * step's validator accepts a good packet and refuses a bad range, and the build step writes a
 * slices tasks file that `slices acp --dry-run` accepts.
 *
 *   npx tsx skills/parallel-slices/loop/check-loop.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileWorkflowDefinition } from "../../../src/workflows/composition.js";
import { validateWorkflowDefinition } from "../../../src/workflows/graph.js";
import workflow from "./loop.workflow.js";

const repo = fs.mkdtempSync(path.join(os.tmpdir(), "loop-check-repo-"));
fs.mkdirSync(path.join(repo, "src"));
fs.writeFileSync(
  path.join(repo, "src/lib.rs"),
  Array.from({ length: 120 }, (_, i) =>
    i === 49 ? "pub fn accent() -> u8 { 1 }" : `// line ${i + 1}`,
  ).join("\n"),
);
const runId = `check-${Date.now()}`;
const plan = {
  objective: "Make accent return 2. Done when accent() == 2.",
  questions: [
    { id: "where", question: "Where is accent defined?", where: "src" },
  ],
  testCommand: "true",
  language: "Rust",
};
const scout = {
  facts: [
    {
      claim: "accent is defined here",
      path: "src/lib.rs",
      line: 50,
      text: "pub fn accent() -> u8 { 1 }",
    },
    { claim: "a wrong quote", path: "src/lib.rs", line: 10, text: "not this" },
  ],
  unfinished: [],
};
const packet = {
  slices: [
    {
      id: "accent-two",
      context: ["src/lib.rs#L40-60"],
      spec: "Change accent to return 2.",
    },
  ],
};
const ctx = (outputs: Record<string, unknown>) =>
  ({
    input: { task: "make accent 2", repo },
    outputs,
    results: {},
    state: { runId },
    signal: new AbortController().signal,
  }) as never;

const compiled = compileWorkflowDefinition(workflow);
validateWorkflowDefinition(compiled);
console.log(
  "definition: compiles and validates,",
  Object.keys(workflow.nodes).length,
  "nodes",
);

const nodes = workflow.nodes as Record<string, any>;
for (const id of ["plan", "scout", "write", "integrate"]) {
  const outputs = {
    plan,
    next_scout: { question: plan.questions[0] },
    collect: [scout],
    write: packet,
    build: { edits: ["/tmp/x.edits.md"], missing: [] },
  };
  if (id === "write") await nodes.facts.run(ctx({ collect: [scout] }));
  const text = await nodes[id].prompt(ctx(outputs));
  console.log(`prompt ${id}: ${text.length} chars`);
}

const facts = await nodes.facts.run(ctx({ collect: [scout] }));
if (facts.checked !== 1 || facts.mismatched !== 1 || facts.excerpts !== 1)
  throw new Error(`facts: ${JSON.stringify(facts)}`);
console.log("facts: 1 checked, 1 mismatch caught, 1 excerpt");

await nodes.write.validate(packet, ctx({}));
let refused = false;
try {
  await nodes.write.validate(
    { slices: [{ id: "x", context: ["src/lib.rs#L100-500"], spec: "s" }] },
    ctx({}),
  );
} catch {
  refused = true;
}
if (!refused)
  throw new Error("write validator accepted an out-of-range context");
console.log(
  "write validator: accepts a good packet, refuses an out-of-range range",
);

process.env.PIW_LOOP_DRY_BUILD = "1";
const exec = await nodes.build.exec(ctx({ plan, write: packet }));
const out = execFileSync(exec.command, exec.args, {
  cwd: exec.cwd,
  encoding: "utf8",
});
const rendered = path.join(
  os.homedir(),
  ".pi/agent/loop-runs",
  runId,
  "build/_prompts/accent-two.md",
);
const prompt = fs.readFileSync(rendered, "utf8");
if (
  !prompt.includes("pub fn accent() -> u8 { 1 }") ||
  !prompt.includes("~~~rust")
)
  throw new Error("builder prompt is missing the excerpt or the fence");
console.log(
  "build: slices acp --dry-run accepted the tasks file;",
  out.trim().split("\n").at(-1),
);
console.log("builder prompt:", rendered);
