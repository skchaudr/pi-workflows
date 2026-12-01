/**
 * Offline check of loop.workflow.ts, no model calls: the definition compiles and its graph
 * validates, every agent prompt renders, the facts step checks quotes and cuts excerpts, the write
 * step's validator accepts a good packet and refuses a bad range, and the build step writes a
 * slices tasks file that `slices acp --dry-run` accepts. Then the verification path in a real git
 * repository: baseline, a change by "the integrator", an already-dirty file it must leave out, the
 * command checks, and the workflow's rule deciding review or blocked from evidence alone.
 *
 *   npx tsx skills/parallel-slices/loop/check-loop.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileWorkflowDefinition } from "../../../src/workflows/composition.js";
import { validateWorkflowDefinition } from "../../../src/workflows/graph.js";
import workflow, {
  collectChanges,
  decide,
  type Judgments,
} from "./loop.workflow.js";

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
  acceptance: [
    { id: "builds", point: "It builds", check: "command", command: "true" },
    { id: "returns-two", point: "accent returns 2", check: "judgment" },
    { id: "looks", point: "The swatch looks right", check: "screen" },
  ],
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

// Verification path: a real git repository, an already-dirty file, then a change by the integrator.
const sh = (cmd: string) =>
  execFileSync("sh", ["-c", cmd], { cwd: repo, encoding: "utf8" });
sh(
  "git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -qm base",
);
fs.writeFileSync(
  path.join(repo, "NOTES.md"),
  "operator's own uncommitted work\n",
);
const base = await nodes.baseline.run(ctx({}));
if (!("NOTES.md" in base.dirty))
  throw new Error("baseline missed the dirty file");
fs.writeFileSync(
  path.join(repo, "src/lib.rs"),
  fs
    .readFileSync(path.join(repo, "src/lib.rs"), "utf8")
    .replace("{ 1 }", "{ 2 }"),
);
fs.writeFileSync(path.join(repo, "src/new.rs"), "pub fn added() {}\n");
const ev = await nodes.evidence.run(ctx({ plan, baseline: base }));
const paths = ev.changed.map((c: { path: string }) => c.path).sort();
if (JSON.stringify(paths) !== JSON.stringify(["src/lib.rs", "src/new.rs"]))
  throw new Error(`evidence changed files: ${JSON.stringify(paths)}`);
if (
  !ev.changed[0].diff.includes("+pub fn accent() -> u8 { 2 }") &&
  !ev.changed[1].diff.includes("{ 2 }")
)
  throw new Error("evidence diff is missing the change");
if (
  !ev.changed
    .find((c: { path: string; diff: string }) => c.path === "src/new.rs")
    ?.diff.includes("+pub fn added")
)
  throw new Error("evidence diff is missing the untracked file");
if (ev.commands.length !== 1 || ev.commands[0].exitCode !== 0)
  throw new Error(`evidence commands: ${JSON.stringify(ev.commands)}`);
console.log(
  "evidence: git shows the 2 files the run changed, leaves out the already-dirty NOTES.md; command check exit 0",
);

fs.writeFileSync(
  path.join(repo, "NOTES.md"),
  "operator edited it again, and so did the integrator\n",
);
const ev2 = collectChanges(repo, base);
if (!ev2.changed.find((c) => c.path === "NOTES.md")?.preexisting)
  throw new Error(
    "a file dirty before the run and touched again must be marked preexisting",
  );
console.log(
  "evidence: a file dirty before the run and touched again is marked preexisting (land leaves it out)",
);

const ok = (choice: string) => ({ choice, probabilities: { [choice]: 0.9 } });
const good: Judgments = {
  model: "jev-test",
  points: [{ id: "returns-two", point: "accent returns 2", ...ok("met") }],
  files: ev.changed.map((c: { path: string }) => ({
    path: c.path,
    ...ok("serves"),
  })),
};
const pass = decide(plan as never, ev, good);
if (pass.next !== "review" || pass.screen.length !== 1)
  throw new Error(`rule: ${JSON.stringify(pass)}`);
const cases: Array<[string, Judgments, typeof ev]> = [
  [
    "a point judged not met",
    { ...good, points: [{ ...good.points[0], ...ok("not_met") }] },
    ev,
  ],
  [
    "a point judged unsure",
    { ...good, points: [{ ...good.points[0], ...ok("unsure") }] },
    ev,
  ],
  [
    "a file that weakens a check",
    {
      ...good,
      files: [{ ...good.files[0], ...ok("weakens_check") }, good.files[1]],
    },
    ev,
  ],
  [
    "a file out of scope",
    {
      ...good,
      files: [good.files[0], { ...good.files[1], ...ok("out_of_scope") }],
    },
    ev,
  ],
  [
    "a command check that exits 1",
    good,
    { ...ev, commands: [{ ...ev.commands[0], exitCode: 1 }] },
  ],
  ["nothing changed", { ...good, files: [] }, { ...ev, changed: [] }],
];
for (const [name, j, e] of cases) {
  const v = decide(plan as never, e, j);
  if (v.next !== "blocked" || v.failures.length !== 1)
    throw new Error(`rule let through ${name}: ${JSON.stringify(v)}`);
}
console.log(
  `rule: review when every check passes (1 screen point left for the operator); blocked for each of ${cases.length} single failures`,
);
