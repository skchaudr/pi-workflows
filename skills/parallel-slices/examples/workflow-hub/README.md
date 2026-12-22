# Workflow hub (grok-build, 2026-12-22)

Goal: `grok acpx` opens on a workflow list, workflows are edited step by step, and the run screens are less crowded.

- `records/`: status, timing, step results and final output of all 15 runs, exported with `pi-workflows run <id> --json`.
- Scouts: 5 runs of `scout-area`. Builders: 9 runs of `build-hub-slice`, four at a time.
- `land-hub`: place, integrate (42 min, 132 tool calls), verify, review (20 tool calls), land, install; 47m39s, no retries. Landed as grok-build `cdfa84be`.

What the run missed, found on the real screen afterwards and fixed in `5b1906ed` and `016c2d90`:
- The hub did not open at startup: a prewarmed session already existed.
- Every workflow read "never run": results came only from acpx runs, not from the workflow server.
- Code steps offered model and prompt settings.
- The tool-call count and F4 did not work from the narrow screen and the bench.

No step in `land-hub` opens the installed program and looks at it.

`Esc` on the list also dropped into an empty chat. Sab found that one by using it (fixed in `29af597e`).

## Where the time went

| | Lines |
|---|---|
| Builders wrote | 3,600 |
| Integrator removed or replaced | 97 (about 3%) |
| Integrator added | 465, half of it in `workflow_workbench.rs`, which joins the screens |

The builders' code was good. The integrator changed about 560 lines in 42 minutes, over 60 edits and 13 rebuilds of nearly 3 minutes each. Nine rebuilds came after two edits or fewer. It had a 200-call limit, but no limit on rebuilds and no instruction to group its fixes.

## Causes

1. **The lead did the design step by hand, outside any workflow, and nobody reviewed it.** Between the scout runs and the builder runs, the lead session merged the scouts' answers into `slices.json`, added code ranges, reworded one slice and wrote the function signatures for the three bench slices. The signatures were never compiled.
2. **Builder texts had gaps and contradictions that nothing checked.**
   - The scout's ranges for the example workflow started at line 44, so the import line was missing. The lead passed them on unchanged.
   - The bench builder was told to draw a footer, and also that the window draws it. The hints were drawn twice.
   - The picker builder could not see whether its program may use the existing workflow finder, so it wrote a second one.
   - Tool names were not spelled out for Claude steps and Pi steps.
   - `Enter` and `n` changed meaning, and no slice owned the old tests that press them. 27 old tests failed during integration.
3. **Builders reported gaps, and the reports became integrator work.** The bench source builder named the exact line to fix, and the picker builder asked for a swap. The lead read these notes before `land-hub` started and added them to the integrator's list instead of giving the builders what they lacked.
4. **The reviewer could not run what it judged.** It had Read, Grep and `git diff`, took 67 seconds, and passed the change while writing "I did not run the TUI, so the on-screen theme checks Sab requires are still undone." `piw-stages` already named reviewing only the diff as a mistake.
5. **Review notes went nowhere.** The review wrote five notes. They included the untested startup, the lost text after a failed first save, and "Tell Sab about these key moves". Only a failed verdict led to repair, so land and install ran with all five open.
6. **The integrator's own lines were not reviewed separately.** The reviewer was not told which lines were the integrator's.
7. **The approved screen was the lead's sketch.** Sab had called the look better and asked for a better home screen. The lead recorded that as approval, and the reviewer judged against it.

The first debrief reported minutes and rebuilds only. These causes came out of Sab's questions.

## What the next run needs as steps

- **plan:** one agent writes the slice list, with the signatures as real empty code in the checkout.
- **compile check:** that empty code compiles before any builder starts.
- **plan review:** a fresh agent reads each builder's text for missing or conflicting parts, against the user's own words.
- **builder follow-up:** a builder that reports "I could not see X" gets X and finishes its own piece.
- **integrate:** three rebuilds at most, enforced by the workflow, with the old tests named up front.
- **review:** opens the built program on the real screen before the push, and sees the integrator's lines apart from the builders'. Each note is fixed or shown to the user before landing.
