# Claude step budget: live check (2026-12-18)

Run 1 is below. Run 2 is at the end, after `ToolSearch` was exempted.

One real Claude step through the real acpx runtime (`createAcpxRuntime`, acpx 0.22.0,
`@agentclientprotocol/claude-agent-acp` 0.93.0, Claude Code 2.1.300 bundled), model `haiku`,
`allowedTools: ["Read"]`, `maxToolCalls: 2`, with the `claude-mods/step-budget` mod. Script:
`scripts/live-claude-step-budget.mjs haiku <dir>` (exit 0). The running workflow server was not touched.

The prompt asked for four files read one at a time, then a submit of each result.

Files: `run-1.stdout.txt` (the script's one JSON line), `run-1/summary.json`, `run-1/activity.json`
(every tool event the step saw), `run-1.stderr.txt` (empty).

What the record shows:

- **The mod loaded** in the adapter's bundled Claude: `factoryInputs` shows the runtime was opened with
  `maxToolCalls: 2`, and the refusals in `activity.json` carry the mod's own wording.
- **Reads 1 and 2 ran** (`marker-one`, `marker-two`).
- **Read 3 was refused before it ran**: `tool call (failed): <tool_use_error>Refused by the workflow step:
  Read was not run. This step's limit of 2 tool calls is reached, 0 tool calls left. Submit your result now
  with the workflow tool, and say what is unfinished.</tool_use_error>`.
- **The model received the reason**: its submission put the refusal text, word for word, in `results[2]`,
  and wrote that file 4 was not read because the limit was reached. It made no fourth Read.
- **A `ToolSearch` call (the model looking up the deferred `mcp__workflow__workflow` tool) was counted and
  refused the same way** as call 4.
- **The submit still went through**: `mcp__workflow__workflow` ran with the budget spent, the step's
  `accept` saw one submission, and the step resolved. No agent process was left behind (`processesLeft: []`).

## Run 2: `ToolSearch` exempt

In run 1 the mod counted `ToolSearch` and refused it once the budget was spent. Claude uses `ToolSearch` to
load the deferred `mcp__workflow__workflow` tool, so a step that spent its budget first could be unable to
submit. The mod now exempts `ToolSearch` as well as the workflow tool: never refused, never counted.

Same setup (`run-2.stdout.txt`, `run-2/summary.json`, `run-2/activity.json`, `run-2.stderr.txt` empty):

- Reads 1 and 2 ran; read 3 was refused before it ran, with the same message as run 1.
- `ToolSearch` (`select:mcp__workflow__workflow`) completed and loaded the tool; no `ToolSearch` was refused.
- The submit went through and the step resolved; `processesLeft: []`.
- The model made no read past the third in this run either, so a refused fourth read is not in the record.
