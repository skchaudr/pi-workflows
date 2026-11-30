import fs from "node:fs";
import path from "node:path";
import { agent, compute, defineWorkflow } from "@osolmaz/pi-workflows";

/**
 * Stage 1 of the agent-turn-colour example: two scouts, one question each, on agy (Gemini 3.8
 * Flash) with read-only tools and a tool-call limit the step enforces before each call runs.
 *
 * Start:
 *   pi-workflows start scouts.workflow.ts --cwd <grok-build checkout at 04f8c309> \
 *     --input '{"outDir": "<this folder>"}'
 *
 * The last step writes each scout's accepted answer to <outDir>/<scout>.answer.json; check_facts.py
 * then compares every cited line with the checkout.
 */

type Input = { outDir: string };

const READ_TOOLS = ["read_file", "view_file", "grep_search", "list_dir", "find_by_name"];
const MODEL = "gemini-3.8-flash";

const RULES = [
  "Rules:",
  "- Use only the tools you need. A rejected tool call is final; do not retry it.",
  "- Quote each cited line exactly as it appears in the file.",
  "- When you have the answer, or the tool calls run out, submit what you have and list anything you could not finish in `unfinished`.",
].join("\n");

const FACT_SHAPE = `{ "path": "repository-relative path", "line": 123, "text": "the exact line" }`;

const PALETTE = [
  "You are answering one factual question about the Rust repository in the current folder.",
  "",
  "Question: in the pager's shipped colour themes, which pairs of the fields below have the same colour within the same theme?",
  "",
  "Fields: every field of the struct `Theme` (crates/codegen/xai-grok-pager-render/src/theme/tokyonight.rs, from line 46) whose name starts with `accent_`, plus `gray`, `gray_dim` and `warning`.",
  "Shipped themes: the constructors listed in `fn every_theme()` in the same file (line 442).",
  "Two fields have the same colour when their values are the same `rgb(...)` or the same named constant.",
  "",
  RULES,
].join("\n");

const LITERALS = [
  "You are answering one factual question about the Rust repository in the current folder.",
  "",
  "Question: which struct literals of `RowExtra` must change when a new field is added to `RowExtra`?",
  "",
  "`RowExtra` is defined in crates/codegen/xai-grok-pager/src/views/acpx_modal/ledger.rs. A literal must change when it lists its fields without ending in a `..` struct update. Search the crate crates/codegen/xai-grok-pager.",
  "",
  RULES,
].join("\n");

export default defineWorkflow({
  name: "agent-turn-colour-scouts",
  startAt: "palette",
  nodes: {
    palette: agent({
      agent: "agy",
      model: MODEL,
      allowedTools: READ_TOOLS,
      maxToolCalls: 20,
      timeoutMs: 10 * 60_000,
      prompt: () => PALETTE,
      expectedOutput: `{ "pairs": [{ "fields": ["accent_a", "accent_b"], "themes": ["theme constructor name"], "facts": [${FACT_SHAPE}] }], "unfinished": ["what you could not check"] }`,
    }),
    literals: agent({
      agent: "agy",
      model: MODEL,
      allowedTools: READ_TOOLS,
      maxToolCalls: 12,
      timeoutMs: 10 * 60_000,
      prompt: () => LITERALS,
      expectedOutput: `{ "count": 0, "literals": [{ "fact": ${FACT_SHAPE}, "testCode": true }], "unfinished": ["what you could not check"] }`,
    }),
    save: compute({
      run: ({ input, outputs }) => {
        const { outDir } = input as Input;
        for (const scout of ["palette", "literals"] as const) {
          fs.writeFileSync(
            path.join(outDir, `${scout}.answer.json`),
            `${JSON.stringify(outputs[scout], null, 2)}\n`,
          );
        }
        return { saved: ["palette", "literals"] };
      },
    }),
  },
  edges: [
    { from: "palette", to: "literals" },
    { from: "literals", to: "save" },
  ],
});
