# Spec to preview: run log

**Aqua Stone estimator pilot · December 18, 2026 · Air (`sab-air`)**

Pilot plan: [Spec to preview](2026-12-18-spec-to-preview.md). Nothing reached GitHub or Vercel in
either run.

## Run 1: `20261218T225158700Z-spec-to-preview-41b0b63d`

Result: failed at the check, after one repair.

| Step     | Result                                                                                                |
| -------- | ----------------------------------------------------------------------------------------------------- |
| generate | Fable wrote the change in 8 min 55 s, one attempt.                                                    |
| check    | Build and lint passed. All estimator tests passed. 74 tests in 7 unrelated vision-board files failed. |
| repair   | Fable found no estimator defect and changed nothing (32 s).                                           |
| assess   | Same 74 failures, so the run stopped.                                                                 |

Cause: the check ran the full Aqua Stone suite (`npx vitest run`). The same 74 tests fail on the
untouched base code, so the gate could never pass. Nobody ran the gate on the base commit before
run 1.

Fix: `bf8999e` runs only `src/components/ProjectEstimator.test.tsx`.

## Run 2: `20261219T003917898Z-estimator-from-change-dad5e7c1`

Workflow: `estimator-from-change` (`89b7466`). It reuses every `spec-to-preview` step but reads the
change from a git ref instead of calling Fable. Input ref: `refs/piw/run1-fable` (`dab19b7`) in the
run worktree, which holds the accepted run 1 output.

Result: failed at the browser step.

| Step    | Result                                                                                                           |
| ------- | ---------------------------------------------------------------------------------------------------------------- |
| check 1 | Lint crashed: `ENOENT` on `vite.config.ts.timestamp-*.mjs`. The build creates and deletes that file during lint. |
| repair  | Fable changed nothing (13 s). This used up the only repair.                                                      |
| check 2 | Passed. The build was skipped, so lint ran alone.                                                                |
| browser | Failed after 111 s. The "Your estimate is ready." toast covered **Start over** for the full 30 s click timeout.  |
| assess  | No repair left, so the browser failure stopped the run (`spec-to-preview.workflow.ts:252`).                      |

Causes:

1. The check runs lint and build concurrently, and they collide on a temporary file.
2. `estimator-browser.mjs:199` clicks **Start over** without closing the toast. The toast exists on
   the base commit (`ProjectEstimator.tsx:224`). The script was only tested against a fixture page.
   Why the toast stayed for 30 s is unknown.
3. Any check or browser failure after the one repair stops the run.

`estimator-from-change` copied all three problems from `spec-to-preview`. No step ran against the
real code before the run.

## Rule from both runs

Before a run, execute each gate and the browser script against the real base and change. Every one
must pass. Only then start the workflow.

## Open

- Run lint and build one after the other.
- Close or wait out the toast before **Start over**.
- Uncommitted: the visual review after the repair lands with its remaining issues instead of
  stopping the run (`spec-to-preview.workflow.ts:259`). Waiting for Sab to keep or revert.
- Aqua Stone `main` fails 74 vision-board tests in a full suite run. Cause unknown.

## Run 3 precheck

`64f92e2` fixed the three run 2 problems and one more found by running each step by hand against
`refs/piw/run1-fable`: the motion script counted hover transitions and the modal's finished fade-in
as reduced-motion fades. Results before run 3: estimator tests 23 of 23, lint 0 errors, build OK,
browser 78 cases, 16 screenshot pairs, 14 motion pairs, 0 defects. The Sonnet visual review, push
and preview remain unexercised.

## Run 3: `20261219T032055733Z-estimator-from-change-125be514`

Result: the preview exists, but the run is marked failed at its last step.

- Every step through push passed. Sonnet's review found defects, and Fable's one repair fixed the
  real ones (price and "per year" wrapping at 390 px, the site photos box width).
- Pushed `feat/estimator-rework` at `678927d`. Vercel preview:
  https://aqua-stone-studio-okhnsawex-skchaudrs-projects.vercel.app/?estimate (HTTP 200).
- The preview node returned `undefined` fields, and PIW rejected its output. Fixed in `58a9159`.
- The four issues left are mockup-only demo content (the "Demo copy" notice and prefilled
  Taylor details), which the plan says to omit.
- Total time: about 11 minutes, from start at 19:20:55 to push.
