# Claude reps (2026-11-29)

Haiku steps through pi-workflows (`reps.workflow.ts`, `run.sh`), plus one direct `claude -p` run in
bypass-permissions mode (`bypass.sh`). The hook is `hook.py`, written per run into the throwaway
checkout as `.claude/settings.local.json` and removed afterwards. Logs and answers: `state/`, `*.answer.json`.

| Rep | What | Time | Counted calls | Result |
| :--- | :--- | ---: | ---: | :--- |
| r1 | probe, `allowedTools: ["Read"]`, no hook | 12 s | 3 | read ran; `ls crates` ran although Bash was not allowed; Write refused: "User refused permission to run tool" |
| r2 | probe, hook on | 7 s | 1 | Bash and Write refused with the hook's reason, quoted back by the model |
| r3 | scout (RowExtra literals), hook cap 10 | 42 s | 5 | 24 literals, 24 of 24 quoted lines match |
| r4 | `claude -p` bypassPermissions, hook denies Bash, asks for Write | | | deny held, reason reached the model; ask came back as a refusal with its reason; no file written |
| r5 | scout, hook cap 3 | 30 s | 3 | 24 literals; finished inside the cap |
| r6 | scout, no hook | 30 s | 4 (+ToolSearch) | 24 literals |

Findings:
- A hook in `<step cwd>/.claude/settings.local.json` loads in a pi-workflows Claude step.
- A PreToolUse deny reaches the model as `PreToolUse:<Tool> hook error: <reason>`; Haiku carries on.
- Without a hook, `allowedTools` does not stop read-only shell commands (`ls`) in default mode.
- Claude loads the workflow tool with `ToolSearch` (`select:mcp__workflow__workflow`); a gate must allow that call.
- Large tool results are saved under `~/.claude/projects/<cwd>/<session>/tool-results/` and read back
  with Read; a paths-inside-the-checkout rule must allow that folder.
- The step sees the account's claude.ai connectors (Gmail, Calendar, Drive, Wispr Flow) as deferred
  tools; none were called (r1 debrief).
- In headless bypass mode a hook deny holds and an ask is refused. Interactive bypass not tested.
- The Stop hook never ran: every step submitted, and the step ends the turn on submission. Untested.
- Independent count of RowExtra literals without `..`: 25 against the scouts' 24; the extra one is
  not yet identified.
