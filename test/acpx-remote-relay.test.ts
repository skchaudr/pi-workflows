import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RELAY = fileURLToPath(new URL("../src/server/acpx-remote-relay.ts", import.meta.url));

// A stand-in for `ssh ... agent`: prints every stdin line, then a marker when stdin ends.
const ECHO_AGENT = [
  "-e",
  `const rl = require("node:readline").createInterface({ input: process.stdin });
   rl.on("line", (line) => console.log(line));
   rl.on("close", () => { console.log("stdin-closed"); process.exit(Number(process.env.RELAY_EXIT ?? 0)); });`,
];

async function relay(
  remoteCwd: string,
  input: string[],
  env: Record<string, string> = {},
  command: string[] = [process.execPath, ...ECHO_AGENT],
) {
  const child = spawn(process.execPath, [RELAY, remoteCwd, "--", ...command], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  child.stdin.end(input.map((line) => `${line}\n`).join(""));
  const [code] = (await once(child, "close")) as [number | null];
  return { code, lines: stdout.split("\n").filter((line) => line !== ""), stderr };
}

describe("acpx remote relay", () => {
  it("moves session requests to the remote folder and passes everything else through", async () => {
    const local = "/Users/sab-mini/repos/pi-workflows";
    const sessionNew = {
      jsonrpc: "2.0",
      id: 2,
      method: "session/new",
      params: { cwd: local, mcpServers: [] },
    };
    const load = {
      jsonrpc: "2.0",
      id: 3,
      method: "session/load",
      params: { sessionId: "s", cwd: local },
    };
    const prompt = {
      jsonrpc: "2.0",
      id: 4,
      method: "session/prompt",
      params: { cwd: local, prompt: [] },
    };
    const init = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}';
    const noCwd = { jsonrpc: "2.0", id: 5, method: "session/new", params: {} };
    const result = await relay("/Users/saboor/repos/aa-cli", [
      init,
      JSON.stringify(sessionNew),
      JSON.stringify(load),
      JSON.stringify(prompt),
      JSON.stringify(noCwd),
      "not json at all",
      "null",
      '{"jsonrpc":"2.0","id":6,"method":"session/new","params":null}',
    ]);
    expect(result.code).toBe(0);
    expect(result.lines).toEqual([
      init,
      JSON.stringify({
        ...sessionNew,
        params: { ...sessionNew.params, cwd: "/Users/saboor/repos/aa-cli" },
      }),
      JSON.stringify({ ...load, params: { ...load.params, cwd: "/Users/saboor/repos/aa-cli" } }),
      JSON.stringify(prompt),
      JSON.stringify(noCwd),
      "not json at all",
      "null",
      '{"jsonrpc":"2.0","id":6,"method":"session/new","params":null}',
      "stdin-closed",
    ]);
  });

  it("exits with 128 plus the signal number when the agent dies from a signal", async () => {
    const result = await relay("/work", [], {}, [
      process.execPath,
      "-e",
      "process.kill(process.pid, 'SIGTERM')",
    ]);
    expect(result.code).toBe(143);
  });

  it("ends when the agent ends and returns the agent's exit code", async () => {
    const result = await relay("/work", [], { RELAY_EXIT: "3" });
    expect(result.code).toBe(3);
    expect(result.lines).toEqual(["stdin-closed"]);
  });

  it("says why when the command cannot start", async () => {
    const result = await relay("/work", [], {}, ["/no/such/command"]);
    expect(result.code).toBe(127);
    expect(result.stderr).toContain("cannot start /no/such/command");
  });

  it("refuses a call without the remote folder and the command", async () => {
    const child = spawn(process.execPath, [RELAY, "/work"], { stdio: "pipe" });
    const [code] = (await once(child, "close")) as [number | null];
    expect(code).toBe(2);
  });
});
