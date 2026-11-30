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

## Probe result (live, 2026-11-29 15:50)

One Flash prompt (`skills/parallel-slices/examples/agent-turn-colour/1-scouts/agy-probe/`), agy started with `--app-data-dir pi-workflows-agy`, whose `settings.json` set `toolPermission: "strict"` and `permission.allow: ["read_file(<checkout>)"]`. The client denied every request.

- **Every tool call asks under `strict`, reads included.** The `read_file` of `Cargo.toml` inside the checkout arrived as `session/request_permission`, despite the allow rule. After the denial the call failed and nothing ran.
- **The request names the call before it runs:** `toolCall.name` (`read_file`), `kind` (`read`), `rawInput` (`Path`, `StartLine`, `EndLine`), `locations[].path`; options `allow` (`allow_once`) and `deny` (`reject_once`).
- **Not every tool asks.** `update_steps` (agy's own plan list) ran without a request.
- **After one denial Flash ended its turn** (`end_turn`, no text) without trying the shell command or the write. No `probe.txt` was created.
- **code** acpx 0.22.0 takes an `onPermissionRequest` handler for the runtime and for each turn (`AcpPermissionRequest`: `raw` request, `inferredKind`), answered with `allow_once`, `reject_once` or a selected option.

## The agy agent step (design, revised after the probe)

1. **pi-workflows owns agy's settings.** The step launches `agy acp --sandbox --app-data-dir pi-workflows-agy` with `toolPermission: "strict"`, so every tool call reaches the step as a permission request. The operator's own agy settings are never read or changed.
2. **The step decides each call before it runs.** The executor's `onPermissionRequest` allows a call only when its `toolCall.name` is in the step's `allowedTools` (agy names, e.g. `read_file`, `grep_search`, `list_dir`), every path in `locations` is inside the step's `cwd`, and the step has allowed fewer than `maxToolCalls` calls. Everything else is rejected, the workflow tool always allowed. This is a limit enforced before execution, not a count after the fact.
3. **At the cap** further calls are rejected; when the turn ends the existing reminder turn asks for the submission.
4. **Live activity** streams through `onActivity` as for Claude steps, including each allowed and rejected call.

Open: how agy asks for the MCP `workflow` tool under `strict`, and whether `grep_search` and `list_dir` carry `locations`. Prompts must tell the agent that a rejected call is final and to continue or submit, since Flash stopped after its first rejection.

## Hooks (read from agy's built-in docs, 2026-11-29; not run yet)

An ACP permission answer carries only an outcome (allow, reject, cancel), so a rejection through
acpx cannot tell the model why. agy's own hooks can:

- `PreToolUse` (matcher regex on the tool name, e.g. `view_file|grep_search`): the command gets
  `{toolCall: {id, name, args}, stepIdx, cwd, workspacePaths, ...}` on stdin and prints
  `{"decision": "allow" | "deny" | "ask" | "force_ask", "reason": "..."}`. agy's docs say the reason
  is "shown to the user/agent". `overwrite` can rewrite the call's arguments.
- `Stop`: gets `terminationReason` (`NO_TOOL_CALL`, `MAX_INVOCATIONS`, ...) and
  `continuationActive`; printing `{"decision": "continue", "reason": "..."}` keeps the turn going
  and injects the reason as a system message. This is the fix for the probe's silent stop.
- `PreInvocation`: `injectSteps` adds a system message before each model call (for example the calls
  left).
- Handlers are `type: "command"` only, run synchronously, default timeout 30 s.
- Loaded from `~/.gemini/config/hooks.json` (shared by every agy on the machine),
  `<workspace>/.agents/hooks.json` (after the folder is trusted) and enabled plugins. Not checked:
  whether `--app-data-dir` moves any of these, and whether the model really receives a deny
  reason.

### Hook probe result (live, 2026-11-29 17:10)

Full record: `skills/parallel-slices/examples/agent-turn-colour/1-scouts/agy-hook-probe/README.md`.
`<checkout>/.agents/hooks.json` loads in an ACP session started with `--app-data-dir`; a plugin
added to `~/.gemini/<app-data-dir>/builtin/plugins/` does not. A `PreToolUse` deny reaches the
model as the tool result (`tool call denied by pre-tool hook: <reason>`) and the turn continues. A
hook `allow` does not skip `toolPermission: strict`: the call still asks over ACP. An ACP denial
ended the turn at once, with no model text and no `Stop` hook call, in both probes. So rejections
belong in the hook, not in the ACP answer.

### Stop hook result (live, 2026-11-29 17:15)

Run 2 in the same record. The model follows a `PreToolUse` deny reason (it quoted it and did what
it said). The `Stop` hook fires in ACP sessions (`terminationReason: NO_TOOL_CALL`) and
`{"decision": "continue", "reason": ...}` keeps the turn going with the reason given to the model.
`continuationActive` was never true after a continue (agy's struct tags it `continuation_active`;
unconfirmed), so the step counts its own push-backs. An unrequested `run_command` that the hook
allowed was stopped only by the ACP denial, which again ended the turn silently: the step's hook
must deny every tool outside the step's list, with a reason.
