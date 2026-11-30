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

## Run 2: `run2-stop/` (live, 2026-11-29 17:15, one Flash call, 19 s)

`sh run.sh <checkout> run2-stop allow-reads`: same hook and prompt; ACP permission requests for
reads inside the checkout allowed, everything else denied.

1. **The model follows a hook's reason.** Its answer quoted the deny reason word for word
   (`Did not work: tool call denied by pre-tool hook: Refused by the workflow step ...`), read
   `README.md`, and reported both steps.
2. **The `Stop` hook fires in ACP sessions and `continue` works.** Each time the model finished
   without a tool call the hook was called (`terminationReason: NO_TOOL_CALL`), and after
   `continue` the model answered the push-back ("I read 5 lines of README.md").
3. **The hook's "push back only once" check failed**, so it pushed back three times. It tested
   `continuationActive`, which agy's docs say is `true` after a Stop hook continued the turn; it
   was never true here. agy's own struct tags the field `continuation_active`, so the docs' name
   may be wrong; the hook did not log the raw payload, so which is unknown. A step must count its
   own push-backs, not rely on that field.
4. After the third push-back the model ran `git status; ls -la .gemini .pi` (not asked for). The
   probe hook allowed it (it denies only `Cargo.toml`); the ACP answer denied it and the turn
   ended (`end_turn`) without model text, the same ending as run 1.
