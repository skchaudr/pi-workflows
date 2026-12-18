# Claude Code as a workflow agent

What controls Claude's tools when pi-workflows runs it through acpx, which routes to a tool-call budget were weighed, and the one chosen. acpx 0.22.0, `@agentclientprotocol/claude-agent-acp` 0.93.0 (its Claude Agent SDK 0.3.300 bundles Claude Code 2.1.300), read on the Mac mini 2026-12-18. Each fact says whether it was **live** (seen), read from **code**, or **documented** (Claude Code's docs). The agy counterpart is `AGY_HARNESS.md`.

## What a Claude step controls today

- **code** The step's `allowedTools` go into the session; Claude runs them without asking. The session is put in mode `default` with `setMode` (`src/server/acpx-executor.ts:312`), and acpx answers every other permission request with deny (`permissionMode: "deny-all"`, `nonInteractivePermissions: "deny"`, `acpx-executor.ts:128`).
- **code** `maxToolCalls` is refused for `claude` (`src/workflows/schema.ts:35`): nothing sees each call before it runs, so a count would be after the fact.
- **code** acpx 0.22.0 forwards only `model`, `allowedTools` and `maxTurns` to Claude (`assignClaudeCodeOptions`, `node_modules/acpx/dist/queue-owner-runtime-*.js:1270`). Upstream 0.27.1 (2026-12-18) adds `disallowedTools` (#1012) and still forwards no `settings`.
- **code** acpx limits the session to the `project` and `local` settings sources, so `~/.claude/settings.json` is not read, unless `ACPX_CLAUDE_INCLUDE_USER_SETTINGS=1` is in the environment (`resolveClaudeCodeSettingSources`, same file `:1266`).
- **code** acpx 0.22.0's `createAcpRuntime` takes `agentProcessEnv`, a "trusted child-only environment" added to what the agent process inherits (`node_modules/acpx/dist/runtime.d.ts:412`). pi-workflows builds one runtime per step (`createAcpxRuntime`, `acpx-executor.ts:113`) and sets none today.

## Routes to a per-call budget

| Route | Verdict | Why |
|---|---|---|
| Empty allowlist, so every call asks over ACP and `decideCall` counts it | Out | **documented** Reads need no approval "within the working directory and additional directories" (https://code.claude.com/docs/en/permissions.md, Permission system table). A scout's reads never ask. **code** A refused call carries no reason: `decideCall` returns only `allow_once` / `reject_once` (`acpx-executor.ts:410`), and acpx's `explainPermissionRefusal` adds a notice for Codex only (`queue-owner-runtime-*.js:3764`). |
| Hooks passed when the session opens | Out | **code** The SDK's `hooks` option takes JavaScript callbacks, which JSON over ACP cannot carry. Its `settings` option (path or inline object) would carry a command hook, but acpx does not forward it. |
| `PreToolUse` and `Stop` in `<step cwd>/.claude/settings.local.json` | Designed 2026-11-30, not built | `skills/parallel-slices/examples/claude-hook-gate/2-writer/claude-hook-gate.packet.md`. The file is read by every Claude session in that folder, so the step's gate would decide the operator's own sessions' calls too (the same failure agy had on 2026-12-08, `.handoffs/005-…`). The teardown restore writes the old text back, overwriting anything saved meanwhile, and a killed step leaves its entries behind. |
| Count calls from the ACP tool-call stream, `cancelTurn` past the budget, then prompt "submit what you have" | Works, pi-workflows only | `cancelTurn` is ACP cancel, the Esc interrupt: calls in flight may or may not finish, so the budget holds to N plus those calls. |
| Patch acpx to forward `settings` | Works, acpx change | A few lines in `assignClaudeCodeOptions`; the hook then lives in that session only. Needs a fork or an upstream merge, and a patch on the compiled `dist` files must be remade on each acpx version. |
| Empty folder as the step's cwd, repo by absolute path | Works, rejected | Every read is then outside the working directory and asks. The step loses the repo's automatic `CLAUDE.md` and project settings. |
| Wrapper agent through `remote.agentCommand` (`schema.ts:82`) with `host` = the same machine | Works, rejected | The wrapper adds `settings` to `session/new`. Rides the ssh path, so it needs Remote Login to localhost. |
| A Claude Code mod | **Chosen** | Below. |

## The mod route

- **live** Mods load from the environment variable `CLAUDE_CODE_PLUGIN_DIRS`, a `:`-separated list of folders. Sab's sessions get it from the `env` block of `~/.claude/settings.json` (`~/.claude/mods/aidlc-panel:~/.claude/mods/jev-prune`).
- **live** A step's Claude has no mods today: acpx skips user settings, so that `env` block never applies, and the running server on the Mini (pid 2223, started 2026-12-13) has no `CLAUDE_CODE_PLUGIN_DIRS` in its environment. The server is spawned detached by the client with the client's environment (`src/client/client.ts:960`).
- Sab, 2026-12-18: Claude Code 2.1.300, the version the adapter bundles, has the mod API.
- **code** A mod can refuse a call before it runs, with a reason, and count in session state: `~/.claude/mods/spend-gate/hooks/register.ts` does both (`on('tool.call', …)` returning `{ deny: reason }`, an `atom` countdown). A mod reads its environment with `$.env.get(name)` (`~/.claude/mods/jev-prune/hooks/register.ts:146`).

So the step passes two variables through `agentProcessEnv`, set in code per step and committed with the repo, with no per-machine setup:

- `CLAUDE_CODE_PLUGIN_DIRS` = the mod's folder, resolved from the checkout's own path.
- the step's budget, e.g. `PI_WORKFLOWS_MAX_TOOL_CALLS=<n>`.

The mod counts every tool call against the budget and refuses past it with the same wording as agy's gate (`src/server/agy-step-gate.ts`). With no budget variable it does nothing, so it is inert anywhere else it might load.

## Not yet seen

- The mod loading in an acpx-started Claude, and a `{ deny }` reason reaching the model in that session.
- Whether a mod can send a model that stops without submitting back to work, as agy's `Stop` hook does.
- `agentProcessEnv` reaching the adapter's bundled Claude (the adapter spawns it through the SDK).
