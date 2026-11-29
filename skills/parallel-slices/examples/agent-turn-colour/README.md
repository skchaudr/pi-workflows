# Worked example: a task-generating slice, Agent Turns colour

A task-generating slice returns a task packet, not code. The packet is the input of a later code-generating slice. This example writes one packet twice for the same change, first with a zero-tool writer, then with the same writer fed by narrow tool-using scouts, and compares the two.

The change, in the operator's words: "then for agent turns, I think its fine as is but color code each workflow to give some visual distinction". Repository: grok-build, source as of `04f8c309`.

## Stages

| Folder | Stage | Model calls |
| :--- | :--- | :--- |
| `0-zero-tool/` | Baseline: the zero-tool writer's packet and the coordinator's answers to it | 1 Flash writer (done 2026-11-28) |
| `1-scouts/` | Two scouts, one question each, run as a pi-workflows workflow with a tool-call cap | 2 Flash scouts |
| `2-writer/` | The same writer, with the baseline input plus the checked scout reports | 1 Flash writer |
| `3-compare/` | The two packets compared on the baseline's gaps; implementer prompt dry-rendered, not sent | none |

## Stage 0: the zero-tool baseline

`gemini-3.8-flash`, `thought_level=high`, sent through `slices acp` (agy). The writer saw only its prompt: an objective, five coordinator picks, and about 80 KB of source excerpts.

| File | What it is |
| :--- | :--- |
| `writer-prompt.md` | The exact prompt sent |
| `packet.md` | The returned packet, unchanged |
| `writer.usage.json` | 272 s, 0 tool calls, 45,338 tokens in, 61,193 out (56,049 thinking) |
| `coordinator-answers.md` | What the coordinator had to add before the packet could go to the implementer |

The coordinator's review found two gaps. Both are facts the writer could not see in its prompt.

1. **Palette.** The packet picked six `Theme` colours for the workflow hash. In the shipped themes three pairs are the same colour: `accent_user` = `accent_system`, `accent_thinking` = `gray_dim`, `accent_verify` = `accent_running`. The prompt held the `Theme` struct (field names only, `tokyonight.rs` lines 46-145), not any theme's values. The coordinator replaced the palette by hand.
2. **Existing `RowExtra` literals.** The packet adds a field to `RowExtra` and asked the coordinator how many existing test literals list every field. The coordinator counted 18 in `ledger.rs` and added `record_ids: Vec::new()` to each during integration. (At integration, together with a second packet that touched `RowExtra`, 26 literals were edited; source: grok-build `task-scripts/acpx-disclosure-review/packetgen-v2/run-log.md`.)

Everything else checked out in review: the hash and its worked example (`ship` 4, `deploy` 5), the helper names in `bundle.rs`, and the join through `RowExtra`. The implementer (Neon) returned 7 edits, all matching once; it landed in grok-build `ef18bbdf`.

The scouts in stage 1 exist to close those two gaps and nothing else.

## Stage 1: scouts as workflow steps

The scouts run on agy as pi-workflows agent steps, with agy's settings and a tool-call cap set by the step. Why that is needed and how the step is set up: [`docs/AGY_HARNESS.md`](../../../../docs/AGY_HARNESS.md).
