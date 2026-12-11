#!/usr/bin/env node
// Live proof of a remote agent step through the real workflow server (not part of `npm test`).
//
//   npm run build
//   node scripts/live-acpx-remote.mjs saboor@saboors-macbook-air /Users/saboor/repos/aa-cli
//
// One headless run with one `agent: "claude"` step whose `remote` is the given ssh host and folder.
// The step may only run `hostname` and `git rev-parse`; it submits both through the reverse-forwarded
// `workflow` tool. The script then asks the remote machine for the same two answers over ssh, and
// checks that the step ran there (not here), that the run completed, and that no `pwx-*.sock`
// socket or local agent process is left. Makes one real, tiny Claude call. Never prints credentials.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [host, remoteCwd] = process.argv.slice(2);
if (host === undefined || remoteCwd === undefined) {
  throw new Error("usage: live-acpx-remote.mjs <ssh host> <absolute remote folder>");
}

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = (file) => pathToFileURL(path.join(repo, "dist", file)).href;
const { WorkflowServer } = await import(dist("server/server.js"));
const { WorkflowClient } = await import(dist("client/client.js"));
const { WorkflowRunStore } = await import(dist("workflows/store.js"));

const ssh = (command) =>
  execFileSync("ssh", ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host, command], {
    encoding: "utf8",
  }).trim();
const expected = {
  hostname: ssh("hostname"),
  head: ssh(`git -C '${remoteCwd}' rev-parse --short HEAD`),
};
const localHostname = os.hostname();

const ORIGIN = "live-acpx-remote-origin";
const RUN_ID = `live-acpx-remote-${Date.now()}`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "pwx-remote-live-"));
const project = path.join(root, "project");
const stateRoot = path.join(root, "state");
fs.mkdirSync(project);
fs.mkdirSync(stateRoot);
const databasePath = path.join(stateRoot, "state.sqlite");

const workflowPath = path.join(project, "live-acpx-remote.workflow.ts");
fs.writeFileSync(
  workflowPath,
  `import { agent, defineWorkflow } from ${JSON.stringify(dist("workflows/index.js"))};
export default defineWorkflow({
  name: "live-acpx-remote",
  startAt: "where",
  nodes: {
    where: agent({
      agent: "claude",
      remote: { host: ${JSON.stringify(host)}, cwd: ${JSON.stringify(remoteCwd)} },
      allowedTools: ["Bash(hostname:*)", "Bash(git rev-parse:*)"],
      prompt: () => "Tiny test. Run the shell command \`hostname\`, then run \`git rev-parse --short HEAD\`. Use no other tool. Then call the workflow tool to submit {\\"hostname\\": <hostname output>, \\"head\\": <git output>}, both as plain trimmed strings.",
      expectedOutput: '{"hostname": "<string>", "head": "<string>"}',
      validate: (output) => {
        if (typeof output?.hostname !== "string" || typeof output?.head !== "string") {
          throw new Error("hostname and head must be strings");
        }
        return output;
      },
    }),
  },
  edges: [],
});
`,
);

const processes = () =>
  execFileSync("ps", ["-axo", "pid,command"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => /acpx-remote-relay|claude-agent-acp|ssh .*pwx-/.test(line))
    .map((line) => line.trim().split(" ")[0]);
const baseline = new Set(processes());

const log = (value) => console.log(JSON.stringify(value));
const server = new WorkflowServer({ databasePath, claimPollMs: 10 });
const client = new WorkflowClient({ databasePath, clientId: "live-acpx-remote-client" });

function readRun() {
  const store = new WorkflowRunStore(databasePath, { readOnly: true });
  try {
    return store.readRun(RUN_ID)?.state;
  } finally {
    store.close();
  }
}

let exitCode = 1;
const started = Date.now();
try {
  await server.start();
  const resolved = await client.resolveWorkflow({ cwd: project, workflowRef: workflowPath });
  const begun = await client.request({
    operation: "run.start",
    runId: RUN_ID,
    payload: {
      projectPath: project,
      workflowName: resolved.workflowName,
      workflowSourceRef: resolved.workflowSourceRef,
      workflowSource: resolved.workflowSource,
      definitionDigest: resolved.definitionDigest,
      definitionSnapshot: resolved.definitionSnapshot,
      input: {},
      launchOptions: {},
      originSessionId: ORIGIN,
      executionMode: "headless",
    },
  });
  log({ event: "run.start", outcome: begun.outcome, runId: RUN_ID, stateRoot });

  const deadline = Date.now() + 5 * 60_000;
  let state;
  for (;;) {
    state = readRun();
    if (state !== undefined && ["completed", "failed", "cancelled"].includes(state.status)) break;
    if (Date.now() > deadline) {
      await client.request({ operation: "run.cancel", runId: RUN_ID }).catch(() => undefined);
      throw new Error("The run did not finish within 5 minutes; cancelled it");
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  // Let ssh and the relay exit before counting what is left.
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  const step = state.steps.find((record) => record.nodeId === "where");
  const output = step?.output;
  const leftoverRemoteSockets = ssh("ls /tmp/pwx-*.sock 2>/dev/null || true")
    .split("\n")
    .filter(Boolean);
  const localLeft = processes().filter((pid) => !baseline.has(pid));
  const checks = {
    runCompleted: state.status === "completed",
    ranOnRemote: output?.hostname === expected.hostname && expected.hostname !== localHostname,
    sameCommit: output?.head === expected.head,
    noRemoteSockets: leftoverRemoteSockets.length === 0,
    noLocalAgentProcesses: localLeft.length === 0,
  };
  log({
    event: "result",
    status: state.status,
    error: state.error,
    output,
    expected,
    localHostname,
    leftoverRemoteSockets,
    localLeft,
    checks,
    ms: Date.now() - started,
  });
  exitCode = Object.values(checks).every(Boolean) ? 0 : 1;
} catch (error) {
  log({ event: "error", message: error instanceof Error ? error.message : String(error) });
} finally {
  await client.close();
  await server.stop();
}
process.exit(exitCode);
