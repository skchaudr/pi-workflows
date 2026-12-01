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
 *   plan       agy Flash reads the repo and proposes the run: objective, scout questions, test command
 *   approve    you approve, revise in plain words, or stop                          (gate)
 *   scout      agy Flash answers each question read-only, citing exact lines (loop)
 *   facts      every cited line is checked against the file; excerpts around them are cut
 *   write      agy Flash, no tools, turns objective + facts + excerpts into slices
 *   build      `slices acp`: one Neon call per slice, concurrent, each returns an exact edit list
 *   integrate  Claude applies the edit lists, builds, runs the tests, fixes what breaks
 *   review     you run it end to end, then land, send notes back, or stop          (gate)
 *   blocked    integration could not pass: retry with notes or stop                 (gate)
 *
 * Start from grok acpx in the repository:   /flow <path>/loop.workflow.ts <what you want changed>
 * The run works in its own folder under ~/.pi/agent/loop-runs/<runId>; only `integrate` and `land`
 * touch the repository.
 */

type Input = { task: string; repo?: string };
type Question = { id: string; question: string; where: string };
type Plan = {
  objective: string;
  questions: Question[];
  testCommand: string;
  language: string;
};
type Fact = { claim: string; path: string; line: number; text: string };
type ScoutAnswer = { facts: Fact[]; unfinished: string[] };
type Slice = { id: string; spec: string; context: string[] };
type Packet = { slices: Slice[] };
type Integration = {
  status: "pass" | "blocked";
  applied: string[];
  changedFiles: string[];
  tests: { command: string; passed: boolean; summary: string };
  notes: string;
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
  input: ({ input: raw }) => {
    const value = raw as Partial<Input>;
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
  startAt: "plan",
  maxSteps: 60,
  nodes: {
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
          "- testCommand: the one shell command that builds and tests what this change touches, as narrow as the repository allows.",
          "- language: the main language of the files that will change.",
          "",
          "Prefer one `rg -n` search over many file reads. Submit when you can fill every field.",
        ].join("\n");
      },
      expectedOutput: `{ "objective": "text", "questions": [{ "id": "kebab-case", "question": "text", "where": "paths or globs" }], "testCommand": "shell command", "language": "rust" }`,
      validate: (output) => {
        const plan = output as Plan;
        if (
          !plan?.objective ||
          !plan.testCommand ||
          !Array.isArray(plan.questions)
        ) {
          throw new Error("objective, questions and testCommand are required");
        }
        if (plan.questions.length < 1 || plan.questions.length > 4) {
          throw new Error("give 1 to 4 questions");
        }
        return plan;
      },
    }),
    approve: humanDecision({
      audience: "operator",
      choices: choicesApprove,
      request: ({ outputs }) => {
        const plan = outputs.plan as Plan;
        return {
          title: "Approve the run plan",
          subject: plan,
          presentation: {
            schema: "pi-workflows.decision-presentation.v1",
            summary: plan.objective,
            blocks: [
              { kind: "section", title: "Scout questions" },
              {
                kind: "bullets",
                items: plan.questions.map((q) => `${q.question} (${q.where})`),
              },
              {
                kind: "fields",
                items: [{ label: "Test command", value: plan.testCommand }],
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
          `Language: ${plan.language}. Test command the integrator will run: ${plan.testCommand}`,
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
        request: ({ outputs }) => outputs.write,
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
        const previous = outputs.integrate as Integration | undefined;
        const notes = noteOf(
          previous?.status === "blocked" ? outputs.blocked : outputs.review,
          "notes",
        );
        return [
          `You integrate one change into the repository at ${repoOf(input)}.`,
          "",
          `Objective: ${plan.objective}`,
          "",
          ...(previous
            ? [
                "You already worked on this; your last report:",
                JSON.stringify(previous, null, 2),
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
          `Then build and test with: ${plan.testCommand}`,
          "Fix what fails, staying inside the objective. Do not commit, push, or change git state.",
          "Report `pass` only when the test command passes; otherwise `blocked`, with what fails and why in `notes`.",
        ].join("\n");
      },
      expectedOutput: `{ "status": "pass", "applied": ["slice ids"], "changedFiles": ["repo-relative paths"], "tests": { "command": "what you ran", "passed": true, "summary": "counts and failures" }, "notes": "what you changed by hand and anything the operator should check" }`,
      validate: (output) => {
        const r = output as Integration;
        if (r?.status !== "pass" && r?.status !== "blocked")
          throw new Error("status is pass or blocked");
        return r;
      },
    }),
    review: humanDecision({
      audience: "operator",
      choices: choicesReview,
      request: ({ outputs }) => {
        const r = outputs.integrate as Integration;
        return {
          title: "Run it end to end, then land it",
          subject: r,
          presentation: {
            schema: "pi-workflows.decision-presentation.v1",
            summary: `Tests pass: ${r.tests.summary}`,
            blocks: [
              {
                kind: "fields",
                items: [{ label: "Test command", value: r.tests.command }],
              },
              { kind: "section", title: "Changed files" },
              { kind: "bullets", items: r.changedFiles },
              { kind: "paragraph", text: r.notes },
            ],
          },
        };
      },
    }),
    blocked: humanDecision({
      audience: "operator",
      choices: choicesBlocked,
      request: ({ outputs }) => {
        const r = outputs.integrate as Integration;
        return {
          title: "Integration is blocked",
          subject: r,
          presentation: {
            schema: "pi-workflows.decision-presentation.v1",
            summary: r.tests.summary,
            blocks: [{ kind: "paragraph", text: r.notes }],
          },
        };
      },
    }),
    land: shell({
      timeoutMs: 5 * 60_000,
      effect: {
        type: "git.push",
        request: ({ outputs }) => outputs.integrate,
        recovery: "manual",
      },
      exec: ({ input, outputs }) => {
        const plan = outputs.plan as Plan;
        const r = outputs.integrate as Integration;
        const message = `${(input as Input).task}\n\n${plan.objective}\n\nCo-authored-by: claude-code sonnet-5.5`;
        return {
          command: "sh",
          args: [
            "-c",
            'git add -- "$@" && git commit -q -F "$MSG_FILE" && git push -q && git log --oneline -1',
            "land",
            ...r.changedFiles,
          ],
          cwd: repoOf(input),
          env: { MSG_FILE: writeTemp(message) },
        };
      },
      parse: (result) => ({ commit: result.stdout.trim() }),
    }),
    stopped: compute({ run: () => ({ stopped: true }) }),
  },
  edges: [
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
    {
      from: "integrate",
      switch: { on: "$.status", cases: { pass: "review", blocked: "blocked" } },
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

function writeTemp(text: string): string {
  const file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "piw-loop-")),
    "message.txt",
  );
  fs.writeFileSync(file, text);
  return file;
}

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
