# Lessons from the piw keyboard UI run

The operator repeated an earlier text-only TypeScript generation method for the Rust piw viewer. Independent requests produced complete files from focused context and fixed public interfaces. A coordinating agent compiled, corrected, and wired the results. The method does not depend on Claude or a particular generation model.

The Rust run used `google/gemini-4-argon` through OpenRouter, an intentional operator choice. The model is the operator's choice; a cost comparison informs that choice and does not override it.

Source-checkout evidence (not dependencies required to install this skill):

- `task-scripts/piw-tui.py`: slice contracts, context injection, dry run, selective dispatch, staged files, and raw returns.
- Commit `1b55c91`: the initial eleven generated outputs. Later work added a node-details popup slice; do not hardcode the batch count.
- Commit `a67b1ca`: generated node-details popup plus integration corrections, including reverse focus with Shift+Tab and graph key hints.
- Commit `d9e1f75`: corrected Space back to global play/pause; only Enter opens the node popup.
- Merge `03e1df8`: the integrated keyboard-first viewer work.

## What transfers to another task

- Independent file ownership plus explicit interfaces made useful parallel generation possible without workers touching a shared worktree.
- The geometry-only graph navigation slice needed only the real `NodeBounds` declaration and coordinate semantics, not the whole viewer.
- Help and an independently generated keyboard audit needed the same reserved navigation keys. Isolated context is useful only when shared facts stay consistent.
- `select_graph_node` initially selected a historical executed step, not an arbitrary graph node. A helper's name was not enough to establish its semantics; keyboard focus and replay selection needed deliberate integration.
- The coordinator reported compilation after one typo correction, but later hands-on use still found missing reverse focus. Test Tab and Shift+Tab, not merely the presence of a key handler.
- A popup addition briefly assigned Space a second role that conflicted with global playback. Exercise shortcut precedence across focus and modal states, not only isolated module tests.
- A newly discovered gap can be another focused generation request. Preserve accepted modules and revise the relevant contract, wiring, documentation, and regression coverage rather than restarting the batch.

These are execution lessons, not proof that all current viewer behavior is verified or that a particular cost or code volume will recur.

## Wiring baseline from git history (2026-11-17 batch)

Read from commit times only, on 2026-11-29. Commit times are when work was saved, not when it started, and the operator says the gaps were probably not sustained wall-clock work, so no interval below is a wiring time. Git records neither when the send began nor when the last return arrived, nor how many checks failed first. The wiring stage has not been measured; this is a timeline, not a baseline.

| Step                                               | Commit                          |         Time | What it holds                                                    |
| :------------------------------------------------- | :------------------------------ | -----------: | :--------------------------------------------------------------- |
| Engine fix before the send                         | `11de708`                       |        13:04 | prefer the OpenRouter key, reject empty returns                  |
| Generated outputs saved                            | `1b55c91`                       |        13:06 | the eleven returns                                               |
| Modules added, unwired                             | `6037db8`                       |        13:08 | 14 files, 3,408 lines                                            |
| Modules wired                                      | `5de31d9`                       |        13:44 | 4 files, +431 −42; 36 min between the two commits                |
| Follow-up fixes after first use                    | `6768916`, `d284ee6`            | 13:49, 13:50 | footer glyphs showing through the filter; a missing-file warning |
| Follow-up fix                                      | `48ccb3b`                       |        14:59 | inspector title names the tab keys                               |
| Gaps found in hands-on use, plus a new popup slice | `a67b1ca`                       |        20:13 | +2,477 lines; Shift+Tab and graph key hints missing              |
| Shortcut conflicts                                 | `d9e1f75`, `f0103e8`, `24d8b37` |  20:44–23:38 | Space role, Enter from the Runs pane, node order                 |

Reading: the follow-up commits are continual improvement outside the initial slices' scope, not failures of them. Shift+Tab, reverse focus and the Space/Enter precedence were the inferred step: the operator intended them but the slice contracts never stated them, so no slice produced them. The lesson is that the contracts and the integrator's checklist must state such behavior explicitly. What the history cannot say is how long wiring took, or how much of the later work an integrator would have caught.
