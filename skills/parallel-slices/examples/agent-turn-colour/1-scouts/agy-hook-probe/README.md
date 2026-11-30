# agy hook probe

Question: can a pi-workflows agy step reject a tool call with a reason the model reads and acts on,
and keep a turn going when the model stops early? An ACP permission answer has no reason field
(see `docs/AGY_HARNESS.md`), so this uses agy's own hooks.

- `gate_hook.py`: denies any call naming `Cargo.toml` with a reason that points to `README.md`,
  allows everything else, and on the first `Stop` replies `continue` with one more request. Logs
  each call to `hook-calls.jsonl` with the location that loaded it.
- Two candidate locations, both scoped away from the operator's own agy:
  `~/.gemini/pi-workflows-agy/builtin/plugins/piw-gate/` (label `app-plugin`, inside the folder
  only pi-workflows' agy uses) and `<checkout>/.agents/hooks.json` (label `workspace`).
  `~/.gemini/config/hooks.json` is not used: every agy on the machine reads it.
- `run.sh <checkout>` installs both, runs `../agy-probe/probe.py` with `prompt.md` (strict
  settings, every ACP permission request denied, 6 calls / 180 s), prints the hook log, removes
  both installs.

Expected if hooks work: the `Cargo.toml` read is refused with the reason, the model reads
`README.md` and quotes the reason, then answers the `Stop` push-back.

## Result (live, 2026-11-29 17:10, one Flash call, 4 s)

In `run1-deny/`: `run.out` is the tab's output, `probe.events.jsonl` the full ACP stream,
`hook-calls.jsonl` the hook's own log.

1. **Location:** only `<checkout>/.agents/hooks.json` loaded (both calls logged as `workspace`).
   The plugin in `~/.gemini/pi-workflows-agy/builtin/plugins/` stayed on disk but never ran.
2. **Deny with a reason works.** The `Cargo.toml` read never reached ACP; its tool result, which is
   what the model reads, was: `tool call denied by pre-tool hook: Refused by the workflow step
   (workspace hook): Cargo.toml is not part of this question. Read README.md instead. 4 tool calls
   left.` The turn went on to the next call. (README.md was also step 2 of the prompt, so this run
   does not show the model following the reason.)
3. **A hook `allow` does not skip strict mode.** The `README.md` read was allowed by the hook, then
   still sent an ACP permission request; the probe denied it. That result read: `permission check
   failed ... user denied permission ... Do not attempt to circumvent this denial ... Proceed
   without performing this action.`
4. **The turn ended right after the ACP denial**, with no text from the model and no `Stop` hook
   call (stop reason `end_turn`). The first probe ended the same way. A hook denial kept the turn
   going; an ACP denial ended it. Whether the `Stop` hook fires in ACP sessions at all is still
   unknown, because no turn here ended any other way.
