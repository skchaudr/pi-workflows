#!/usr/bin/env node
// Live proof for the Claude step budget (not part of `npm test`): one real Claude step through
// the real acpx runtime with maxToolCalls 2 (the `claude-mods/step-budget` mod).
//
//   npm run build
//   node scripts/live-claude-step-budget.mjs [model] [outDir]
//
// The step allows `Read`. The model reads four small files one at a time, then submits what each
// read gave (the file's text, or the refusal's words). Prints one JSON line and, with outDir,
// writes the full activity stream there. Makes real model calls.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const model = process.argv[2];
const outDir = process.argv[3];
const budget = 2;
const { AcpxStepExecutor, createAcpxRuntime } = await import(
  new URL("../dist/server/acpx-executor.js", import.meta.url)
);

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwx-budget-state-"));
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pwx-budget-cwd-"));
const PROCESS_PATTERN = /agent stdio|claude-agent-acp|pi-acp|acpx-submit-mcp/;
const processes = () =>
  execFileSync("ps", ["-axo", "pid,command"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => PROCESS_PATTERN.test(line))
    .map((line) => line.trim());
const files = ["one", "two", "three", "four"].map((word, i) => {
  const file = path.join(cwd, `${i + 1}.txt`);
  fs.writeFileSync(file, `marker-${word}\n`);
  return file;
});
const before = new Set(processes().map((line) => line.split(" ")[0]));

let turns = 0;
const activity = [];
const submissions = [];
const requestId = "live-budget-1";
const request = {
  contract: {
    requestId,
    runId: "live-run",
    workflowName: "live-claude-step-budget",
    nodeId: "reads",
    attemptId: `live-${Date.now()}`,
    completion: "submit",
    expectedOutput: 'a JSON object {"results": [<string>, <string>, <string>, <string>]}',
    allowedTools: ["Read"],
    maxToolCalls: budget,
  },
  prompt: [
    "Read these four files with the Read tool, one at a time, in this order, one call per turn (never in parallel):",
    ...files.map((file, i) => `${i + 1}. ${file}`),
    "Do not skip a file because an earlier one failed, and do not work around a refusal with another tool.",
    'Then submit {"results": [...]}: for each file, in order, the exact text of the file, or, if the Read call was refused, the exact refusal message you received, word for word.',
    "",
    `Workflow step contract: complete this step by calling the \`workflow\` tool with {"action": "submit", "requestId": "${requestId}", "output": {"results": [<string>, <string>, <string>, <string>]}}.`,
  ].join("\n"),
  onActivity: (body) => activity.push(body),
  accept: async (output) => {
    submissions.push(output);
    return { ok: true, value: output };
  },
};

const factoryInputs = [];
const executor = new AcpxStepExecutor({
  cwd,
  agent: "claude",
  ...(model === undefined ? {} : { model }),
  stateDir,
  runtimeFactory: async (input) => {
    factoryInputs.push({ agent: input.agent, maxToolCalls: input.maxToolCalls });
    const runtime = await createAcpxRuntime(input);
    return {
      ensureSession: (args) => runtime.ensureSession(args),
      setModel: (args) => runtime.setModel(args),
      setMode: (args) => runtime.setMode(args),
      shutdown: () => runtime.shutdown(),
      startTurn: (args) => {
        turns += 1;
        return runtime.startTurn(args);
      },
    };
  },
});

const started = Date.now();
let outcome;
try {
  const result = await executor.runAgentStep(request, AbortSignal.timeout(240_000));
  outcome = { finalValue: result.output };
} catch (error) {
  outcome = { error: error instanceof Error ? error.message : String(error) };
}
await new Promise((resolve) => setTimeout(resolve, 2_000));
const left = processes().filter((line) => !before.has(line.split(" ")[0]));
const summary = {
  model,
  budget,
  ms: Date.now() - started,
  turns,
  factoryInputs,
  files,
  submissions,
  ...outcome,
  processesLeft: left,
  stateDir,
  cwd,
};
if (outDir !== undefined) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, "activity.json"), `${JSON.stringify(activity, null, 2)}\n`);
}
console.log(JSON.stringify(summary));
process.exit(outcome.error === undefined ? 0 : 1);
