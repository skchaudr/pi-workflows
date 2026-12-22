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
