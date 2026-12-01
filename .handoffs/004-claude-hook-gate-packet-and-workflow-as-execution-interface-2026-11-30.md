# Handoff 004: Claude hook gate packet is ready for a builder; Sab wants a stepped, always-approve-off replacement for interactive Claude sessions

2026-11-30 18:51 PST · written by Claude Code (Sonnet 5.5) on sab-air.local · follows 003 in `.handoffs/` (001–003 not read by this session) · Delta thread "Parallel slices workflow in agy acpx"

## Purpose

Sab's words: the parallel-slices chain should be "proven with agy via acpx exec, runnable from Delta/Rex": constrained-tool scout, task packet, text-only builder slices, an integrator/wiring step gated by `npm run check`, then his testing. "Everything should durably land in the pi-workflows repo." He wants to see what it looks like "for *me* to get handed a task packet, run it directly, then send it to the background." Flagship project tasks get crafted carefully later: "I wont leave up to chance".

The thesis, in his words (18:55): "The emphasis is moving away from chat as the execution surface, that's the entire point of this, where there is a blackbox handoff and the agent goes and even if there is a rough plan the agent still chooses how to go about it. Like, the eagerness to just execute, makes it clear, the workflow has to become the execution interface." So: chat is for codesigning the task; the workflow is where execution happens, bounded by its tools, caps, checked outputs and gates, and the agent decides its own route inside those bounds.

Latest direction (his words): "I am sick of giving claude so much control and freedom when it continually has proven it is incapable of using it properly." Plan a replacement for Claude Code interactive sessions on acpx and pi-workflows. In his words, "it's actually acpx and pi-workflows and turning off always approve" that gives the control. His idea: "a step by step that just like the builder slices, is on the precipice of doing big changes and outputs of work, step by step until the green light is go". He thinks "plain text makes sense" as the input that codesigns a run (Rex pane `01a22f0a-4470-7e48-ba53-27c3da20db87` on the Mini, read with `rex -S M1-Mini capture -b <id>`).

## Current state

| What | Where | State |
|---|---|---|
| This worktree | `/Users/sab-mini/repos/pi-workflows/.delta/worktrees/6h3r230ka6d6/pi-workflows` (sab-air) | `main` at `2562cf4`, clean except untracked `skills/parallel-slices/scripts/__pycache__/` |
| `origin/main` | github | `ed6cde6`, three commits ahead of this worktree, from another thread: they add `skills/parallel-slices/loop/` (`loop.workflow.ts`, `check-loop.ts`, `land_changeset.py`, `apply_edits.py`). Not pulled or read here; this handoff doesn't depend on them. |
| Mini repo | `~/repos/pi-workflows` on sab-mini | at `ed6cde6`; uncommitted `AGENTS.md` (+2 lines), `project-context.md`, `what-we're-building.md`, `skills/parallel-slices/examples/claude-reps/ask_hook.py`, `scripts/__pycache__/`. Not this session's. |
| Packet 1 | `skills/parallel-slices/examples/claude-hook-gate/2-writer/claude-hook-gate.packet.md` | corrected and pushed (`2562cf4`); never sent to a builder |
| Rex | sessions `twenty-crm-state`, `top-rankin-site`, `ssh-claude-path`, `loops` | none are this session's; no acpx or slices process was running at 18:51 |

## Finished (and how it was checked)

- `slices acp --rex` fixed (`--rex-session`, default `slices`), `slices check` packet validator, return parser accepts a trailing `=== END OF FILE ===`, replay refuses the run's own events file. Checked: engine tests, 24 passing at the time (`test/parallel-slices-engine.test.ts`). Commits `6354ea8`, `382295a` and earlier, see `git log -- skills/parallel-slices/scripts/slices.py`.
- Writer task runs on this machine from vendored grok-build scripts (`6354ea8`). The writer ran once on Gemini: 319 s, return 11,385 bytes (`run-1.md`).
- Packet 1 written from that run and reviewed against source (`d69d818`, `dbf84f4`). The review found three gaps, fixed in `2562cf4`: missing line ranges, and the gate was assumed to need no change.
- Established from transcripts, with sources:
  - Jev probes on a Houzz account change: session `4afac511-70e8-4fee-817b-70ebd1ff1e00` in `~/.claude/projects/-Users-sab-mini-repos-Client-Repos-WATER-AND-STONE-WORKSPACE/`, lines about 6747–7699. 8 real Chrome-in-Chrome calls: reads 0.06, 0.13, 0.28 (pass); name fill 0.93, Update click 0.97, `/changeUserEmail` 0.79, email fill+click 0.98 (stop); a later read 0.48 (uncertain). Four earlier probes there used hand-written descriptions, not real inputs. The exact question and inputs are in that file.
  - Claude drove a browser through Bash `terminal-browser` in some sessions: 380 calls in `top-ranking-education/c164d54d…` (a Wix dashboard task, with `tb(){…}` wrappers), 10 in the Houzz session. That is all it shows. It says nothing about how often.

## Built but not seen working

- **Claude hook in pi-workflows:** does not exist. The packet is the plan. The hook and gate changes are not built, compiled or tested.
- **One live Haiku check is owed**: whether Claude treats `Bash(rg)` as the exact command `rg`. The packet translates `Bash(rg)` to `Bash(rg:*)` on that belief.
- **Jev as a decider:** not built. Never run on `terminal-browser` commands, only on Chrome tool calls.
- `npm run check`, `npm run test:e2e` and a live model run were not repeated after the latest changes (only engine tests, oxfmt and slophammer dry earlier). `test/prepare.test.ts` fails on clean main (pre-existing).

## Ahead

1. **Resume point:** find out whether a pi-workflows step can hold one session across several turns, or whether each step is one turn with a fresh session. Read `src/server/acpx-executor.ts` (`runAgentStep`, `AcpxStep.drive`) and `docs/WORKFLOWS.md` around lines 312–340. It decides how the stepped, blackbox-handoff design (Purpose) plugs into the gate, the Claude hook and Jev.
2. Packet 1: send the corrected packet to a builder. Which model is not decided. Re-render `writer-tasks_out/_prompts` first only if the writer is re-run; it still holds the old objective.
3. Packet 2 (browser hook: ask before click, type, submit, navigate): not written. No objective file or writer task exists. Sab wants to design it; the design discussed is rules first (allowed tools, tab cap on `new-tab`), then Jev for what rules can't settle, then Sab for stops and uncertain. Jev only returns check, score or choice, so the hook builds the question and the text from each call.
4. Test Jev on real `terminal-browser` commands. 380 rows with the agent's sentence before each were saved to `/tmp/tbrows.json` on sab-air (scratch, may be gone; rebuild from `c164d54d…`). Show Sab the exact inputs given.
5. Housekeeping: `acp-neon-runbook.md` has stale `/Volumes/Mini-SSD/offload` paths; `references/runs.md` has no ledger row for the smoke and writer runs; `__pycache__` untracked here and on the Mini; unexplained intermittent "quota: unknown" in a `rex run` pane.

## Rules Sab set in this work

- Never report that something using Jev failed or passed without giving him the inputs it was given.
- Do not generalize from one or two sessions ("mostly" was called made up). Say what a source shows and no more.
- The gate must understand Claude's tools (`Bash` and its `command`). He rejected replicating another agent's harness and called asking about it unnecessary.
- Hooks fire on Claude however it is started (ACP or directly).
- Control is acpx and pi-workflows with always-approve off; the Claude hook adds reasons, counts and push-back on early stop.
- Commit to `main` and push together, with `Co-authored-by: claude-code <model>`.

## What went wrong, so it is not repeated

- Answered "What is the packet?" and "What is the hook?" about packet 1 for several turns. He meant packet 2, the browser hook, from a Rex summary. Ask which one when two exist.
- Presented hand-written Jev probes next to real ones as if equal, and wrote "Jev has a gap on `click @e206`" without testing it.
- Wrote "Claude's browser work mostly goes through Bash `terminal-browser`" from two sessions.
- A replay clobbered the saved writer events; rebuilt from his paste and documented in `run-1.md`; the engine now refuses it.
- An earlier reply gave two commands that were the same run two ways.

## Leftovers

- Leave alone: the Mini's uncommitted files above, Rex sessions listed above.
- Not seen by this session: the Houzz tab-flood run itself. Its account (a shell script opening 30–70 tabs through `terminal-browser`, session in bypass mode) is Sab's, plus one line in transcript `4afac511` saying bypass runs have no checks.
- Scratch on sab-air: `/tmp/jevuse.py`, `/tmp/tooltally.py`, `/tmp/tbrows.json`.
