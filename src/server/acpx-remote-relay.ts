// Stdio relay between acpx and an ACP agent that runs on another machine over ssh.
//
// acpx starts its agent with the session folder as the process folder and also sends that folder
// in `session/new`. A step's remote folder does not exist on this machine, so acpx opens the session
// in a local folder and this relay starts the real command (`ssh ... agent`) and rewrites the folder
// in the session requests to the remote one. Every other line passes through untouched.
//
//   node acpx-remote-relay.js <remote folder> -- <command> [args...]
//
// Like the submission script it imports nothing from the package: it runs as a bare `node` child.
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { createInterface } from "node:readline";

const SESSION_METHODS = new Set(["session/new", "session/load", "session/resume", "session/fork"]);

const separator = process.argv.indexOf("--");
const remoteCwd = process.argv[2];
const command = process.argv[separator + 1];
if (separator !== 3 || remoteCwd === undefined || command === undefined) {
  process.stderr.write("usage: acpx-remote-relay <remote folder> -- <command> [args...]\n");
  process.exit(2);
}

const child = spawn(command, process.argv.slice(separator + 2), {
  stdio: ["pipe", "pipe", "inherit"],
});
child.on("error", (error) => {
  process.stderr.write(`acpx-remote-relay: cannot start ${command}: ${error.message}\n`);
  process.exit(127);
});
child.stdout.pipe(process.stdout);
child.stdin.on("error", () => undefined);

/** Point a session request at the remote folder; any other line is returned as it came. */
function rewrite(line: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return line;
  }
  if (parsed === null || typeof parsed !== "object") return line;
  const message = parsed as { method?: unknown; params?: { cwd?: unknown } | null };
  const params = message.params;
  if (
    typeof message.method !== "string" ||
    !SESSION_METHODS.has(message.method) ||
    params === null ||
    typeof params !== "object" ||
    typeof params.cwd !== "string"
  ) {
    return line;
  }
  params.cwd = remoteCwd;
  return JSON.stringify(message);
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => child.stdin.write(`${rewrite(line)}\n`));
// acpx closes our stdin to end the session; the agent ends when its own stdin closes.
lines.on("close", () => child.stdin.end());

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => child.kill(signal));
}
// `close` comes after the agent's output is fully read and handed to process.stdout. process.exit
// does not wait for writes still queued on a slow pipe.
// A signal death exits 128 plus the signal number.
child.on("close", (code, signal) =>
  process.exit(code ?? 128 + (signal === null ? 0 : (constants.signals[signal] ?? 0))),
);
