# Claude Code as a workflow agent

What controls Claude's tools when pi-workflows runs it through acpx, which routes to a tool-call budget were weighed, and the one chosen. acpx 0.22.0, `@agentclientprotocol/claude-agent-acp` 0.93.0 (its Claude Agent SDK 0.3.300 bundles Claude Code 2.1.300), read on the Mac mini 2026-12-18. Each fact says whether it was **live** (seen), read from **code**, or **documented** (Claude Code's docs). The agy counterpart is `AGY_HARNESS.md`.

## What a Claude step controls today

- **code** The step's `allowedTools` go into the session; Claude runs them without asking. The session is put in mode `default` with `setMode` (`src/server/acpx-executor.ts:312`), and acpx answers every other permission request with deny (`permissionMode: "deny-all"`, `nonInteractivePermissions: "deny"`, `acpx-executor.ts:128`).
- **code** Before the mod route, `maxToolCalls` was refused for `claude`: nothing saw each call before it ran, so a count would have been after the fact. It is now accepted (see "Built and seen").
- **code** acpx 0.22.0 forwards only `model`, `allowedTools` and `maxTurns` to Claude (`assignClaudeCodeOptions`, `node_modules/acpx/dist/queue-owner-runtime-*.js:1270`). Upstream 0.27.1 (2026-12-18) adds `disallowedTools` (#1012) and still forwards no `settings`.
- **code** acpx limits the session to the `project` and `local` settings sources, so `~/.claude/settings.json` is not read, unless `ACPX_CLAUDE_INCLUDE_USER_SETTINGS=1` is in the environment (`resolveClaudeCodeSettingSources`, same file `:1266`).
- **code** acpx 0.22.0's `createAcpRuntime` takes `agentProcessEnv`, a "trusted child-only environment" added to what the agent process inherits (`node_modules/acpx/dist/runtime.d.ts:412`). pi-workflows builds one runtime per step (`createAcpxRuntime`, `acpx-executor.ts:113`) and sets none today.

## Routes to a per-call budget

| Route                                                                                                       | Verdict                        | Why                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty allowlist, so every call asks over ACP and `decideCall` counts it                                     | Out                            | **documented** Reads need no approval "within the working directory and additional directories" (https://code.claude.com/docs/en/permissions.md, Permission system table). A scout's reads never ask. **code** A refused call carries no reason: `decideCall` returns only `allow_once` / `reject_once` (`acpx-executor.ts:410`), and acpx's `explainPermissionRefusal` adds a notice for Codex only (`queue-owner-runtime-*.js:3764`). |
| Hooks passed when the session opens                                                                         | Out                            | **code** The SDK's `hooks` option takes JavaScript callbacks, which JSON over ACP cannot carry. Its `settings` option (path or inline object) would carry a command hook, but acpx does not forward it.                                                                                                                                                                                                                                 |
| `PreToolUse` and `Stop` in `<step cwd>/.claude/settings.local.json`                                         | Designed 2026-11-30, not built | `skills/parallel-slices/examples/claude-hook-gate/2-writer/claude-hook-gate.packet.md`. The file is read by every Claude session in that folder, so the step's gate would decide the operator's own sessions' calls too (the same failure agy had on 2026-12-08, `.handoffs/005-…`). The teardown restore writes the old text back, overwriting anything saved meanwhile, and a killed step leaves its entries behind.                  |
| Count calls from the ACP tool-call stream, `cancelTurn` past the budget, then prompt "submit what you have" | Works, pi-workflows only       | `cancelTurn` is ACP cancel, the Esc interrupt: calls in flight may or may not finish, so the budget holds to N plus those calls.                                                                                                                                                                                                                                                                                                        |
| Patch acpx to forward `settings`                                                                            | Works, acpx change             | A few lines in `assignClaudeCodeOptions`; the hook then lives in that session only. Needs a fork or an upstream merge, and a patch on the compiled `dist` files must be remade on each acpx version.                                                                                                                                                                                                                                    |
| Empty folder as the step's cwd, repo by absolute path                                                       | Works, rejected                | Every read is then outside the working directory and asks. The step loses the repo's automatic `CLAUDE.md` and project settings.                                                                                                                                                                                                                                                                                                        |
| Wrapper agent through `remote.agentCommand` (`schema.ts:82`) with `host` = the same machine                 | Works, rejected                | The wrapper adds `settings` to `session/new`. Rides the ssh path, so it needs Remote Login to localhost.                                                                                                                                                                                                                                                                                                                                |
| A Claude Code mod                                                                                           | **Chosen**                     | Below.                                                                                                                                                                                                                                                                                                                                                                                                                                  |

## The mod route

- **live** Mods load from the environment variable `CLAUDE_CODE_PLUGIN_DIRS`, a `:`-separated list of folders. Sab's sessions get it from the `env` block of `~/.claude/settings.json` (`~/.claude/mods/aidlc-panel:~/.claude/mods/jev-prune`).
- **live** A step's Claude has no mods today: acpx skips user settings, so that `env` block never applies, and the running server on the Mini (pid 2223, started 2026-12-13) has no `CLAUDE_CODE_PLUGIN_DIRS` in its environment. The server is spawned detached by the client with the client's environment (`src/client/client.ts:960`).
- Sab, 2026-12-18: Claude Code 2.1.300, the version the adapter bundles, has the mod API.
- **code** A mod can refuse a call before it runs, with a reason, and count in session state: `~/.claude/mods/spend-gate/hooks/register.ts` does both (`on('tool.call', …)` returning `{ deny: reason }`, an `atom` countdown). A mod reads its environment with `$.env.get(name)` (`~/.claude/mods/jev-prune/hooks/register.ts:146`).

So the step passes two variables through `agentProcessEnv`, set in code per step and committed with the repo, with no per-machine setup:

- `CLAUDE_CODE_PLUGIN_DIRS` = the mod's folder, resolved from the checkout's own path.
- the step's budget, e.g. `PI_WORKFLOWS_MAX_TOOL_CALLS=<n>`.

The mod counts every tool call against the budget and refuses past it with the same wording as agy's gate (`src/server/agy-step-gate.ts`). With no budget variable it does nothing, so it is inert anywhere else it might load.

## Built and seen

`claude-mods/step-budget` is the mod; `claudeAgentProcessEnv` (`src/server/acpx-executor.ts`) sets `CLAUDE_CODE_PLUGIN_DIRS` and `PI_WORKFLOWS_MAX_TOOL_CALLS` through `agentProcessEnv` for each local Claude step. `maxToolCalls` is accepted on `claude` (optional) and refused together with `remote`. Live check 2026-12-18, `skills/parallel-slices/examples/claude-step-budget/` (haiku, `allowedTools: ["Read"]`, `maxToolCalls: 2`, four files to read):

- **live** The mod loaded in the adapter's bundled Claude 2.1.300: `agentProcessEnv` reached it, and the refusals carry the mod's wording.
- **live** Reads 1 and 2 ran. Read 3 was refused before it ran, with the reason as the tool result (`<tool_use_error>Refused by the workflow step: Read was not run. This step's limit of 2 tool calls is reached, 0 tool calls left. Submit your result now with the workflow tool, and say what is unfinished.</tool_use_error>`). The model quoted it word for word in its submission and made no fourth Read.
- **live** `mcp__workflow__workflow` is the name the mod sees for the submit tool: the submit ran with the budget spent and the step resolved.
- **live** Claude's `ToolSearch` (the model looking up the deferred workflow tool) was first counted by the mod, so run 1 had it refused once the budget was spent. The mod now exempts `ToolSearch` as well as `mcp__workflow__workflow`: never refused, never counted, so a step that spends its budget before loading the deferred workflow tool can still submit. Run 2 (`run-2/`): reads 1 and 2 ran, read 3 was refused, `ToolSearch` completed and loaded `mcp__workflow__workflow`, and the submit went through. The model made no read past the third in either run, so a refused fourth read has not been seen.

## Not yet seen

- Whether a mod can send a model that stops without submitting back to work, as agy's `Stop` hook does.
- Parallel tool calls in one assistant turn against the budget (the mod counts in one `update` before the call runs, so it should hold; not run).
- A step with no `maxToolCalls`: it loads the mod too and should pass every call through; covered by unit tests only.

## Shared sessions

A Claude step with `session: "<name>"` runs in a Claude Code session shared by every Claude step of the same run that names the same session, the way plain Pi steps share the origin Pi conversation. A later step keeps what an earlier one read and decided. A step without `session` starts a fresh session as before. `session` is accepted on `agent: "claude"` only and is refused with `remote`: a remote agent cannot load the `step-budget` mod, which enforces each step's limits.

- The session is created by the first step that names it, in acpx `persistent` mode under the key `workflow-session-<runId>-<name>-<hash>`, and kept open between steps by the runner process. It is closed when the run ends (completed, failed or cancelled), with its acpx record discarded.
- acpx fixes `allowedTools` when a session is created, so the session gets the union of the `allowedTools` of every step in the workflow that names it, plus the workflow tool. Each step's own list is enforced by the mod (below).
- Each step may set its own `model`; it is applied with `setModel` before the step's first turn. The permission mode is set once, when the session is created.
- After a step's submission is accepted, only the rest of that turn is cancelled; the agent keeps running. A retried attempt of a step continues in the same session.
- Steps that name one session run one at a time, in the order they reach it.
- If a step finds the session broken (the turn failed, or a cancelled turn would not stop), the session is closed and the next attempt starts a new one under the same key. A step that ends without a submission leaves the session open.

**The `workflow` tool.** The MCP server config of a persistent session is fixed when it is created, so its channel (a unix socket and token, created with the session) outlives the steps. Each step takes the channel when it starts and gives it back when it ends; the channel passes every `submit` and `update` to the step that holds it. A call with a requestId from another step is rejected with that step's pending requestId, and a call between steps is refused.

**Per-step limits.** Environment variables of an agent process are fixed when it starts, so a shared session does not use `PI_WORKFLOWS_MAX_TOOL_CALLS`. The session's process gets `PI_WORKFLOWS_STEP_FILE`, the path of a JSON file in the channel's private folder. Before each step the executor rewrites it with `{ "attemptId", "allowedTools", "maxToolCalls" }` for that step (`maxToolCalls` only when the step sets it). On every tool call the `step-budget` mod reads the file and:

- refuses any tool not in the step's `allowedTools` (an entry such as `Bash(git status:*)` allows `Bash`), without counting it;
- counts calls per `attemptId`, so the count starts again for each step and each retry, and refuses calls past `maxToolCalls` with the same wording as a fresh session;
- never refuses or counts `mcp__workflow__workflow` and `ToolSearch`;
- refuses every other call if the file cannot be read;
- leaves an empty file beside the step file for each allowed call, named with the running count. When the step ends the executor saves the highest number as `toolCalls` on the step record. A write that fails does not stop the call; the next one makes the count right again.

Fresh-session steps keep the environment variable and are unchanged.

Not yet seen live: the mod reading the step file through `$.fs.read`, a second step's tool refusal, and a `claude` process surviving between steps. The example `skills/parallel-slices/examples/claude-shared-session/` is written for that run.
