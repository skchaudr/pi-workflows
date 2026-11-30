// agy hook command for an agent step (docs/AGY_HARNESS.md).
//
// agy runs this for its PreToolUse and Stop hooks with the hook payload as JSON on stdin and reads
// its decision as JSON on stdout. Like acpx-submit-mcp, it imports nothing from the package. Its
// one argument is the step's channel socket; the step token is the file `token` beside it, in a
// folder only the workflow server's user can enter. The step decides; this script only relays.
// If the step cannot be reached, a tool call is refused with that reason and a stop is let through.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const socketPath = process.argv[2] ?? "";

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

function ask(token: string, payload: unknown): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("connect", () =>
      socket.write(
        `${JSON.stringify({ token, callId: null, kind: "hook", arguments: payload })}\n`,
      ),
    );
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end === -1) return;
      try {
        const answer = JSON.parse(buffer.slice(0, end)) as { ok?: unknown; text?: unknown };
        resolve(answer.ok === true && typeof answer.text === "string" ? answer.text : undefined);
      } catch {
        resolve(undefined);
      }
      socket.destroy();
    });
    socket.on("error", () => resolve(undefined));
    socket.on("close", () => resolve(undefined));
  });
}

const raw = await readStdin();
let payload: { hookEventName?: unknown } = {};
try {
  payload = JSON.parse(raw) as typeof payload;
} catch {
  // An unreadable payload is relayed as is; the step refuses what it cannot read.
}
let token = "";
try {
  token = fs.readFileSync(path.join(path.dirname(socketPath), "token"), "utf8");
} catch {
  // Without the token the step refuses the call below.
}
const decision = await ask(token, payload);
if (decision !== undefined) {
  process.stdout.write(`${decision}\n`);
} else if (payload.hookEventName === "PreToolUse") {
  process.stdout.write(
    `${JSON.stringify({ decision: "deny", reason: "Refused: the workflow step that decides tool calls could not be reached. Submit what you have with the workflow tool." })}\n`,
  );
} else {
  process.stdout.write("{}\n");
}
