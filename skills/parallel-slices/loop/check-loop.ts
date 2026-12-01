/**
 * Offline check of loop.workflow.ts, no model calls: the definition compiles and its graph
 * validates, every agent prompt renders, the facts step checks quotes and cuts excerpts, the write
 * step's validator accepts a good packet and refuses a bad range, and the build step writes a
 * slices tasks file that `slices acp --dry-run` accepts. Then verification and landing in throwaway
 * git repositories with a bare remote: the commit holds exactly the approved changeset (not edits
 * made after review, not the operator's staged or unstaged work, which all stay where they were);
 * an overlap with the operator's edits, a revert of them, an empty changeset, a moved HEAD, a
 * tampered changeset and command checks that change files each block or refuse.
 *
 *   npx tsx skills/parallel-slices/loop/check-loop.ts
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileWorkflowDefinition } from "../../../src/workflows/composition.js";
import { validateWorkflowDefinition } from "../../../src/workflows/graph.js";
import workflow, {
  captureChangeset,
  collectEvidence,
  decide,
  type Baseline,
  type Changeset,
  type Evidence,
  type Judgments,
  landCommand,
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

// Verification and landing, in throwaway git repositories with a bare remote.
const sh = (dir: string, cmd: string) =>
  execFileSync("sh", ["-c", cmd], { cwd: dir, encoding: "utf8" }).trim();
const put = (dir: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const read = (dir: string, rel: string) =>
  fs.readFileSync(path.join(dir, rel), "utf8");
const must = (ok: boolean, what: string) => {
  if (!ok) throw new Error(what);
};
const IDENT = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};
Object.assign(process.env, IDENT);

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loop-land-"));
  const remote = `${dir}.remote.git`;
  sh(dir, `git init -q -b main && git init -q --bare -b main ${remote}`);
  put(dir, "src/lib.rs", "pub fn accent() -> u8 { 1 }\n");
  put(dir, "src/old.rs", "pub fn old() {}\n");
  put(dir, "config.rs", "pub const MODE: u8 = 0;\n");
  put(dir, "dirty.rs", "pub const D: u8 = 0;\n");
  sh(
    dir,
    `git add -A && git commit -qm base && git remote add origin ${remote} && git push -qu origin main`,
  );
  return { dir, remote };
}
function land(base: Baseline, cs: Changeset) {
  const cmd = landCommand(
    base,
    cs,
    "land test\n\nCo-authored-by: claude-code sonnet-5.5",
  );
  const r = spawnSync(cmd.command, cmd.args, {
    cwd: cmd.cwd,
    encoding: "utf8",
  });
  return {
    code: r.status,
    out: JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "{}"),
  };
}
const ok = (choice: string) => ({ choice, probabilities: { [choice]: 0.9 } });
const goodFor = (ev: Evidence): Judgments => ({
  model: "jev-test",
  points: [{ id: "returns-two", point: "accent returns 2", ...ok("met") }],
  files: ev.changeset.entries.map((c) => ({ path: c.path, ...ok("serves") })),
});

// A: the operator has staged, unstaged and untracked work; the run edits, adds and deletes files;
// something edits a file after review. The commit must be exactly the approved changeset.
const a = fresh();
put(a.dir, "config.rs", "pub const MODE: u8 = 7; // operator, staged\n");
sh(a.dir, "git add config.rs");
put(a.dir, "dirty.rs", "pub const D: u8 = 9; // operator, unstaged\n");
put(a.dir, "NOTES.md", "operator notes, untracked\n");
const baseA = takeBaseline(a.dir);
must(
  JSON.stringify(Object.keys(baseA.dirty).sort()) ===
    JSON.stringify(["NOTES.md", "config.rs", "dirty.rs"]),
  `baseline dirty paths: ${Object.keys(baseA.dirty)}`,
);
put(a.dir, "src/lib.rs", "pub fn accent() -> u8 { 2 }\n");
put(a.dir, "src/new.rs", "pub fn added() {}\n");
fs.rmSync(path.join(a.dir, "src/old.rs"));
const evA = await collectEvidence(baseA, plan as never);
const csA = evA.changeset;
must(
  JSON.stringify(csA.entries.map((e) => e.path)) ===
    JSON.stringify(["src/lib.rs", "src/new.rs", "src/old.rs"]),
  `changeset paths: ${csA.entries.map((e) => e.path)}`,
);
must(csA.overlaps.length === 0, "no overlaps expected");
must(
  csA.entries[0].diff.includes("+pub fn accent() -> u8 { 2 }"),
  "diff is missing the change",
);
must(
  evA.commands[0]?.exitCode === 0 && evA.afterChecks === csA.id,
  "command check / recapture",
);
must(
  decide(plan as never, evA, goodFor(evA)).next === "review",
  "rule should pass A",
);
console.log(
  "changeset: 3 run changes (edit, add, delete); the operator's 3 dirty files are not in it",
);

put(
  a.dir,
  "src/lib.rs",
  "pub fn accent() -> u8 { 3 } // edited after review\n",
);
const rA = land(baseA, csA);
must(
  rA.code === 0 && rA.out.landed && rA.out.pushed,
  `land A: ${JSON.stringify(rA.out)}`,
);
const c = rA.out.commit as string;
must(
  sh(a.dir, `git show ${c}:src/lib.rs`) === "pub fn accent() -> u8 { 2 }",
  "commit holds the reviewed lib.rs",
);
must(
  sh(a.dir, `git show ${c}:src/new.rs`) === "pub fn added() {}",
  "commit holds new.rs",
);
must(
  spawnSync("git", ["cat-file", "-e", `${c}:src/old.rs`], { cwd: a.dir })
    .status !== 0,
  "old.rs deleted in commit",
);
must(
  sh(a.dir, `git show ${c}:config.rs`) === "pub const MODE: u8 = 0;",
  "staged config.rs not committed",
);
must(
  sh(a.dir, `git show ${c}:dirty.rs`) === "pub const D: u8 = 0;",
  "unstaged dirty.rs not committed",
);
must(
  sh(a.dir, `git diff-tree -r --name-only ${c}^ ${c}`).split("\n").length === 3,
  "commit touches 3 paths",
);
must(
  sh(a.dir, `git --git-dir=${a.remote} rev-parse main`) === c,
  "remote has the commit",
);
must(
  JSON.stringify(rA.out.changedAfterReview) === JSON.stringify(["src/lib.rs"]),
  "edit after review reported",
);
must(
  sh(a.dir, "git diff --cached --name-only") === "config.rs",
  "operator's staging kept, nothing else staged",
);
must(
  read(a.dir, "config.rs").includes("MODE: u8 = 7"),
  "operator's staged content kept",
);
must(
  read(a.dir, "dirty.rs").includes("D: u8 = 9"),
  "operator's unstaged content kept",
);
must(
  read(a.dir, "NOTES.md").startsWith("operator notes"),
  "operator's untracked file kept",
);
must(
  read(a.dir, "src/lib.rs").includes("{ 3 }"),
  "the after-review edit stays in the working tree",
);
console.log(
  "land: commit = the reviewed blobs exactly, pushed; staged, unstaged and untracked operator work untouched; the after-review edit stays uncommitted and is reported",
);

// B: the run touches a file the operator had modified, and reverts another. Both block.
const b = fresh();
put(b.dir, "dirty.rs", "pub const D: u8 = 9; // operator\n");
put(b.dir, "config.rs", "pub const MODE: u8 = 7; // operator\n");
const baseB = takeBaseline(b.dir);
put(b.dir, "dirty.rs", "pub const D: u8 = 9; // operator\n// integrator\n");
sh(b.dir, "git checkout -- config.rs");
put(b.dir, "src/lib.rs", "pub fn accent() -> u8 { 2 }\n");
const evB = await collectEvidence(baseB, plan as never);
must(
  JSON.stringify(evB.changeset.overlaps) ===
    JSON.stringify(["config.rs", "dirty.rs"]),
  `overlaps: ${evB.changeset.overlaps}`,
);
must(
  JSON.stringify(evB.changeset.entries.map((e) => e.path)) ===
    JSON.stringify(["src/lib.rs"]),
  "B entries",
);
const vB = decide(plan as never, evB, goodFor(evB));
must(
  vB.next === "blocked" && vB.failures.length === 2,
  `B verdict: ${JSON.stringify(vB)}`,
);
must(
  sh(b.dir, `git cat-file -p ${baseB.dirty["config.rs"].blob}`).includes(
    "MODE: u8 = 7",
  ),
  "reverted operator content recoverable from git",
);
console.log(
  "overlap: touching an operator-modified file blocks; so does reverting one, whose content stays recoverable from the baseline blob",
);

// C: nothing changed. Blocked, and land refuses.
const cRepo = fresh();
const baseC = takeBaseline(cRepo.dir);
const evC = await collectEvidence(baseC, plan as never);
must(
  decide(plan as never, evC, goodFor(evC)).next === "blocked",
  "empty changeset must block",
);
const rC = land(baseC, evC.changeset);
must(
  rC.code !== 0 && /empty/.test(rC.out.reason),
  `land C: ${JSON.stringify(rC.out)}`,
);

// D: HEAD moves after capture. Blocked on recapture, and land refuses.
const d = fresh();
const baseD = takeBaseline(d.dir);
put(d.dir, "src/lib.rs", "pub fn accent() -> u8 { 2 }\n");
const evD = await collectEvidence(baseD, plan as never);
sh(d.dir, "git commit -q --allow-empty -m moved");
must(
  captureChangeset(baseD).headNow !== baseD.head,
  "recapture sees the moved HEAD",
);
const rD = land(baseD, evD.changeset);
must(
  rD.code !== 0 && /HEAD moved/.test(rD.out.reason),
  `land D: ${JSON.stringify(rD.out)}`,
);

// E: a changeset whose contents were altered after approval. land refuses.
const e = fresh();
const baseE = takeBaseline(e.dir);
put(e.dir, "src/lib.rs", "pub fn accent() -> u8 { 2 }\n");
const csE = (await collectEvidence(baseE, plan as never)).changeset;
const other = sh(e.dir, "git hash-object -w --stdin <<< 'something else'");
const rE = land(baseE, {
  ...csE,
  entries: [{ ...csE.entries[0], blob: other }],
});
must(
  rE.code !== 0 && /do not match its id/.test(rE.out.reason),
  `land E: ${JSON.stringify(rE.out)}`,
);
must(sh(e.dir, "git rev-parse HEAD") === baseE.head, "nothing committed in E");

// F: a command check that changes a file did not check the changeset. Blocked.
const f = fresh();
const baseF = takeBaseline(f.dir);
put(f.dir, "src/lib.rs", "pub fn accent() -> u8 { 2 }\n");
const planF = {
  ...plan,
  acceptance: [
    {
      id: "fmt",
      point: "formatted",
      check: "command",
      command: "echo '// fmt' >> src/lib.rs",
    },
  ],
};
const evF = await collectEvidence(baseF, planF as never);
must(
  evF.afterChecks !== evF.changeset.id,
  "recapture differs after a mutating check",
);
must(
  decide(planF as never, evF, goodFor(evF)).next === "blocked",
  "mutating check must block",
);
console.log(
  "refusals: empty changeset, moved HEAD, tampered changeset each refused by land with nothing committed; a check that edits files blocks",
);

// The rule: one failure per case.
const good = goodFor(evA);
const cases: Array<[string, Judgments, Evidence]> = [
  [
    "a point judged not met",
    { ...good, points: [{ ...good.points[0], ...ok("not_met") }] },
    evA,
  ],
  [
    "a point judged unsure",
    { ...good, points: [{ ...good.points[0], ...ok("unsure") }] },
    evA,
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
    evA,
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
    evA,
  ],
  [
    "a command check that exits 1",
    good,
    { ...evA, commands: [{ ...evA.commands[0], exitCode: 1 }] },
  ],
  [
    "nothing changed",
    { ...good, files: [] },
    { ...evA, changeset: { ...csA, entries: [] } },
  ],
  [
    "an overlap",
    good,
    { ...evA, changeset: { ...csA, overlaps: ["dirty.rs"] } },
  ],
  [
    "HEAD moved",
    good,
    { ...evA, changeset: { ...csA, headNow: "f".repeat(40) } },
  ],
  ["checks changed the tree", good, { ...evA, afterChecks: "x" }],
];
for (const [name, j, ev] of cases) {
  const v = decide(plan as never, ev, j);
  must(
    v.next === "blocked" && v.failures.length === 1,
    `rule let through ${name}: ${JSON.stringify(v)}`,
  );
}
console.log(
  `rule: review when every check passes; blocked with one reason for each of ${cases.length} single failures`,
);
