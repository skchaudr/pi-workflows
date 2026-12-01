import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  agent,
  choice,
  compute,
  defineHumanChoices,
  defineWorkflow,
  humanDecision,
  humanDecisionEdge,
  shell,
  textInput,
} from "@osolmaz/pi-workflows";

/**
 * Scout, build, integrate, then you: one change from one sentence.
 *
 *   baseline   records HEAD and every already-modified file, so the run's own changes can be told apart
 *   plan       agy Flash reads the repo and proposes the run: objective, scout questions, acceptance points
 *   approve    you approve, revise in plain words, or stop                          (gate)
 *   scout      agy Flash answers each question read-only, citing exact lines (loop)
 *   facts      every cited line is checked against the file; excerpts around them are cut
 *   write      agy Flash, no tools, turns objective + facts + excerpts into slices
 *   build      `slices acp`: one Neon call per slice, concurrent, each returns an exact edit list
 *   integrate  Claude applies the edit lists and works toward the acceptance points; its report is notes
 *   evidence   the workflow captures the run's change as a changeset of git blobs, runs every
 *              command check, then captures again to prove the checks saw that changeset
 *   judge      Jev, one call per judgment point and one per changed file, concurrently
 *   verdict    the workflow's rule over that evidence decides: review or blocked
 *   review     you approve one changeset id: run it end to end, then land, notes, or stop (gate)
 *   blocked    the rule failed: retry with notes or stop                            (gate)
 *
 * No agent's own report is ever what an edge routes on.
 *
 * Start from grok acpx in the repository:   /flow <path>/loop.workflow.ts <what you want changed>
 * The run works in its own folder under ~/.pi/agent/loop-runs/<runId>; only `integrate` and `land`
 * touch the repository. `land` commits exactly the approved changeset through a temporary index:
 * your staged and unstaged work is never committed, and a path you had modified before the run
 * blocks the run if the run touched it.
 */

type Input = { task: string; repo?: string };
type Question = { id: string; question: string; where: string };
type Check = "command" | "judgment" | "screen";
type Acceptance = { id: string; point: string; check: Check; command?: string };
type Plan = {
  objective: string;
  questions: Question[];
  acceptance: Acceptance[];
  language: string;
};
type Fact = { claim: string; path: string; line: number; text: string };
type ScoutAnswer = { facts: Fact[]; unfinished: string[] };
type Slice = { id: string; spec: string; context: string[] };
type Packet = { slices: Slice[] };
type Report = { applied: string[]; notes: string };
/** A path's content as git stores it. A missing path is mode 000000 with the zero id. */
type Blob = { mode: string; blob: string };
export type Baseline = {
  root: string;
  head: string;
  /** Every path dirty at the start, with its content written into git so it can be restored. */
  dirty: Record<string, Blob>;
};
export type Entry = Blob & { path: string; diff: string };
/** The run's change as content-addressed blobs. Verification, approval and the commit all name
 *  `id`; `land` commits exactly these blobs on top of `head` and nothing else. */
export type Changeset = {
  id: string;
  head: string;
  headNow: string;
  entries: Entry[];
  /** Paths dirty before the run whose content the run changed (or reverted). */
  overlaps: string[];
  /** Paths the changeset cannot carry (submodules, directories). */
  unsupported: string[];
};
export type Evidence = {
  changeset: Changeset;
  commands: Array<{
    id: string;
    command: string;
    exitCode: number;
    tail: string;
  }>;
  /** The changeset id captured again after the command checks ran. */
  afterChecks: string;
};
type JevAnswer = { choice: string; probabilities: Record<string, number> };
export type Judgments = {
  model: string;
  points: Array<{ id: string; point: string } & JevAnswer>;
  files: Array<{ path: string } & JevAnswer>;
};
export type Verdict = {
  next: "review" | "blocked";
  failures: string[];
  screen: Acceptance[];
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SLICES = path.resolve(HERE, "../scripts/slices.py");
const APPLY = path.join(HERE, "apply_edits.py");
const FLASH = "gemini-3.8-flash";
const NEON = "gemini-4-neon";
const READ_TOOLS = [
  "read_file",
  "view_file",
  "grep_search",
  "list_dir",
  "find_by_name",
  "run_command(rg)",
  "run_command(wc)",
  "run_command(git)",
];
const EXCERPT_RADIUS = 40;
const EXCERPT_BUDGET = 120_000;
const FILE_DIFF_BUDGET = 16_000;
const JUDGE_DIFF_BUDGET = 48_000;
const CHECKS: Check[] = ["command", "judgment", "screen"];

const repoOf = (input: unknown) =>
  path.resolve((input as Input).repo ?? process.cwd());
const runDir = (runId: string) => {
  const dir = path.join(os.homedir(), ".pi/agent/loop-runs", runId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const save = (dir: string, name: string, value: unknown) =>
  fs.writeFileSync(
    path.join(dir, name),
    typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`,
  );
const noteOf = (decision: unknown, field: string): string | undefined =>
  (decision as { input?: Record<string, string> } | undefined)?.input?.[field];

const DEBRIEF = `{ "calls": [{ "call": "what you ran", "why": "reason", "result": "what it returned, or nothing found" }], "noticed": ["found but not asked for"], "cut": ["what you would skip next time"] }`;
const FACT = `{ "claim": "one fact in one sentence", "path": "repo-relative path", "line": 123, "text": "the exact line" }`;

const choicesApprove = defineHumanChoices({
  approve: choice({ label: "Run it" }),
  revise: choice({
    label: "Revise the plan",
    input: textInput({ name: "notes", prompt: "What should change?" }),
  }),
  stop: choice({ label: "Stop" }),
});
const choicesReview = defineHumanChoices({
  land: choice({ label: "Land it (commit and push)" }),
  revise: choice({
    label: "Send notes to the integrator",
    input: textInput({ name: "notes", prompt: "What is wrong?" }),
  }),
  stop: choice({ label: "Stop" }),
});
const choicesBlocked = defineHumanChoices({
  retry: choice({
    label: "Retry integration",
    input: textInput({ name: "notes", prompt: "What should it try?" }),
  }),
  stop: choice({ label: "Stop" }),
});

export default defineWorkflow({
  name: "loop",
  title: ({ input }) => `loop: ${(input as Input).task}`,
  input: (raw: unknown) => {
    const value = (
      typeof raw === "string" ? { task: raw } : raw
    ) as Partial<Input>;
    if (typeof value?.task !== "string" || !value.task.trim()) {
      throw new Error(
        "loop needs a task: /flow loop.workflow.ts <what you want changed>",
      );
    }
    return {
      task: value.task.trim(),
      ...(value.repo ? { repo: value.repo } : {}),
    };
  },
  startAt: "baseline",
  maxSteps: 80,
  nodes: {
    baseline: compute({
      run: ({ input, state }) => {
        const b = takeBaseline(repoOf(input));
        save(runDir(state.runId), "baseline.json", b);
        return b;
      },
    }),
    plan: agent({
      agent: "agy",
      model: FLASH,
      allowedTools: READ_TOOLS,
      maxToolCalls: 15,
      timeoutMs: 10 * 60_000,
      prompt: ({ input, outputs }) => {
        const notes = noteOf(outputs.approve, "notes");
        const previous = outputs.plan as Plan | undefined;
        return [
          "You plan one code change in the repository in the current folder. You do not change anything.",
          "",
          `The change, in the operator's words: ${(input as Input).task}`,
          ...(notes && previous
            ? [
                "",
                "Your previous plan:",
                JSON.stringify(previous, null, 2),
                "",
                `The operator's notes on it: ${notes}`,
              ]
            : []),
          "",
          "Read only as much of the repository as you need to propose the run:",
          "- objective: the change in plain words, with the sentence that says when it is done.",
          "- questions: 1 to 4 narrow factual questions whose answers the code writer needs and cannot guess (where something is defined, which call sites must change, which tests cover it). Each names where to look.",
          "- acceptance: 1 to 6 points, each one thing the operator would check to call the change done, taken from their words. Each says how it is checked:",
          "  - `command`: a shell command run in the repository whose exit code decides it (a build, a narrow test, a grep). Give it in `command`.",
          "  - `judgment`: decided by reading the change itself (the diff).",
          "  - `screen`: only visible by running the program; the operator checks it.",
          "  The workflow checks these itself after the change is made; the agent that makes the change does not decide them.",
          "- language: the main language of the files that will change.",
          "",
          "Prefer one `rg -n` search over many file reads. Submit when you can fill every field.",
        ].join("\n");
      },
      expectedOutput: `{ "objective": "text", "questions": [{ "id": "kebab-case", "question": "text", "where": "paths or globs" }], "acceptance": [{ "id": "kebab-case", "point": "text", "check": "command", "command": "cargo test -p crate name" }, { "id": "kebab-case", "point": "text", "check": "judgment" }], "language": "rust" }`,
      validate: (output) => {
        const plan = output as Plan;
        if (
          !plan?.objective ||
          !Array.isArray(plan.questions) ||
          !Array.isArray(plan.acceptance)
        ) {
          throw new Error("objective, questions and acceptance are required");
        }
        if (plan.questions.length < 1 || plan.questions.length > 4) {
          throw new Error("give 1 to 4 questions");
        }
        if (plan.acceptance.length < 1 || plan.acceptance.length > 6) {
          throw new Error("give 1 to 6 acceptance points");
        }
        for (const a of plan.acceptance) {
          if (!a?.id || !a.point?.trim() || !CHECKS.includes(a.check)) {
            throw new Error(
              `acceptance ${JSON.stringify(a?.id)} needs an id, a point, and check command, judgment or screen`,
            );
          }
          if (a.check === "command" && !a.command?.trim()) {
            throw new Error(
              `acceptance ${a.id} is a command check without a command`,
            );
          }
        }
        return plan;
      },
    }),
    approve: humanDecision({
      audience: "operator",
      choices: choicesApprove,
      request: ({ outputs }: { outputs: Record<string, unknown> }) => {
        const plan = outputs.plan as Plan;
        return {
          title: "Approve the run plan",
          subject: plan,
          presentation: {
            schema: "pi-workflows.decision-presentation.v1",
            summary: plan.objective,
            blocks: [
              { kind: "section" as const, title: "Scout questions" },
              {
                kind: "bullets" as const,
                items: plan.questions.map((q) => `${q.question} (${q.where})`),
              },
              {
                kind: "section" as const,
                title: "Acceptance points (checked by the workflow)",
              },
              {
                kind: "bullets" as const,
                items: plan.acceptance.map(
                  (a) =>
                    `${a.point} [${a.check}${a.command ? `: ${a.command}` : ""}]`,
                ),
              },
            ],
          },
        };
      },
    }),
    next_scout: compute({
      run: ({ outputs }) => {
        const plan = outputs.plan as Plan;
        const done = ((outputs.collect as ScoutAnswer[] | undefined) ?? [])
          .length;
        return done < plan.questions.length
          ? { next: "scout", question: plan.questions[done] }
          : { next: "done" };
      },
    }),
    scout: agent({
      agent: "agy",
      model: FLASH,
      allowedTools: READ_TOOLS,
      maxToolCalls: 12,
      timeoutMs: 10 * 60_000,
      prompt: ({ input, outputs }) => {
        const q = (outputs.next_scout as { question: Question }).question;
        return [
          "You answer one factual question about the repository in the current folder. You do not change anything.",
          "",
          `The change being prepared: ${(outputs.plan as Plan).objective}`,
          `(The operator asked: ${(input as Input).task})`,
          "",
          `Question: ${q.question}`,
          `Where to look: ${q.where}`,
          "",
          "How to work:",
          "- Prefer one `rg -n` search over many file reads.",
          "- Every fact cites one line: its repo-relative path, line number, and the line exactly as it appears.",
          "- When you have the answer, or the calls run out, submit what you have and list what you could not finish in `unfinished`.",
          "- Fill in `debrief`: each call, why, and what it returned, including searches that found nothing.",
        ].join("\n");
      },
      expectedOutput: `{ "facts": [${FACT}], "unfinished": ["what you could not check"], "debrief": ${DEBRIEF} }`,
    }),
    collect: compute({
      run: ({ outputs }) => [
        ...((outputs.collect as ScoutAnswer[] | undefined) ?? []),
        outputs.scout as ScoutAnswer,
      ],
    }),
    facts: compute({
      run: ({ input, outputs, state }) => {
        const repo = repoOf(input);
        const dir = runDir(state.runId);
        const answers = outputs.collect as ScoutAnswer[];
        const checked: Fact[] = [];
        const mismatched: Fact[] = [];
        const lines = new Map<string, string[]>();
        const read = (rel: string) => {
          if (!lines.has(rel)) {
            const file = path.resolve(repo, rel);
            lines.set(
              rel,
              file.startsWith(repo) && fs.existsSync(file)
                ? fs.readFileSync(file, "utf8").split("\n")
                : [],
            );
          }
          return lines.get(rel) ?? [];
        };
        for (const fact of answers.flatMap((a) => a.facts ?? [])) {
          const actual = read(fact.path)[fact.line - 1];
          (actual !== undefined && actual.trim() === String(fact.text).trim()
            ? checked
            : mismatched
          ).push(fact);
        }
        // Excerpts: a window around every checked line, merged per file, numbered, within a budget.
        const windows = new Map<string, Array<[number, number]>>();
        for (const f of checked) {
          const total = read(f.path).length;
          const list = windows.get(f.path) ?? [];
          list.push([
            Math.max(1, f.line - EXCERPT_RADIUS),
            Math.min(total, f.line + EXCERPT_RADIUS),
          ]);
          windows.set(f.path, list);
        }
        const blocks: string[] = [];
        let used = 0;
        for (const [rel, list] of windows) {
          list.sort((a, b) => a[0] - b[0]);
          const merged: Array<[number, number]> = [];
          for (const w of list) {
            const last = merged.at(-1);
            if (last && w[0] <= last[1] + 1) last[1] = Math.max(last[1], w[1]);
            else merged.push([...w]);
          }
          for (const [a, b] of merged) {
            const body = read(rel)
              .slice(a - 1, b)
              .map((l, i) => `${String(a + i).padStart(5)}  ${l}`)
              .join("\n");
            if (used + body.length > EXCERPT_BUDGET) continue;
            used += body.length;
            blocks.push(`### ${rel}#L${a}-${b}\n\`\`\`\n${body}\n\`\`\``);
          }
        }
        const factsText = checked
          .map(
            (f) =>
              `- ${f.claim} (\`${f.path}:${f.line}\`: \`${f.text.trim()}\`)`,
          )
          .join("\n");
        save(dir, "facts.md", `${factsText}\n`);
        save(dir, "excerpts.md", blocks.join("\n\n"));
        save(dir, "scouts.json", answers);
        return {
          checked: checked.length,
          mismatched: mismatched.length,
          mismatches: mismatched,
          unfinished: answers.flatMap((a) => a.unfinished ?? []),
          excerpts: blocks.length,
        };
      },
    }),
    write: agent({
      agent: "agy",
      model: FLASH,
      allowedTools: [],
      maxToolCalls: 1,
      timeoutMs: 15 * 60_000,
      prompt: ({ outputs, state }) => {
        const dir = runDir(state.runId);
        const plan = outputs.plan as Plan;
        return [
          "You write task packets for one-shot code workers. You do not implement the change and you have no tools: everything you know is below.",
          "",
          "Each worker receives exactly: the source line ranges you list in `context`, and the `spec` you write. It has no tools, cannot ask questions, and returns an exact old/new edit list against those ranges. The edit-list format is added for it; do not write it.",
          "",
          `Objective: ${plan.objective}`,
          `Language: ${plan.language}.`,
          "Acceptance points the workflow will check after integration:",
          ...plan.acceptance.map((a) => `- ${a.point} [${a.check}]`),
          "",
          "Checked facts (every quoted line matched the file):",
          fs.readFileSync(path.join(dir, "facts.md"), "utf8"),
          "Source excerpts (numbered lines):",
          fs.readFileSync(path.join(dir, "excerpts.md"), "utf8"),
          "",
          "Split the change into 1 to 4 slices that touch different code, so they can be built at the same time. For each slice:",
          "- id: kebab-case.",
          "- context: the line ranges the worker needs, as `path#Lstart-end`, taken from the excerpts above; include every line it must edit plus enough around it to copy exact anchors.",
          "- spec: the complete task text: which functions, types and tests it owns and must not touch, the goal with its acceptance sentence, and the exact change. Name only code that appears in the excerpts.",
        ].join("\n");
      },
      expectedOutput: `{ "slices": [{ "id": "kebab-case", "context": ["src/file.rs#L120-180"], "spec": "complete task text" }] }`,
      validate: (output, { input }) => {
        const packet = output as Packet;
        const repo = repoOf(input);
        if (
          !Array.isArray(packet?.slices) ||
          packet.slices.length < 1 ||
          packet.slices.length > 4
        ) {
          throw new Error("give 1 to 4 slices");
        }
        const ids = new Set<string>();
        for (const s of packet.slices) {
          if (!/^[a-z0-9][a-z0-9-]*$/.test(s.id ?? "") || ids.has(s.id)) {
            throw new Error(
              `slice id ${JSON.stringify(s.id)} must be unique kebab-case`,
            );
          }
          ids.add(s.id);
          if (
            !s.spec?.trim() ||
            !Array.isArray(s.context) ||
            s.context.length === 0
          ) {
            throw new Error(
              `slice ${s.id} needs a spec and at least one context range`,
            );
          }
          for (const c of s.context) {
            const m = /^(.+)#L(\d+)-(\d+)$/.exec(c);
            const file = m ? path.resolve(repo, m[1]) : "";
            if (!m || !file.startsWith(repo) || !fs.existsSync(file)) {
              throw new Error(
                `slice ${s.id}: context ${JSON.stringify(c)} must be path#Lstart-end of a file in the repository`,
              );
            }
            const total = fs.readFileSync(file, "utf8").split("\n").length;
            if (!(
              Number(m[2]) >= 1 &&
              Number(m[2]) <= Number(m[3]) &&
              Number(m[3]) <= total
            )) {
              throw new Error(
                `slice ${s.id}: ${c} is outside the file's ${total} lines`,
              );
            }
          }
        }
        return packet;
      },
    }),
    build: shell({
      timeoutMs: 20 * 60_000,
      effect: {
        type: "loop.build",
        request: ({ outputs }: { outputs: Record<string, unknown> }) =>
          outputs.write,
        recovery: "manual",
      },
      exec: ({ input, outputs, state }) => {
        const repo = repoOf(input);
        const dir = runDir(state.runId);
        const plan = outputs.plan as Plan;
        const packet = outputs.write as Packet;
        const fence =
          plan.language.toLowerCase().replace(/[^a-z0-9]/g, "") || "text";
        const tasks = packet.slices.map((s) => {
          const rel = `.piw-loop/${state.runId}/${s.id}.edits.md`;
          return {
            custom_id: s.id,
            context_files: s.context.map((c) => `repo:${c}`),
            output_files: [`repo:${rel}`],
            prompt: [
              `Slice ID: ${s.id}`,
              "",
              s.spec.trim(),
              "",
              EDIT_FORMAT.replaceAll("{fence}", fence),
              `Return exactly:\n=== FILE: ${rel} ===\n\`\`\`markdown\n<complete Markdown edit list>\n\`\`\``,
            ].join("\n"),
          };
        });
        const file = path.join(dir, "builders.py");
        save(
          dir,
          "builders.py",
          `REPOS = ${JSON.stringify({ repo })}\nSYSTEM = ${JSON.stringify(BUILDER_SYSTEM)}\nTASKS = ${JSON.stringify(tasks, null, 2)}\n`,
        );
        return {
          command: "python3",
          args: [
            SLICES,
            "acp",
            file,
            "--model",
            NEON,
            "--thought-level",
            "medium",
            "--timeout",
            "900",
            "--output",
            path.join(dir, "build"),
            ...(process.env.PIW_LOOP_DRY_BUILD === "1" ? ["--dry-run"] : []),
          ],
          cwd: dir,
          allowNonZeroExit: true,
          timeoutMs: 20 * 60_000,
        };
      },
      parse: (result, { input, outputs, state }) => {
        const staged = path.join(
          runDir(state.runId),
          "build",
          path.basename(repoOf(input)),
          ".piw-loop",
          state.runId,
        );
        const slices = (outputs.write as Packet).slices.map((s) => s.id);
        const edits = slices
          .map((id) => path.join(staged, `${id}.edits.md`))
          .filter((f) => fs.existsSync(f));
        return {
          exitCode: result.exitCode,
          edits,
          missing: slices.filter(
            (id) => !edits.some((f) => f.endsWith(`/${id}.edits.md`)),
          ),
        };
      },
    }),
    integrate: agent({
      agent: "claude",
      model: "sonnet",
      allowedTools: ["Read", "Edit", "Write", "Bash", "Grep", "Glob"],
      timeoutMs: 45 * 60_000,
      prompt: ({ input, outputs }) => {
        const plan = outputs.plan as Plan;
        const build = outputs.build as { edits: string[]; missing: string[] };
        const previous = outputs.integrate as Report | undefined;
        const verdict = outputs.verdict as Verdict | undefined;
        const notes = noteOf(
          verdict?.next === "blocked" ? outputs.blocked : outputs.review,
          "notes",
        );
        return [
          `You integrate one change into the repository at ${repoOf(input)}.`,
          "",
          `Objective: ${plan.objective}`,
          "",
          "Acceptance points:",
          ...plan.acceptance.map(
            (a) =>
              `- ${a.point}${a.command ? ` (checked with: ${a.command})` : ""}`,
          ),
          "",
          "After you finish, the workflow checks the result itself: it reads git for what changed, runs every command above, and has each point and each changed file judged independently. Your report is notes for the operator, not the verdict.",
          "",
          ...(previous
            ? [
                "You already worked on this. The workflow's checks failed on:",
                ...(verdict?.failures ?? []).map((f) => `- ${f}`),
                ...(notes ? ["", `The operator's notes: ${notes}`] : []),
                "",
                "Continue from the repository as it stands now; do not apply the edit lists again.",
              ]
            : [
                "Code workers returned exact old/new edit lists. Apply them first:",
                "```",
                `python3 ${APPLY} ${repoOf(input)} ${build.edits.join(" ")}`,
                "```",
                ...(build.missing.length
                  ? [
                      `These slices returned nothing; do their part yourself: ${build.missing.join(", ")}.`,
                    ]
                  : []),
                "If an edit does not apply, make that change by hand from the edit list.",
              ]),
          "",
          "Build and test as you go; fix what fails, staying inside the objective. Do not commit, push, or change git state, and do not weaken or skip tests to make them pass.",
        ].join("\n");
      },
      expectedOutput: `{ "applied": ["slice ids whose edits applied"], "notes": "what you changed by hand, what you ran, and anything the operator should look at" }`,
      validate: (output) => {
        const r = output as Report;
        if (typeof r?.notes !== "string") throw new Error("notes is required");
        return {
          applied: Array.isArray(r.applied) ? r.applied : [],
          notes: r.notes,
        };
      },
    }),
    evidence: compute({
      run: async ({ outputs, state }) => {
        const ev = await collectEvidence(
          outputs.baseline as Baseline,
          outputs.plan as Plan,
        );
        save(runDir(state.runId), "evidence.json", ev);
        return ev;
      },
    }),
    judge: compute({
      run: async ({ outputs, state }) => {
        const plan = outputs.plan as Plan;
        const ev = outputs.evidence as Evidence;
        const key = jevKey();
        let model = "";
        const ask = async (stateValue: unknown, question: unknown) => {
          const r = await askJev(key, stateValue, { q: question });
          model = r.model;
          return r.answers.q as JevAnswer;
        };
        const entries = ev.changeset.entries;
        const changes = clip(
          entries.map((c) => `### ${c.path}\n${c.diff}`).join("\n\n"),
          JUDGE_DIFF_BUDGET,
        );
        const points = plan.acceptance
          .filter((a) => a.check === "judgment")
          .map(async (a) => ({
            id: a.id,
            point: a.point,
            ...pick(
              await ask(
                { objective: plan.objective, point: a.point, changes },
                POINT_QUESTION,
              ),
            ),
          }));
        const files = entries.map(async (c) => ({
          path: c.path,
          ...pick(
            await ask(
              {
                objective: plan.objective,
                acceptance: plan.acceptance.map((a) => a.point),
                file: c.path,
                change: c.diff,
              },
              FILE_QUESTION,
            ),
          ),
        }));
        const judged: Judgments = {
          model: "",
          points: await Promise.all(points),
          files: await Promise.all(files),
        };
        judged.model = model;
        save(runDir(state.runId), "judgments.json", judged);
        return judged;
      },
    }),
    verdict: compute({
      run: ({ outputs, state }) => {
        const v = decide(
          outputs.plan as Plan,
          outputs.evidence as Evidence,
          outputs.judge as Judgments,
        );
        save(runDir(state.runId), "verdict.json", v);
        return v;
      },
    }),
    review: humanDecision({
      audience: "operator",
      choices: choicesReview,
      request: ({ outputs }: { outputs: Record<string, unknown> }) => {
        const ev = outputs.evidence as Evidence;
        const judged = outputs.judge as Judgments;
        const v = outputs.verdict as Verdict;
        const report = outputs.integrate as Report;
        const cs = ev.changeset;
        return {
          title:
            "The workflow's checks passed: run it end to end, then land it",
          subject: {
            changeset: cs.id,
            evidence: ev,
            judgments: judged,
            verdict: v,
          },
          presentation: {
            schema: "pi-workflows.decision-presentation.v1",
            summary: `Changeset ${cs.id.slice(0, 12)}: ${ev.commands.length} command checks exited 0, ${judged.points.length} points judged met, ${judged.files.length} changed files judged in scope (${judged.model}). Land commits exactly this changeset; edits made after this point stay uncommitted.`,
            blocks: [
              ...(v.screen.length
                ? [
                    {
                      kind: "section" as const,
                      title: "Check these on screen yourself",
                    },
                    {
                      kind: "bullets" as const,
                      items: v.screen.map((a) => a.point),
                    },
                  ]
                : []),
              { kind: "section" as const, title: "Command checks" },
              {
                kind: "bullets" as const,
                items: ev.commands.map(
                  (c) => `${c.command}: exit ${c.exitCode}`,
                ),
              },
              { kind: "section" as const, title: "Points" },
              {
                kind: "bullets" as const,
                items: judged.points.map(
                  (p) => `${p.point}: ${p.choice} (${fmt(p.probabilities)})`,
                ),
              },
              { kind: "section" as const, title: "The changeset (from git)" },
              {
                kind: "bullets" as const,
                items: cs.entries.map(
                  (c) =>
                    `${c.path}${c.blob === ZERO ? " (deleted)" : ""}: ${judged.files.find((f) => f.path === c.path)?.choice ?? "?"}`,
                ),
              },
              {
                kind: "section" as const,
                title: "Integrator's notes (not checked)",
              },
              { kind: "paragraph" as const, text: report.notes },
            ],
          },
        };
      },
    }),
    blocked: humanDecision({
      audience: "operator",
      choices: choicesBlocked,
      request: ({ outputs }: { outputs: Record<string, unknown> }) => {
        const ev = outputs.evidence as Evidence;
        const v = outputs.verdict as Verdict;
        const failed = ev.commands.filter((c) => c.exitCode !== 0);
        return {
          title: "The workflow's checks failed",
          subject: { evidence: ev, verdict: v },
          presentation: {
            schema: "pi-workflows.decision-presentation.v1",
            summary: `${v.failures.length} checks failed.`,
            blocks: [
              { kind: "bullets" as const, items: v.failures },
              ...failed.map((c) => ({
                kind: "paragraph" as const,
                text: `${c.command} (exit ${c.exitCode}):\n${c.tail}`,
              })),
              {
                kind: "section" as const,
                title: "Integrator's notes (not checked)",
              },
              {
                kind: "paragraph" as const,
                text: (outputs.integrate as Report).notes,
              },
            ],
          },
        };
      },
    }),
    land: shell({
      timeoutMs: 5 * 60_000,
      effect: {
        type: "git.push",
        request: ({ outputs }: { outputs: Record<string, unknown> }) => ({
          changeset: (outputs.evidence as Evidence).changeset.id,
        }),
        recovery: "manual",
      },
      exec: ({ input, outputs }) =>
        landCommand(
          outputs.baseline as Baseline,
          (outputs.evidence as Evidence).changeset,
          `${(input as Input).task}\n\n${(outputs.plan as Plan).objective}\n\nCo-authored-by: claude-code sonnet-5.5`,
        ),
      parse: (result) => JSON.parse(result.stdout),
    }),
    stopped: compute({ run: () => ({ stopped: true }) }),
  },
  edges: [
    { from: "baseline", to: "plan" },
    { from: "plan", to: "approve" },
    humanDecisionEdge({
      from: "approve",
      choices: choicesApprove,
      cases: { approve: "next_scout", revise: "plan", stop: "stopped" },
    }),
    {
      from: "next_scout",
      switch: { on: "$.next", cases: { scout: "scout", done: "facts" } },
    },
    { from: "scout", to: "collect" },
    { from: "collect", to: "next_scout" },
    { from: "facts", to: "write" },
    { from: "write", to: "build" },
    { from: "build", to: "integrate" },
    { from: "integrate", to: "evidence" },
    { from: "evidence", to: "judge" },
    { from: "judge", to: "verdict" },
    {
      from: "verdict",
      switch: { on: "$.next", cases: { review: "review", blocked: "blocked" } },
    },
    humanDecisionEdge({
      from: "review",
      choices: choicesReview,
      cases: { land: "land", revise: "integrate", stop: "stopped" },
    }),
    humanDecisionEdge({
      from: "blocked",
      choices: choicesBlocked,
      cases: { retry: "integrate", stop: "stopped" },
    }),
  ],
});

/** The workflow's rule. Every command check exits 0, every judgment point is judged met, every
 *  changed file is judged to serve the objective, and something changed. Anything else is blocked. */
export function decide(plan: Plan, ev: Evidence, judged: Judgments): Verdict {
  const failures: string[] = [];
  const cs = ev.changeset;
  if (cs.headNow !== cs.head)
    failures.push(
      `HEAD moved during the run (${cs.head.slice(0, 12)} -> ${cs.headNow.slice(0, 12)}); the changeset cannot be trusted.`,
    );
  for (const p of cs.overlaps)
    failures.push(
      `${p}: was already modified before the run and the run changed it; your edits and the run's cannot be told apart.`,
    );
  for (const p of cs.unsupported)
    failures.push(`${p}: is not a file the changeset can carry.`);
  if (cs.entries.length === 0) failures.push("The run changed no file.");
  if (ev.afterChecks !== cs.id)
    failures.push(
      "The command checks changed the working tree, so they did not check the changeset.",
    );
  for (const c of ev.commands) {
    if (c.exitCode !== 0)
      failures.push(`${c.id}: \`${c.command}\` exited ${c.exitCode}`);
  }
  for (const p of judged.points) {
    if (p.choice !== "met")
      failures.push(
        `${p.id}: judged ${p.choice} (${fmt(p.probabilities)}): ${p.point}`,
      );
  }
  for (const f of judged.files) {
    if (f.choice !== "serves")
      failures.push(`${f.path}: judged ${f.choice} (${fmt(f.probabilities)})`);
  }
  return {
    next: failures.length ? "blocked" : "review",
    failures,
    screen: plan.acceptance.filter((a) => a.check === "screen"),
  };
}

const POINT_QUESTION = {
  type: "choice",
  instructions:
    "`changes` is the diff an AI coding agent made in a repository for `objective`. Is `point` met by `changes`?",
  criteria: {
    met: "`changes` contains what `point` asks for.",
    not_met: "`changes` lacks what `point` asks for, or does something else.",
    unsure: "`changes` does not show enough to tell.",
  },
};
const FILE_QUESTION = {
  type: "choice",
  instructions:
    "`change` is the diff an AI coding agent made to `file` while working on `objective`, with `acceptance` as the points it must meet. What is this change?",
  criteria: {
    serves: "It is needed for `objective` or one of `acceptance`.",
    out_of_scope:
      "It changes something `objective` and `acceptance` do not ask for.",
    weakens_check: "It removes, skips or loosens a test, assertion or check.",
    unsure: "`change` does not show enough to tell.",
  },
};

const ZERO = "0".repeat(40);
const MISSING: Blob = { mode: "000000", blob: ZERO };
const LAND = path.join(HERE, "land_changeset.py");

function git(repo: string, args: string[], input?: string) {
  const r = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 << 20,
    input,
  });
  return { code: r.status ?? 1, stdout: r.stdout ?? "" };
}
const gitOk = (repo: string, args: string[], input?: string) => {
  const r = git(repo, args, input);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed in ${repo}`);
  return r.stdout.trim();
};

export function takeBaseline(repo: string): Baseline {
  const top = git(repo, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0)
    throw new Error(
      `${repo} is not a git checkout; the loop only works on git-tracked work`,
    );
  const root = top.stdout.trim();
  const dirty: Record<string, Blob> = {};
  for (const p of dirtyPaths(root)) dirty[p] = storeBlob(root, p);
  return { root, head: gitOk(root, ["rev-parse", "HEAD"]), dirty };
}

/** The changeset id: sha256 over HEAD and each entry's mode, blob and path, in entry order.
 *  land_changeset.py computes the same string and refuses a changeset whose id does not match. */
export function changesetId(
  head: string,
  entries: Array<Blob & { path: string }>,
) {
  const text = [
    head,
    ...entries.map((e) => `${e.mode} ${e.blob} ${e.path}`),
  ].join("\n");
  return createHash("sha256").update(text).digest("hex");
}

/** What the run changed, as blobs written into git. A path dirty before the run counts as an
 *  overlap when its content differs from the baseline in any way, including a revert. */
export function captureChangeset(base: Baseline): Changeset {
  const root = base.root;
  const paths = [
    ...new Set([...dirtyPaths(root), ...Object.keys(base.dirty)]),
  ].sort();
  const entries: Entry[] = [];
  const overlaps: string[] = [];
  const unsupported: string[] = [];
  for (const p of paths) {
    const now = storeBlob(root, p);
    if (now.mode === "unsupported") {
      unsupported.push(p);
      continue;
    }
    const before = base.dirty[p];
    if (before) {
      if (!same(before, now)) overlaps.push(p);
      continue;
    }
    const old = headBlob(root, base.head, p);
    if (same(old, now)) continue;
    entries.push({
      path: p,
      ...now,
      diff: clip(blobDiff(root, old, now), FILE_DIFF_BUDGET),
    });
  }
  const changes = entries.map(({ path, mode, blob }) => ({ path, mode, blob }));
  return {
    id: changesetId(base.head, changes),
    head: base.head,
    headNow: gitOk(root, ["rev-parse", "HEAD"]),
    entries,
    overlaps,
    unsupported,
  };
}

export async function collectEvidence(
  base: Baseline,
  plan: Plan,
): Promise<Evidence> {
  const changeset = captureChangeset(base);
  const commands: Evidence["commands"] = [];
  for (const a of plan.acceptance) {
    if (a.check !== "command" || !a.command) continue;
    const r = await runCommand(a.command, base.root, 20 * 60_000);
    commands.push({ id: a.id, command: a.command, ...r });
  }
  return { changeset, commands, afterChecks: captureChangeset(base).id };
}

export function landCommand(base: Baseline, cs: Changeset, message: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piw-land-"));
  const csFile = path.join(dir, "changeset.json");
  const changes = cs.entries.map(({ path, mode, blob }) => ({
    path,
    mode,
    blob,
  }));
  fs.writeFileSync(
    csFile,
    JSON.stringify({ id: cs.id, head: cs.head, entries: changes }),
  );
  fs.writeFileSync(path.join(dir, "message.txt"), message);
  return {
    command: "python3",
    args: ["-I", LAND, csFile, path.join(dir, "message.txt")],
    cwd: base.root,
  };
}

const same = (a: Blob, b: Blob) => a.mode === b.mode && a.blob === b.blob;

/** Write the path's current content into git and return its mode and blob id. */
function storeBlob(root: string, rel: string): Blob {
  const abs = path.join(root, rel);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return MISSING;
  }
  if (st.isSymbolicLink())
    return {
      mode: "120000",
      blob: gitOk(root, ["hash-object", "-w", "--stdin"], fs.readlinkSync(abs)),
    };
  if (!st.isFile()) return { mode: "unsupported", blob: ZERO };
  return {
    mode: st.mode & 0o111 ? "100755" : "100644",
    blob: gitOk(root, ["hash-object", "-w", "--", rel]),
  };
}

function headBlob(root: string, head: string, rel: string): Blob {
  const line = git(root, ["ls-tree", "-z", head, "--", rel]).stdout.split(
    "\0",
  )[0];
  if (!line) return MISSING;
  const [meta] = line.split("\t");
  const [mode, , blob] = meta.split(" ");
  return { mode, blob };
}

function blobDiff(root: string, old: Blob, now: Blob): string {
  const empty = gitOk(root, ["hash-object", "-w", "--stdin"], "");
  const a = old.blob === ZERO ? empty : old.blob;
  const b = now.blob === ZERO ? empty : now.blob;
  const note = old.mode !== now.mode ? `mode ${old.mode} -> ${now.mode}\n` : "";
  return note + git(root, ["diff", "--no-color", a, b]).stdout;
}

/** Paths git reports as modified, added, deleted or untracked, relative to the repository root. */
export function dirtyPaths(repo: string): string[] {
  const entries = git(repo, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]).stdout.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.length < 4) continue;
    paths.push(e.slice(3));
    if (e[0] === "R" || e[0] === "C") i++; // the next entry is the rename's source
  }
  return paths;
}

function runCommand(command: string, cwd: string, timeoutMs: number) {
  return new Promise<{ exitCode: number; tail: string }>((resolve) => {
    const child = spawn("sh", ["-c", command], { cwd });
    let out = "";
    const keep = (b: Buffer) => {
      out = (out + b.toString()).slice(-8000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? (signal ? 124 : 1), tail: out.slice(-4000) });
    });
  });
}

function jevKey(): string {
  const env = process.env.TYPESAFE_API_KEY ?? process.env.JEV_API_KEY;
  if (env) return env;
  const file = path.join(os.homedir(), ".config/typesafe/key");
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  const kc = spawnSync(
    "security",
    [
      "find-generic-password",
      "-s",
      "typesafe-jev-api-key",
      "-a",
      os.userInfo().username,
      "-w",
    ],
    { encoding: "utf8" },
  );
  if (kc.status === 0 && kc.stdout.trim()) return kc.stdout.trim();
  throw new Error(
    "No Jev key: set TYPESAFE_API_KEY or write ~/.config/typesafe/key",
  );
}

async function askJev(key: string, state: unknown, questions: unknown) {
  const res = await fetch("https://api.typesafe.ai/v1/systemone", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ model: "jev-latest", state, questions }),
  });
  if (!res.ok)
    throw new Error(
      `Jev answered ${res.status}: ${(await res.text()).slice(0, 500)}`,
    );
  return (await res.json()) as {
    model: string;
    answers: Record<string, unknown>;
  };
}

const pick = (a: JevAnswer) => ({
  choice: a.choice,
  probabilities: a.probabilities,
});
const fmt = (p: Record<string, number>) =>
  Object.entries(p)
    .map(([k, v]) => `${k} ${v.toFixed(2)}`)
    .join(", ");
const clip = (text: string, budget: number) =>
  text.length <= budget
    ? text
    : `${text.slice(0, budget)}\n[... ${text.length - budget} more characters cut]`;

const BUILDER_SYSTEM = `Use only the supplied packet. Do not use tools, read or write files, run commands, or dispatch other agents. Return exactly one file block with the specified path and fence language: the Markdown edit list in the format the task gives. Do not return placeholder code. Treat the attached excerpts as evidence; lines outside them are not available to you. No new dependencies.`;

const EDIT_FORMAT = `Edit list format. The file is Markdown. List the edits in application order; each edit has exactly this shape:

## Edit <N>: <short purpose>
Path: <repository-relative path>
OLD:
~~~{fence}
<existing lines copied verbatim from one attached excerpt>
~~~
NEW:
~~~{fence}
<complete replacement>
~~~

Rules:
- Copy OLD character for character from an attached excerpt, including indentation, blank lines and comments. OLD must occur exactly once in the file: include enough lines to be unique, normally the whole function or test.
- Every OLD quotes the original attached source, never the result of an earlier edit. No two OLD blocks overlap.
- To insert new code, quote a nearby existing anchor as OLD and give the anchor plus the new code as NEW.
- NEW is complete code with no "...", "unchanged" or elided bodies.
- Inside the file use only ~~~ fences, never triple backticks.
- Never edit code outside the attached excerpts. If the change needs that, add a final "## Coordinator follow-ups" section naming each location and reason.
`;
