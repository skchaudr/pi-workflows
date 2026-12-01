/**
 * Offline check of loop.workflow.ts, no model calls: the definition compiles and its graph
 * validates, every agent prompt renders, the facts step checks quotes and cuts excerpts, the write
 * step's validator accepts a good packet and refuses a bad range, and the build step writes a
 * slices tasks file that `slices acp --dry-run` accepts. Then, in throwaway git repositories: a
 * checkout with staged, unstaged or untracked changes refuses to start; from a clean one, the
 * evidence is exactly the run's edits, additions and deletions as `git diff`; and the rule blocks
 * an empty change, a moved HEAD and each failed check.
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
  collectEvidence,
  decide,
  type Evidence,
  type Judgments,
  takeBaseline,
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

const parse = workflow.input as (v: unknown) => { task: string };
if (
  (await parse({ task: " make accent 2 " })).task !== "make accent 2" ||
  (await parse("make accent 2")).task !== "make accent 2"
)
  throw new Error("input parser");
let noTask = false;
try {
  await parse({});
} catch {
  noTask = true;
}
if (!noTask) throw new Error("input parser accepted a missing task");
console.log("input: takes { task } or a bare sentence, refuses a missing task");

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

// Verification, in throwaway git repositories.
const sh = (dir: string, cmd: string) =>
  execFileSync("sh", ["-c", cmd], { cwd: dir, encoding: "utf8" }).trim();
const put = (dir: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const must = (ok: boolean, what: string) => {
  if (!ok) throw new Error(what);
};
Object.assign(process.env, {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
});
function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loop-check-"));
  sh(dir, "git init -q -b main");
  put(dir, "src/lib.rs", "pub fn accent() -> u8 { 1 }\n");
  put(dir, "src/old.rs", "pub fn old() {}\n");
  sh(dir, "git add -A && git commit -qm base");
  return dir;
}
const refuses = (dir: string) => {
  try {
    takeBaseline(dir);
    return false;
  } catch (e) {
    return /uncommitted changes/.test(String(e));
  }
};

for (const [what, dirty] of [
  ["unstaged", (d: string) => put(d, "src/lib.rs", "// mine\n")],
  [
    "staged",
    (d: string) => (put(d, "src/lib.rs", "// mine\n"), sh(d, "git add -A")),
  ],
  ["untracked", (d: string) => put(d, "NOTES.md", "mine\n")],
] as const) {
  const d = fresh();
  dirty(d);
  must(refuses(d), `a checkout with ${what} changes must refuse to start`);
}
console.log(
  "start: refuses a checkout with staged, unstaged or untracked changes",
);

const a = fresh();
const base = takeBaseline(a);
put(a, "src/lib.rs", "pub fn accent() -> u8 { 2 }\n");
put(a, "src/new.rs", "pub fn added() {}\n");
fs.rmSync(path.join(a, "src/old.rs"));
const ev = await collectEvidence(base, plan as never);
const byPath = Object.fromEntries(ev.changed.map((c) => [c.path, c.diff]));
must(
  JSON.stringify(Object.keys(byPath).sort()) ===
    JSON.stringify(["src/lib.rs", "src/new.rs", "src/old.rs"]),
  `changed: ${Object.keys(byPath)}`,
);
must(
  byPath["src/lib.rs"].includes("+pub fn accent() -> u8 { 2 }"),
  "edit diff",
);
must(byPath["src/new.rs"].includes("+pub fn added() {}"), "added-file diff");
must(byPath["src/old.rs"].includes("-pub fn old() {}"), "deleted-file diff");
must(
  ev.commands[0]?.exitCode === 0 && ev.headNow === ev.head,
  "command check, HEAD",
);
console.log(
  "evidence: from a clean start, git diff shows exactly the run's edit, addition and deletion; command check exit 0",
);

const ok = (choice: string) => ({ choice, probabilities: { [choice]: 0.9 } });
const good: Judgments = {
  model: "jev-test",
  points: [{ id: "returns-two", point: "accent returns 2", ...ok("met") }],
  files: ev.changed.map((c) => ({ path: c.path, ...ok("serves") })),
};
const pass = decide(plan as never, ev, good);
must(
  pass.next === "review" && pass.screen.length === 1,
  `rule: ${JSON.stringify(pass)}`,
);

const moved = fresh();
const baseMoved = takeBaseline(moved);
put(moved, "src/lib.rs", "pub fn accent() -> u8 { 2 }\n");
sh(moved, "git commit -qam 'integrator committed'");
const evMoved = await collectEvidence(baseMoved, plan as never);
must(evMoved.headNow !== evMoved.head, "moved HEAD is seen");

const cases: Array<[string, Judgments, Evidence]> = [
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
      files: [
        { ...good.files[0], ...ok("weakens_check") },
        ...good.files.slice(1),
      ],
    },
    ev,
  ],
  [
    "a file out of scope",
    {
      ...good,
      files: [
        ...good.files.slice(0, 2),
        { ...good.files[2], ...ok("out_of_scope") },
      ],
    },
    ev,
  ],
  [
    "a command check that exits 1",
    good,
    { ...ev, commands: [{ ...ev.commands[0], exitCode: 1 }] },
  ],
  ["nothing changed", { ...good, files: [] }, { ...ev, changed: [] }],
  [
    "HEAD moved",
    good,
    { ...evMoved, changed: ev.changed, commands: ev.commands },
  ],
];
for (const [name, j, e] of cases) {
  const v = decide(plan as never, e, j);
  must(
    v.next === "blocked" && v.failures.length === 1,
    `rule let through ${name}: ${JSON.stringify(v)}`,
  );
}
console.log(
  `rule: review when every check passes; blocked with one reason for each of ${cases.length} single failures`,
);
