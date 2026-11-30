# Scout facts (claude-agent-acp 0.76.0 and its Claude Agent SDK typings)

From the scouts run `20261130T014858764Z-claude-hook-gate-scouts-82797270`. Every quoted line was
compared with the source by a script (74 of 74 match); the lead checked each claim below against
the source and dropped the one that was wrong (`../1-scouts/review.md`). Paths are inside the
installed packages, not this repository.

## Where a Claude session reads hooks

- claude-agent-acp opens the SDK session with `settingSources: ["user", "project", "local"]`
  (`claude-agent-acp/dist/acp-agent.js:6033`) and `cwd: params.cwd` (`:6039`), but a client's
  `_meta.claudeCode.options` is spread after it (`:6035`), and acpx sends
  `settingSources: ["project", "local"]` there. So a step's session reads `<cwd>/.claude/settings.json`
  and `<cwd>/.claude/settings.local.json`.
- `'local'` is "Local settings (.claude/settings.local.json)" (`claude-agent-sdk/sdk.d.ts:8155`).
- Settings hold `hooks?: { ... }` (`sdk.d.ts:5931`) whose entries are command hooks:
  `type: 'command';` (`:5944`), `command: string;` (`:5948`), grouped by event with an optional
  `matcher`.
- claude-agent-acp adds its own PreToolUse and Stop hooks when the client supports file-change
  reports; a settings-file hook runs alongside them.

## What a command hook receives (JSON on stdin)

Every event (`BaseHookInput`, `sdk.d.ts:167`): `session_id`, `transcript_path`, `cwd`, `prompt_id`,
`permission_mode`, `agent_id`, `agent_type`, `effort`, plus `hook_event_name`.

- PreToolUse (`PreToolUseHookInput`, `sdk.d.ts:2546`): `tool_name`, `tool_input`
  (`Record<string, unknown>`), `tool_use_id`.
- Stop (`StopHookInput`, `sdk.d.ts:8305`): `stop_hook_active`, `last_assistant_message`,
  `background_tasks`, `session_crons`.

## What a command hook may print (JSON on stdout)

- Refuse a tool call, with a reason the model reads (`PreToolUseHookSpecificOutput`, `sdk.d.ts:2553`):
  `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "<reason>"}}`.
  `permissionDecision` is `'allow' | 'deny' | 'ask'`; a hook deny resolves before Claude's own
  permission check (`canUseTool`) runs (`sdk.d.ts:4771`).
- Let a call through: print `{}` (no decision); Claude's own permission check and the session
  allowlist then apply. (Lead, from Claude Code's hook behaviour; the scouts did not cite this.)
- Keep the model working after it stops, with the reason it is given (`SyncHookJSONOutput`,
  `sdk.d.ts:8373`): `{"decision": "block", "reason": "<reason>"}`.
- Let a stop through: print `{}`. (Lead, as above.)

## Not a route

- `_meta.claudeCode.options.hooks` takes JavaScript callbacks (`HookCallbackMatcher.hooks:
  HookCallback[]`, `sdk.d.ts:866`), which JSON over ACP cannot carry.
- `_meta.claudeCode.options.settings` (path or inline object, `sdk.d.ts:2026`) would work in the
  agent, but acpx does not forward it (coordinator pick 1).
