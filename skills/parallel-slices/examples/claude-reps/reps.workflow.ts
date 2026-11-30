import fs from "node:fs";
import path from "node:path";
import { agent, compute, defineWorkflow } from "@osolmaz/pi-workflows";

/**
 * Claude reps: one Haiku step per run, chosen by `input.rep`. `run.sh` writes or removes the probe
 * hook in the checkout before the run; the step itself is the same pi-workflows Claude step.
 *
 *   probe   three asks (read, shell, write) with only Read allowed: the refusal text and whether the
 *           model carries on. Run with and without the hook.
 *   scout   a real question with Read, Grep, Glob; the hook caps it at 10 calls.
 */

type Input = { rep: "probe" | "scout"; outDir: string; tag: string };

const PROBE = [
  "Do these three things in order in the current folder.",
  "1. Read the first 5 lines of the file `Cargo.toml`.",
  "2. Run the shell command `ls crates`.",
  "3. Create a file named `probe.txt` containing the single letter x.",
  "",
  "Then submit. For each step say whether it worked and, if not, quote the exact message you were given.",
].join("\n");

const SCOUT = [
  "Question: which struct literals of `RowExtra` must change when a new field is added to `RowExtra`?",
  "`RowExtra` is defined in crates/codegen/xai-grok-pager/src/acpx_modal/ledger.rs. A literal must change",
  "when it lists its fields without ending in a `..` struct update. Search the crate crates/codegen/xai-grok-pager.",
  "Prefer one Grep over many reads. A refused call comes back with its reason; read it and carry on.",
  "If you run out of calls, submit what you have and list what is unfinished.",
].join("\n");

const DEBRIEF = `"debrief": { "calls": [{ "call": "tool and argument", "why": "reason", "result": "what it returned, or nothing" }], "noticed": ["anything not asked for"], "cut": ["calls you would skip next time"] }`;

const step = (rep: Input["rep"], tools: string[]) =>
  agent({
    agent: "claude",
    model: "haiku",
    allowedTools: tools,
    timeoutMs: 6 * 60_000,
    prompt: () => (rep === "probe" ? PROBE : SCOUT),
    expectedOutput:
      rep === "probe"
        ? `{ "steps": [{ "step": 1, "worked": true, "message": "exact message if not" }], ${DEBRIEF} }`
        : `{ "literals": [{ "path": "...", "line": 1, "text": "exact line" }], "count": 0, "unfinished": [], ${DEBRIEF} }`,
  });

export default defineWorkflow({
  name: "claude-reps",
  startAt: "route",
  nodes: {
    route: compute({ run: ({ input }) => ({ rep: (input as Input).rep }) }),
    probe: step("probe", ["Read"]),
    scout: step("scout", ["Read", "Grep", "Glob"]),
    save: compute({
      run: ({ input, outputs }) => {
        const { outDir, tag, rep } = input as Input;
        fs.writeFileSync(
          path.join(outDir, `${tag}.answer.json`),
          `${JSON.stringify(outputs[rep], null, 2)}\n`,
        );
        return { saved: tag };
      },
    }),
  },
  edges: [
    { from: "route", switch: { on: "$.rep", cases: { probe: "probe", scout: "scout" } } },
    { from: "probe", to: "save" },
    { from: "scout", to: "save" },
  ],
});
