# Task Packet: Remote ACPX Steps Over SSH (`pi-workflows` + `acpx`)

Date: 2026-12-11  
Repo: `/Users/sab-mini/repos/pi-workflows` (verified at `cae02b6`)  
Control host: `sab-air.local` (M5 Air — owns the single `pi-workflows` server and single Gortex daemon)  
Verified remote worker host: `saboor@saboors-macbook-air` (M1 Air — already has `~/repos/aa-cli` at `5a6711e`, `/opt/homebrew/bin/claude-agent-acp`, `/opt/homebrew/bin/pi-acp`, `/opt/homebrew/bin/codex-acp`, `/opt/homebrew/bin/claude`, `/opt/homebrew/bin/node`; passwordless SSH verified)

## Goal

Enable a single `pi-workflows` server on `sab-air.local` to execute individual `agent()` steps remotely on another Mac (starting with `claude` on `saboor@saboors-macbook-air`) while keeping one run graph, one Gortex daemon, and one set of human gates on the control host — with **no second `pi-workflows` server and no second Gortex** on the remote Mac.

Also register `m1-claude` in `sab-air.local`'s `~/.acpx/config.json` for direct `acpx` usage.

## Verified Code Surface (`pi-workflows` at `cae02b6`)

- `src/workflows/types.ts:145` — `AgentStepConfig.agent` (step definition input).
- `src/workflows/schema.ts:29-40,103-105` — `HARNESS_CONTROLLED_AGENTS = ["claude", "agy"]` and validation gate.
- `src/server/agent-routing-executor.ts:19-24,56-69` — `acpxExecutorFactory` and `AgentRoutingExecutor.runAgentStep` (creates one `AcpxStepExecutor` per agent step).
- `src/server/acpx-executor.ts`:
  - `:59-97` — `AcpxRuntimeFactoryInput` and `AcpxStepExecutorOptions`.
  - `:100-115` — `createAcpxRuntime` passes `agentRegistry: acpx.createAgentRegistry({ overrides: { agy: AGY_ARGV } })` to `acpx.createAcpRuntime`.
  - `:123-126` — `HARNESS` map (`claude`: `{ mode: "default", workflowTool: "mcp__workflow__workflow", decidesEachCall: false }`).
  - `:238-315` — `AcpxStep.run`, `drive`, `openRuntime`: opens `SubmissionChannel`, builds `mcpServers` entry (`name: "workflow"`, `command: process.execPath`, `args: [scriptPath]`, `env: channel.env(...)`), calls `ensureSession`, `setMode`, optional `setModel`, `startTurn`.
- `src/server/acpx-submission-channel.ts:28-76` — `SubmissionChannel.open` creates a temp Unix socket (`os.tmpdir()/pwx-*/s`) with a random 48-hex per-step token (`PI_WORKFLOWS_ACPX_SOCKET`, `PI_WORKFLOWS_ACPX_TOKEN`, `PI_WORKFLOWS_ACPX_SCHEMA`).
- `src/server/acpx-submit-mcp.ts:1-116` — standalone stdio MCP server (`node:net` and `node:readline` only; zero package imports). Connects to `PI_WORKFLOWS_ACPX_SOCKET`, writes `{ token, callId, arguments }\n`, returns JSON-RPC tool result.

## Concrete Design

### Part 1: Direct `acpx` registration (on `sab-air.local`)
Add an `m1-claude` entry to `/Users/sab-mini/.acpx/config.json` (matching the existing `claude` entry shape, prefixed with SSH):
```json
"m1-claude": {
  "argv": [
    "ssh",
    "-T",
    "saboor@saboors-macbook-air",
    "env",
    "-u",
    "CLAUDECODE",
    "CLAUDE_CODE_EXECUTABLE=/opt/homebrew/bin/claude",
    "/opt/homebrew/bin/claude-agent-acp"
  ]
}
```
Smoke test: `acpx m1-claude --cwd /Users/saboor/repos/aa-cli "Reply with OK and your hostname"`.

### Part 2: Remote `agent()` step bridge in `pi-workflows`
1. **Step config & validation (`src/workflows/types.ts`, `src/workflows/schema.ts`, `src/server/agent-routing-executor.ts`):**
   - Add optional `remote?: { host: string; cwd: string; agentCommand?: string[]; nodePath?: string }` to `agent()` step config (static or `(ctx) => ...` if steps resolve config dynamically — match existing `model` / `agent` pattern).
   - Start with `agent: "claude"` only for `remote` (refuse `agent: "agy"` with `remote` cleanly until remote agy hook sync is wanted, since `agy` writes `.agents/hooks.json` locally at `acpx-executor.ts:263`).
   - Thread `remote` from the step contract through `AgentRoutingExecutor` into `AcpxStepExecutorOptions`.

2. **SSH-wrapped ACP + reverse-forwarded submission socket (`src/server/acpx-executor.ts`):**
   - When `remote` is set:
     - Generate a unique remote socket path (e.g. `/tmp/pwx-${attemptId}-${random}.sock`).
     - Build the remote agent `argv` override in `createAcpxRuntime`:
       `["ssh", "-T", "-o", "ExitOnForwardFailure=yes", "-o", "StreamLocalBindUnlink=yes", "-R", `${remoteSocketPath}:${channel.socketPath}`, remote.host, ...remoteAgentArgv]`
       where default `remoteAgentArgv` for `claude` runs `env -u CLAUDECODE claude-agent-acp` (respecting login PATH or `/opt/homebrew/bin` fallback, overridable via `remote.agentCommand`).
     - Pass `cwd: remote.cwd` to `ensureSession` (never the local `/Users/sab-mini/...` path!).
     - Deliver `acpx-submit-mcp` to the remote MCP server **without requiring a manual install on the remote Mac**: either pass `command: remote.nodePath ?? "/opt/homebrew/bin/node"` with `args: ["--input-type=module", "-e", compiledSubmitScriptSource]` (or copy/sync `dist/server/acpx-submit-mcp.js` once to `/tmp/pwx-submit-mcp.mjs`), with `env` overriding `PI_WORKFLOWS_ACPX_SOCKET: remoteSocketPath` while keeping the same `PI_WORKFLOWS_ACPX_TOKEN` and `PI_WORKFLOWS_ACPX_SCHEMA`.
     - On `teardown` (finally block), clean up the remote socket path best-effort (`ssh -T <host> rm -f <remoteSocketPath>`) after tearing down the SSH/ACP process.

3. **Keep Bash & permissions intact:**
   - Do NOT strip Bash or weaken `allowedTools` enforcement — `claude-agent-acp` enforces `sessionOptions.allowedTools` and `setMode("default")` identically over SSH stdio.

## Constraints
- Read `/Users/sab-mini/repos/pi-workflows/docs/WORKFLOW_ESSENTIALS.md` and `~/AGENTS.md` first.
- Do NOT touch `~/.ssh/` or credentials.
- Do NOT install global packages or clone `pi-workflows` / `gortex` onto `saboor@saboors-macbook-air`.
- Keep changes minimal and scoped to `pi-workflows` (and `~/.acpx/config.json` only if Sab approves touching global config).
- Commit and push changes with `Co-Authored-By:` trailer.

## Verification
1. Unit tests in `pi-workflows`:
   - Schema accepts `agent: "claude"` + `remote: { host, cwd }` and rejects `remote` without `agent` or with `agent: "agy"`.
   - `AcpxStepExecutor` test with a fake `runtimeFactory` verifying `cwd === remote.cwd`, SSH `-R` socket override argv, and `mcpServers[0].env` using `remoteSocketPath` + real token.
2. Live end-to-end smoke test from `sab-air.local` against `saboor@saboors-macbook-air`:
   - Run a tiny 1-step workflow targeting `agent: "claude"`, `remote: { host: "saboor@saboors-macbook-air", cwd: "/Users/saboor/repos/aa-cli" }`, `allowedTools: ["Bash(hostname:*)", "Bash(git rev-parse:*)"]`.
   - Confirm the step executes on the M1 Air (returns M1 hostname + `5a6711e`), submits its structured JSON via the reverse-forwarded `workflow` MCP tool, and completes cleanly in the M5 Air's `pi-workflows` server with zero leftover sockets on the M1 Air.
