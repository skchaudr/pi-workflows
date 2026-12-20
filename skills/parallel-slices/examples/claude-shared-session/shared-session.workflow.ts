import { agent, defineWorkflow } from "@osolmaz/pi-workflows";

/**
 * Claude shared session: scout and build run in ONE Claude Code session (`session: "work"`), review
 * runs in a fresh one. Each step keeps its own tools and tool-call budget.
 *
 *   scout   reads docs/CLAUDE_HARNESS.md and src/server/acpx-executor.ts and reports the line
 *           references in the doc's "What a Claude step controls today" list that no longer point at
 *           the code the doc says they do.
 *   build   may only Write. It cannot read the doc or the source, so the corrections it writes to
 *           the scratch file can come only from what the scout step learned in the same session.
 *   review  is a fresh session with Read only; it checks the scratch file against the source.
 *
 * Start (from this checkout, on a server built from it):
 *   pi-workflows start skills/parallel-slices/examples/claude-shared-session/shared-session.workflow.ts --cwd <this checkout>
 *
 * Writes only `.piw-scratch/claude-shared-session/corrections.md` in the checkout; delete it afterwards.
 */

const SCRATCH = ".piw-scratch/claude-shared-session/corrections.md";

type Finding = { cited: string; says: string; actual: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export default defineWorkflow({
  name: "claude-shared-session",
  startAt: "scout",
  nodes: {
    scout: agent({
      agent: "claude",
      model: "haiku",
      session: "work",
      allowedTools: ["Read", "Grep"],
      maxToolCalls: 8,
      timeoutMs: 6 * 60_000,
      prompt: () =>
        [
          "The list under `## What a Claude step controls today` in docs/CLAUDE_HARNESS.md cites lines of",
          "src/server/acpx-executor.ts (for example `acpx-executor.ts:312`). Find which of those citations no",
          "longer point at the code the doc says they do, and where that code is now.",
          "",
          "You will be asked in the next step to write what you found into a file, and you will not be able to",
          "read the doc or the source then. Keep the exact citations and the exact current line numbers.",
          "Submit the findings; do not write any file in this step.",
        ].join("\n"),
      expectedOutput: `{ "findings": [{ "cited": "the citation as the doc writes it", "says": "what the doc says is at that line", "actual": "path:line where that code is now" }] }`,
      validate: (output) => {
        const findings = isRecord(output) ? output.findings : undefined;
        if (!Array.isArray(findings) || findings.length === 0) {
          throw new Error("findings must be a nonempty list; report at least one stale citation");
        }
        for (const finding of findings as Finding[]) {
          if (![finding?.cited, finding?.says, finding?.actual].every((t) => typeof t === "string" && t !== "")) {
            throw new Error("every finding needs nonempty cited, says and actual text");
          }
        }
        return { findings };
      },
    }),
    build: agent({
      agent: "claude",
      model: "haiku",
      session: "work",
      allowedTools: ["Write"],
      maxToolCalls: 2,
      timeoutMs: 4 * 60_000,
      prompt: () =>
        [
          `Write the corrections you found in the previous step to the file ${SCRATCH} in the current folder.`,
          "One line per finding: `<cited> -> <actual>: <says>`. Use only what you learned in the previous step;",
          "you may not read any file in this step. Write the file once, then submit the number of lines written.",
        ].join("\n"),
      expectedOutput: `{ "file": "${SCRATCH}", "lines": 0 }`,
      validate: (output) => {
        if (!isRecord(output) || output.file !== SCRATCH || !Number.isInteger(output.lines) || (output.lines as number) < 1) {
          throw new Error(`submit { "file": "${SCRATCH}", "lines": <number of lines written, at least 1> }`);
        }
        return { file: SCRATCH, lines: output.lines };
      },
    }),
    review: agent({
      agent: "claude",
      model: "haiku",
      allowedTools: ["Read"],
      maxToolCalls: 8,
      timeoutMs: 6 * 60_000,
      prompt: ({ outputs }) =>
        [
          `Read ${SCRATCH} and check each line against src/server/acpx-executor.ts: does the \`actual\``,
          "path:line hold the code the line says is there? Read the source around each cited line.",
          "",
          `The build step reported: ${JSON.stringify(outputs.build)}`,
          "Submit pass when every line holds, fail otherwise, and list the lines that do not.",
        ].join("\n"),
      expectedOutput: `{ "verdict": "pass" | "fail", "checked": 0, "wrong": ["the line text"] }`,
      validate: (output) => {
        if (!isRecord(output) || (output.verdict !== "pass" && output.verdict !== "fail") || !Array.isArray(output.wrong)) {
          throw new Error(`submit { "verdict": "pass" | "fail", "checked": <number>, "wrong": [...] }`);
        }
        return output;
      },
    }),
  },
  edges: [
    { from: "scout", to: "build" },
    { from: "build", to: "review" },
  ],
});
