# Handoff 007: Workflow validator (`pi-workflows check`) and `workflows` CLI built and pushed on `main`

2026-12-19 02:55 PST · Antigravity (Gemini) · continues `006-estimator-run-1-2026-12-18.md`

## Purpose

Sab spent the day fighting `spec-to-preview` / `estimator-from-change` runs where the model's generated code worked, but added safety checks, guards, concurrent tool races, powerless `Read`-only repair steps, and strict JSON `undefined`-property crashes aborted the runs.

He wanted an offline, zero-friction CLI validator (`workflows` using `sk` + built-in `pi-workflows check`) that inspects any workflow before launch — showing gates, retry loops, judging nodes, `manualEffect` hardstops, explicit throws, unwelcomed switch routes, `undefined` JSON round-trip traps, and exhaustive state-machine paths, plus an on-demand `--run` live probe — without bolting a blocking runner into `server.ts` that could recreate the same failure-prevention trap one level up.

## Current state

Machine: `sab-air.local` (home dir `/Users/sab-mini`), branch `main`, clean working tree before this handoff commit, synced with `origin/main`.

| Path | State | Notes |
| --- | --- | --- |
| `/Users/sab-mini/repos/pi-workflows` | Clean, `HEAD` = `a24cc0a` (`origin/main` synced) | `dist/` is built from `a24cc0a` |
| `/Users/sab-mini/repos/pi-workflows/src/workflows/inspect.ts` | Committed (`a24cc0a`) | Core static analyzer, abort detectors, enforcement inventory, 5-check scoreboard, `runWorkflowProbe`, Mermaid statechart export |
| `/Users/sab-mini/repos/pi-workflows/src/viewer/check-command.ts` | Committed (`a24cc0a`) | `pi-workflows check` CLI, committed `.pi/workflow-approvals.json` loader, exit codes `0`/`1`/`2`/`3` |
| `/Users/sab-mini/repos/pi-workflows/src/viewer/cli.ts` | Committed (`a24cc0a`) | Dispatches `check` before shared viewer parser |
| `/Users/sab-mini/repos/pi-workflows/src/workflows/engine.ts` | Committed (`35aedce`) | Exports `assertJsonSerializable` (behavior unchanged) |
| `/Users/sab-mini/repos/pi-workflows/src/workflows/index.ts` | Committed (`5848358`) | Exports `inspectWorkflow`, `runWorkflowProbe`, `renderInspectionMermaid`, `assertJsonSerializable`, and types |
| `/Users/sab-mini/repos/pi-workflows/test/inspect.test.ts` | Committed (`a24cc0a`) | 11 unit tests covering all detectors, approvals, live probe, and CLI exit codes |
| `/Users/sab-mini/bin/workflows` | Untracked (in `~/bin/`, outside git repo), `chmod +x` | `sk` (`skim` 5.9.0) picker + live check preview wrapper pointing at `/Users/sab-mini/repos/pi-workflows/dist/viewer/cli.js` |
| `/Users/sab-mini/.local/bin/pi-workflows` | Untouched | Points to older installed copy in `/Users/sab-mini/.pi/agent/npm/node_modules/@osolmaz/pi-workflows` (does NOT have `check` yet) |
| `/Users/sab-mini/repos/pi-workflows/docs/audits/known-failures-candidates-2026-12-18.md` | Committed (`aac5d9a`, by Claude) | 41 candidate failures + 11 "extras"; awaiting strike-review |

No background agents, servers, or workflow runs were started by this session.

## Finished (verified)

- **Core validator (`f1c7eac`, `35aedce`, `d7b3411`, `5848358`, `a24cc0a`):**
  - Uses the real engine loader (`resolveWorkflowRef` + `validateWorkflowDefinition`), so mounted `includes` are flattened and audited together.
  - **Three verdicts & exit codes:**
    - `NO BLOCKERS DETECTED` → exit `0` (only when zero blockers AND all 5 known-failure checks ran via `--run` and passed).
    - `UNFIT TO RUN` → exit `1` (any blocking finding or explicit policy cap violation).
    - `INCOMPLETE` → exit `3` (non-zero; static checks passed, prints exact suggested `--run <nodes> --input '{...}'` command).
    - Bad CLI usage → exit `2`.
  - **Default blockers (`BLOCK`):**
    - `gate-missing-choice-edge`: `humanDecision` choice with no matching `switch.cases` entry.
    - `cycle-unbounded`: loop with no exit edge OR no `maxSteps` cap on the workflow.
    - `fixer-cannot-edit` / `fixer-no-intent`: repair/fixer agent with read-only/empty `allowedTools` or prompt that does not reference error context + fix intent.
    - `unwelcomed-switch-route`: callback returning a string literal for `switch.on` (`$.<field>`) not in `switch.cases`.
    - `bare-return-undefined`: bare `return;` or `return undefined;` in `run`/`parse`/`validate`.
    - `json-roundtrip-undefined`: returned object property with `: undefined`, unguarded `?.` (excluding boolean comparisons like `!==`), or path-skippable `outputs.<node>` without `??`/`||` or `JSON.parse(JSON.stringify(...))`.
    - `probe-*`: failed live `--run` check (`F-028` input parser, `F-035`/`F-037` action/check failures, `F-038`/`F-040` browser failures, `F-041` live `assertJsonSerializable`).
  - **Informational only (`INFO` / `WARN`, never blocking by default):**
    - `unhandled-failure`, `failure-no-fixer-turn`, `manual-effect-hardstop`, `agent-no-validate`, `agent-broad-tools`, `gate-no-timeout`, `explicit-throw` (`WARN`).
    - Bounded retry loops (`maxSteps` declared) pass by default and appear in the `Enforcement & Retries` inventory.
  - **Committed-only exception approvals:** reads `<repo>/.pi/workflow-approvals.json` (`{ "workflows": { "<name>": { "allowFindings": ["code:nodeId"], "reason": "..." } } }`) only when tracked and clean in git (`git ls-files` + `git status --porcelain`). Uncommitted local edits are ignored with `approval-file-uncommitted`.
  - **Compact 5-check scoreboard (`CHECKED (PASS)` / `CHECKED (FAIL)` / `NOT CHECKED`):** `F-028`, `F-035`, `F-037`, `F-038/F-040`, `F-041`.
  - **State-machine path analyzer:** enumerates completion paths, hardstop paths, chokepoints, cycles, and exports Mermaid `stateDiagram-v2` (`--mermaid`).
- **Verification run at `a24cc0a`:**
  - `npm run typecheck`, `npm run lint` (`oxlint --deny-warnings`, 0 warnings/0 errors), `npm run build` (`tsc -p tsconfig.build.json`).
  - `npx vitest run test/inspect.test.ts test/cli.test.ts` — 21/21 passed.
  - Smoke-tested on `/Users/sab-mini/repos/pi-workflows/.pi/workflows/spec-to-preview.workflow.ts` → `UNFIT TO RUN` (2 blockers: `fixer-cannot-edit` on `repair`, `cycle-unbounded` missing `maxSteps`).
  - Smoke-tested on `/Users/sab-mini/repos/grok-build/.pi/workflows/run-slices.workflow.ts` → `INCOMPLETE` (0 blockers, 9 info, exit `3`).
  - Verified `sk` 5.9.0 flags in `/Users/sab-mini/bin/workflows` via `sk --filter="run-slices"`.
- **Read-only verification of `src/server/recovery.ts` + `src/server/server.ts:5037-5085`:**
  - Confirmed `terminalWorkflowMessageRequired` (`server.ts:5081`) fires a `kind: "terminal"` recovery turn ONLY for `executionMode === "interactive"` runs (bounded by `MAX_RECOVERY_LAUNCHES = 2` and `15m` active timeout in `recovery.ts`), and blocks relaunch if an unsettled `manualEffect` remains `pending`/`applying`/`ambiguous`. Headless CLI runs (`pi-workflows start`) do not get a recovery turn.

## Built but not yet seen working live

- **Interactive `sk` TUI session of `workflows`:** `sk` flags were verified with `--filter`, but Sab has not yet run `workflows` interactively in a TTY to judge ergonomics/preview layout.
- **Live `--run` probe against the Aqua Stone worktree:** `runWorkflowProbe` is verified by unit tests (`test/inspect.test.ts`), not yet run against `/Users/sab-mini/repos/Client_Repos/WATER_AND_STONE_WORKSPACE/aqua-estimator-run`.
- **Live failed interactive run triggering the post-workflow recovery turn:** verified in source (`server.ts:5081`, `recovery.ts`), not yet observed on a live failed run.

## How to use it

```sh
# Interactive sk picker (current repo + recent state.sqlite runs + global) with live preview
workflows

# Check by short name (from inside a repo) or absolute path
workflows spec-to-preview
workflows /Users/sab-mini/repos/grok-build/.pi/workflows/run-slices.workflow.ts

# Print all completion + hardstop paths, or Mermaid statechart, or JSON
workflows spec-to-preview --paths
workflows spec-to-preview --mermaid
workflows spec-to-preview --json

# Live base/worktree probe (runs ONLY named compute/action/shell nodes; never LLM agents or gates)
workflows spec-to-preview --run prepare,check --input '{"repo":"/Users/sab-mini/repos/Client_Repos/WATER_AND_STONE_WORKSPACE/aqua-estimator-run"}'

# Optional explicit policy caps (never hinted as agent self-bypasses)
workflows run-slices --max-gates 0 --max-loops 0 --no-manual-effects

# Audit all project + global workflows in one pass
workflows --all
```

Committed exception file format (`.pi/workflow-approvals.json`, must be committed and clean in git):

```json
{
  "workflows": {
    "spec-to-preview": {
      "allowFindings": ["fixer-cannot-edit:repair"],
      "reason": "Repair submits full file strings to apply"
    }
  }
}
```

## Ahead

1. **Exact resume point:** Run `workflows` interactively in a terminal, then run the live probe against the Aqua worktree to test real output and UX:
   ```sh
   workflows spec-to-preview --run prepare,check --input '{"repo":"/Users/sab-mini/repos/Client_Repos/WATER_AND_STONE_WORKSPACE/aqua-estimator-run"}'
   ```
2. Trim `/Users/sab-mini/repos/pi-workflows/docs/audits/known-failures-candidates-2026-12-18.md` (strike non-failures) if you want additional curated checks promoted into `inspect.ts`.
3. Optionally verify a real failed interactive run delivers its `kind: "terminal"` recovery turn (settles open D5 / `server.ts:5081`).
4. Optionally update `/Users/sab-mini/.pi/agent/npm` install so `pi-workflows check` works directly alongside `workflows`.

## Rules Sab set in this work & what went wrong

- **Do not block plain nodes for missing `$result.outcome = failed` edges:** We briefly promoted `unhandled-failure` and `failure-no-fixer-turn` to `BLOCK` in `5848358`; that marked every normal workflow `UNFIT TO RUN` and would pressure agents into adding defensive failure-edge spaghetti (the exact failure pattern from today). Reverted to `INFO` in `a24cc0a`.
- **Do not move live preflight execution into `server.ts` / `workflow start`:** Blocking `start` with subprocess checks creates "X-012" — a flaky validator wedging every workflow launch.
- **Do not give agents a CLI self-bypass hint** (like printing *"pass `--max-loops 1`"* in an error message). Exceptions must come from a human-committed `.pi/workflow-approvals.json`.
- **`INCOMPLETE` must exit non-zero (`3`):** Exit `0` is reserved strictly for `NO BLOCKERS DETECTED` after `--run` checks pass.
- **Prefer `sk` over `fzf`** in `~/bin/workflows`.
- **Keep `oxfmt` scoped to modified files:** Running `npm run format` reformats unrelated files in the repo; use `npx oxfmt --write <only your files>`.
- **Commit and push completed work directly** without pausing to ask (per `~/AGENTS.md`).

## Leftovers

- `/Users/sab-mini/repos/pi-workflows/docs/audits/known-failures-candidates-2026-12-18.md` (`aac5d9a`): candidate registry from Claude's worker, untouched by this session.
- `/Users/sab-mini/.local/bin/pi-workflows`: still delegates to the older `~/.pi/agent/npm` package install; use `workflows` (which invokes `/Users/sab-mini/repos/pi-workflows/dist/viewer/cli.js`) until the npm install is updated.
- `/Users/sab-mini/bin/workflows`: lives in `~/bin/` (not tracked in `pi-workflows` git).
