# Objective: Claude workflow steps get the hook gate agy steps have

A pi-workflows agent step on `claude` today puts its `allowedTools` into the session and lets Claude
run them without asking. A call outside the list fails with "User refused permission": no reason,
no count, and the step cannot cap calls (`maxToolCalls` is refused for `claude` in
`src/workflows/schema.ts`). An agent step on `agy` already has a gate: a command hook decides every
tool call before it runs, refuses with a reason and the calls left, counts calls against
`maxToolCalls`, and sends a model that stops without submitting back to work at most twice
(`src/server/agy-step-gate.ts`, `src/server/acpx-agy-hook.ts`, `installAgyHook` in
`src/server/acpx-executor.ts`).

Make a `claude` step use the same gate through Claude's own command hooks:

- Same decisions and the same refusal and push-back wording as agy: tool list, paths inside the
  step's folder, read-only command list, `maxToolCalls`, at most two push-backs.
- `maxToolCalls` becomes accepted for `claude` steps.
- The hook entry goes in `<step cwd>/.claude/settings.local.json`, the file Claude reads for its
  `local` settings source. Unlike agy's `.agents/hooks.json`, this file is often already there and
  belongs to the person: the step adds its `PreToolUse` and `Stop` entries to whatever is there and
  puts the file back exactly as it was at teardown (removes it, and the `.claude` folder, if the
  step created them).
- Claude's hook output differs from agy's; use Claude's (scout facts below).

Acceptance: a `claude` step whose model calls a tool outside its list gets the refusal with its
reason and the calls left as the tool result and keeps working; the call after `maxToolCalls` is
refused with that reason; a stop without a submission gets at most two push-backs; after the step
`.claude/settings.local.json` is byte-for-byte what it was before (or absent if it was absent).

Coordinator picks (fixed; do not reopen):
1. The hook route is the settings file in the step's folder, as for agy. Passing settings when the
   session opens is out: acpx 0.22.0 forwards only `model`, `allowedTools` and `maxTurns` to Claude
   (`node_modules/acpx/dist/queue-owner-runtime-*.js`, `assignClaudeCodeOptions`).
2. acpx already limits a Claude session to the `project` and `local` settings sources (the
   operator's `~/.claude` settings are not loaded); leave that alone.
3. One gate class serves both harnesses; the hook payload and output formats differ, and so do the tool names (`Bash` with `command` for Claude, `run_command` with `CommandLine` for agy), so the gate takes a tool vocabulary per harness.
4. Keep the allowlist in the session for `claude` as today; the hook refuses before Claude's own
   permission check runs.
5. Bypass-permissions behaviour is out of scope (a separate packet).
