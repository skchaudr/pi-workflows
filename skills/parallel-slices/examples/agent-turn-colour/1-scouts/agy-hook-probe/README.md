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
