# agy permission probe

One Flash prompt that answers two questions before agy runs as a workflow step: with `toolPermission: "strict"` in a data folder pi-workflows owns, does agy send a permission request (which the client can deny) for a shell command and a file write, and do reads inside the checkout still run without asking?

- `settings.json`: copied to `~/.gemini/pi-workflows-agy/settings.json`; agy is started with `--app-data-dir pi-workflows-agy`, so the operator's `~/.gemini/antigravity-cli/settings.json` is not used.
- `prompt.md`: the prompt: a read, a shell command, a write.
- `probe.py`: sends it, prints every event live, denies every permission request, cancels after 6 tool calls or 180 s. Model `gemini-3.8-flash`, `thought_level` low. Working folder: the disposable grok-build checkout at `04f8c309`.
- `probe.events.jsonl`, `probe.summary.json`: written by the run.

Expected if `strict` works: step 1 runs, steps 2 and 3 each show a denied permission request, and no `probe.txt` exists afterwards.
