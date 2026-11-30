import fs from "node:fs";
import path from "node:path";
import { agent, compute, defineWorkflow } from "@osolmaz/pi-workflows";

/**
 * Stage 1 of the claude-hook-gate example: two scouts on agy (Gemini 3.8 Flash), one question each,
 * about facts the task writer cannot see: how claude-agent-acp lets a client add command hooks to
 * a Claude session, and the exact hook input and output for PreToolUse and Stop. The step's hook
 * decides every tool call before it runs and tells the model why when it refuses one.
 *
 * Source folder: sh make-source.sh <dest> (claude-agent-acp 0.76.0 dist/ and the SDK typings).
 * Start:
 *   pi-workflows start scouts.workflow.ts --cwd <dest> --input '{"outDir": "<this folder>"}'
 *
 * The last step writes each scout's accepted answer to <outDir>/<scout>.answer.json; every cited
 * line is then checked against the source folder.
 */

type Input = { outDir: string };

const TOOLS = [
  "read_file",
  "view_file",
  "grep_search",
  "list_dir",
  "find_by_name",
  "run_command(rg)",
  "run_command(wc)",
];
const MODEL = "gemini-3.8-flash";

const RULES = [
  "How to work:",
  "- Prefer one `rg -n` search over many file reads; the .js and .d.ts files are large.",
  "- Quote each cited line exactly as it appears in the file, with its line number.",
  "- When you have the answer, or the calls run out, submit what you have and list what you could not finish in `unfinished`.",
  "- Fill in `debrief`: each tool call you made, why, and what it returned (including searches that found nothing), anything you found that was not asked for, and what you would cut next time. A later scout reads this to avoid repeating your dead ends.",
].join("\n");

const FACT = `{ "path": "path inside this folder", "line": 123, "text": "the exact line" }`;
const DEBRIEF = `{ "calls": [{ "call": "what you ran", "why": "reason", "result": "what it returned, or nothing found" }], "noticed": ["found but not asked for"], "cut": ["what you would skip next time"] }`;

const ROUTES = [
  "You are answering one factual question about the code in the current folder: claude-agent-acp 0.76.0 (claude-agent-acp/dist/, compiled JavaScript) and the Claude agent SDK typings it uses (claude-agent-sdk/sdk.d.ts).",
  "",
  "Question: how can an ACP client make the Claude session that claude-agent-acp opens run a command hook on PreToolUse and on Stop, without changing anything in the user's home folder?",
  "",
  "List every route the code supports, for example settings files in the session's working folder, options the client passes when it creates the session, or anything else you find. For each route give the cited lines that show it, and say which settings sources the session loads.",
  "",
  RULES,
].join("\n");

const SHAPES = [
  "You are answering one factual question about the Claude agent SDK typings in claude-agent-sdk/sdk.d.ts in the current folder.",
  "",
  "Question: for a command hook (a shell command configured in settings), what does Claude send it and what may it print back, on PreToolUse and on Stop?",
  "",
  "Needed: the input fields for each of the two events; the output that refuses a tool call with a reason the model reads; the output that makes the model carry on after it stops, with the reason it is given; and whether a PreToolUse hook's ask or deny still applies when the session's permission mode is bypassPermissions. Cite the type definitions.",
  "",
  RULES,
].join("\n");

export default defineWorkflow({
  name: "claude-hook-gate-scouts",
  startAt: "routes",
  nodes: {
    routes: agent({
      agent: "agy",
      model: MODEL,
      allowedTools: TOOLS,
      maxToolCalls: 12,
      timeoutMs: 10 * 60_000,
      prompt: () => ROUTES,
      expectedOutput: `{ "routes": [{ "route": "short name", "how": "what the client does", "facts": [${FACT}] }], "settingSources": { "value": "what the session loads", "facts": [${FACT}] }, "unfinished": ["what you could not check"], "debrief": ${DEBRIEF} }`,
    }),
    shapes: agent({
      agent: "agy",
      model: MODEL,
      allowedTools: TOOLS,
      maxToolCalls: 12,
      timeoutMs: 10 * 60_000,
      prompt: () => SHAPES,
      expectedOutput: `{ "events": [{ "event": "PreToolUse or Stop", "input": [{ "field": "name", "type": "type", "fact": ${FACT} }], "output": [{ "use": "what it does", "json": "example output", "facts": [${FACT}] }] }], "unfinished": ["what you could not check"], "debrief": ${DEBRIEF} }`,
    }),
    save: compute({
      run: ({ input, outputs }) => {
        const { outDir } = input as Input;
        for (const scout of ["routes", "shapes"] as const) {
          fs.writeFileSync(
            path.join(outDir, `${scout}.answer.json`),
            `${JSON.stringify(outputs[scout], null, 2)}\n`,
          );
        }
        return { saved: ["routes", "shapes"] };
      },
    }),
  },
  edges: [
    { from: "routes", to: "shapes" },
    { from: "shapes", to: "save" },
  ],
});
