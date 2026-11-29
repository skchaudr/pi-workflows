# Antigravity (`agy`) as a workflow agent

What controls agy's tools when pi-workflows runs it through acpx, and how an agent step on agy is set up. agy 1.5.19, acpx 0.22.0, measured on the Mac mini 2026-11-29. Each fact says whether it was **live** (seen), read from **code**, or only **documented** (agy's built-in docs, not yet exercised).

## Why an unconfigured agy step has no limits

- **live** An ACP session starts in mode `default`: "Ask before edits and commands, per your permission settings". The permission settings are the user's interactive file, `~/.gemini/antigravity-cli/settings.json`.
- **live** On the Mini that file has `"toolPermission": "always-proceed"`. agy runs its own shell and file reads, so no request ever reaches the client. On 2026-11-29 four Flash scouts launched with acpx's deny policy made 311 tool calls (169 `run_command`, 142 `read_file`) and acpx saw 0 permission requests.
- **code** acpx's `permissionMode: "deny-all"` and `nonInteractivePermissions: "deny"` only answer requests the agent sends. They cannot stop an agent that never asks.

So agy needs what `a00f254` did for Claude: the step sets the harness, instead of inheriting the operator's.

## What agy offers

- **live** `agy acp` flags that matter: `--sandbox` (terminal restrictions), `--app-data-dir <name>` (default `antigravity-cli`). There is no `--settings` flag on `agy acp` (only on the top-level `agy`).
- **live** `--app-data-dir` takes a name relative to `~/.gemini`. An absolute path fails at `session/new`: "language server failed to start: must not be absolute". With `--app-data-dir piw-agy` agy created `~/.gemini/piw-agy/` and kept the login (session opened, tier `g1-pro-tier`).
- **live** `--cli_dir_name <name>` opened a session but created no folder anywhere; its effect is unknown.
- **live** Session modes: `default`, `accept-edits`, `auto`, `plan`. Config options: `model` (e.g. `gemini-3.8-flash`), `thought_level` (`low` | `medium` | `high` | `xhigh`), `mode`.
- **documented** Settings that restrict tools: `toolPermission` = `always-proceed` | `request-review` | `strict` | `proceed-in-sandbox`; `permission.allow` / `permission.deny` / `permission.ask` with grants `command(<prefix>)`, `read_file(<abs path>)`, `write_file(<abs path>)`, `mcp(<server>/<tool>)`, `read_url(<domain>)`; `nonWorkspaceFileAccessPolicy` and `internetAccessPolicy` = `allow` | `ask` | `deny`; `enableTerminalSandbox`.
- **documented** No setting limits the number of tool calls.
- **live** Tool names in the 2026-11-29 event streams: `run_command`, `read_file`, `update_steps`.
- **code** acpx's built-in `antigravity` agent launches `agy_acp_server.par`, not `agy acp`. `createAgentRegistry({ overrides })` takes a custom argv.

## The agy agent step (design, agreed 2026-11-29)

1. **pi-workflows owns agy's settings.** The step launches `agy acp --sandbox --app-data-dir pi-workflows-agy`, a data folder pi-workflows writes. Its `settings.json` sets `toolPermission: "strict"`, allows reading the step's `cwd` and `mcp(workflow/workflow)`, and denies the internet and files outside the `cwd`. Anything else asks, and the step's acpx denies it. The operator's own agy settings are never read or changed.
2. **Tool-call cap.** A new agent-step option, `maxToolCalls`. The executor counts `tool_call` events as they stream. At the cap it cancels the turn and sends one last turn asking for the submission; a tool call other than `workflow` on that turn fails the step.
3. **Live activity.** Steps already stream activity through `onActivity`; agy runs are watched in the run view in a visible terminal tab.

Not yet verified: whether `strict` makes agy send a permission request for `run_command` (so acpx can deny it), and whether reads inside the `cwd` still work without asking. One small Flash prompt settles both.
