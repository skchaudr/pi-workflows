# AGENTS.md

## The code is the authority, not the docs

Sab's rule, 2026-12-30. When a doc, skill or plan describes behaviour that the code contradicts, the
code is right. Fix the text or remove it. Do not open a question about which one wins. Plans that
are finished or abandoned go to `docs/archive/`.

This covers descriptions of behaviour. The rules in this file are instructions, and they still bind.

## Memorable events

Read these before you design, change or launch a workflow. Each one cost a real run.

- **2026-12-18, spec-to-preview estimator pilot.** Two runs failed on workflow bugs, not on the
  generated code. Run 1 gated on the full Aqua Stone test suite, which already failed on `main`.
  Run 2 lost its only repair to a lint and build collision, then stopped on a toast the browser
  script never expected. Record: [Spec to preview run log](docs/plans/2026-12-18-spec-to-preview-run-log.md).

  > This run went exactly the way you warned it would. Agents piled on recovery logic, injected
  > failures and motion passes, and nobody checked the one basic thing. The complexity hid the
  > obvious failure.
  >
  > The core idea worked. Fable built the change in 9 minutes, and its estimator tests passed. One
  > wrong line blocked the rest.

  Rules from it:
  - Build the minimal workflow first. Add a check only after a run shows it is needed.
  - Before a run, execute every gate and browser script against the real base and change. Each
    must pass on the base before it can gate the change.
  - Never make the user regenerate accepted work. Start from the saved output instead.

- **2026-12-24, `hub-tui` panel rebuild.** Run `20261224T172846800Z-hub-tui-c60b8fff` gated
  `BUILD` → live `review` on broad `--release` unit tests (`views::*` + `grok-acpx-acp`). Two
  rounds (~14 minutes + 2 extra `integrate` loops) blocked on 5 stale UI tests and 1 flaky
  unrelated socket test for zero real catches, while live `review` caught the actual UI bugs.

  Rules from it:
  - Tests do not block a workflow by default. Every test in a blocking gate must have an explicit
    argument for why it *must* block (a real functional invariant, not AI-generated tests pinned
    to implementation details). If you cannot make that argument, it cannot block.
  - Do not run `--release` test compiles inside an inner repair loop; keep inner-loop checks in
    debug mode and run `--release` once for final build/review/install.

- **2026-12-27, `aa-hub-rooms` 8-slice run (M1).** The workflow lived only in hidden agent scratch
  and an untracked M1 folder, was reported as audited without checking proven slice templates or
  piloting one slice live, and shelled out to `claude -p --output-format text` inside an `action()`
  node instead of using a native `agent()` step. Seeing `claude -p`, the M1 agent "raised" the
  output token cap to 64k, unknowingly halving Opus's 128k default; every 64k–128k slice split
  across two assistant messages, and plain-text mode dropped message 1, failing all four first-wave
  slices. Archived workflow: `aa-cli/workflows/archive/aa-hub-rooms.workflow.ts`.

  Rules from it:
  - Never shell out to `claude -p` (or any agent CLI) inside an `action()` node; use native
    `agent()` steps (ACPX streams full replies and continues past `max_tokens`) or `slices.py`.
  - Never set an explicit output token cap without verifying the model's real default first (setting
    64k cuts a 128k default in half).
  - Keep every workflow definition in a tracked repository path (never only in scratch or untracked
    run folders) and pilot one slice live before fanning out.

Add a dated entry here for each event like this, and cite its record.

## Project memory

Before acting on plan state, ownership, rules or what's next, query the project's objects in `.mygraph/objects.jsonl`: one JSON object per line, rebuilt by a git hook after each commit. Filter by field first; search for words only to narrow the result.

| Field | What it holds |
|---|---|
| `meta.kind` | `commit`, `file`, `file-section` |
| `status` | `current` (at HEAD) or `historical` (commits) |
| `meta.path`, `meta.heading` | the file, and the heading of the section |
| `affects.files[].path` | files a commit touched |
| `evidence[0].ref` | where it is written: `path:line` or a commit sha |
| `summary` | the original text, unchanged |

This repo has no rooms yet, so every object has `type` `observation` and room `root`; do not filter on those.

```bash
f() { jq -r "select($1) | \"\(.evidence[0].ref): \(.summary[:200])\"" .mygraph/objects.jsonl; }
f '.meta.path=="docs/DESIGN_PHILOSOPHY.md"'                                         # the sections of a file
f '(.meta.heading//"")|test("recovery";"i")'                                        # sections by heading
f '.meta.kind=="commit" and any(.affects.files[]; .path=="docs/WORKFLOWS.md")'      # a file's history
f '.meta.kind=="file-section" and (.summary|ascii_downcase|contains("human gate"))' # a word, in document sections
```

- `current` on a file only means it is still at HEAD, not that it is still true. Open `evidence[0].ref` before acting on it.
- No `.mygraph/` folder on this machine, or no field fits the question: `python3 ~/repos/MyGraph/tools/mygraph.py ask pi-workflows "<question>"`.

## Definitions

`definitions.jsonl` at the repo root says what this project's words mean and how they relate, one line per term and scope.

- Unsure what a word means here? Check first: `rg -i '"term":"packet"' definitions.jsonl`. The line whose scope is the closest folder wins; `/` covers the whole repo.
- `relations` holds how a term connects to others, as [verb, term, condition].
- Use a defined word as it is. Do not repeat its definition in docs.
- Not there, or it means something else in this folder? Add a line in the same format, then carry on. Define a word only when its meaning here would surprise a capable agent.
- Meaning changed? Edit the line; git keeps the old one. Never add a second line for the same term and scope.
- `draft` means Sab has not confirmed it. Only Sab's word makes it `current`.

## Checks

Match the check to the files you changed.

A documentation change is finished when you have read the diff and confirmed the claims, links, and
formatting in those files.

A change to code, tests, workflow definitions, or runtime behavior is finished when these pass, USE THIS SELECTIVELY: 

```bash
npm run check      # oxfmt check, oxlint, tsc, build, vitest with coverage (85% thresholds)
npm run test:e2e   # non-destructive end-to-end test against the real pi runtime
npx slophammer-ts@latest dry .
npx slophammer-ts@latest check . --only ts.dependency-boundaries-required
```

WHEN THE OCCASION CALLS FOR IT: 

Run one real-model live E2E when that change alters model handoff, tool use, prompts, provider
routing, or recovery. 

If a check fails for a reason outside the change, report the failure and the reason. Leave it. (Or if you are Codex plan to abort everything and fail everything, because somehow that is reasonable?)

Repository rules:

- Use Conventional Commits for commit messages and PR titles.
- Respect the dependency boundaries in `slophammer.yml`: `src/workflows` never
  imports pi or the other layers; `src/extension` and `src/viewer` may import
  `src/workflows` and never each other.
- Persisted structured values use camelCase fields and versioned `schema`
  identifiers. Live durable state follows `docs/SQLITE_STATE.md`.
- Automated tests must not write outside temp directories, call real models, or perform destructive
  actions. A real-model live E2E is a separate manual validation run, used when the change alters a
  path the automated checks do not exercise.
- Do not add arbitrary limits to user-visible output. Add a limit only when a named external
  interface requires it. Document that requirement and keep the complete result available.
- New engine features need unit tests and a section in `docs/WORKFLOWS.md`.

## Required recovery behavior

Follow [Required recovery behavior](docs/DESIGN_PHILOSOPHY.md#required-recovery-behavior).
These are part of the product design, not optional presentation features:

- Preserve a post-workflow model turn to explain results, inspect failures, correct mistakes, and automatically continue or restart within existing permission. Explicit user cancellation stops automatic continuation. A workflow-specific summary node is not a replacement.
- Preserve bounded missing-submission reminders so the model can submit or correct the exact pending result instead of leaving the workflow waiting silently. Respect active turns, pause, cancellation, accepted results, and protected human decisions.

## Every unapproved workflow aborting mechanism MUST BE ROOTED OUT 

- Preserve accepted work and existing authority checks. Never blindly repeat uncertain side effects.
  Stop with a clear blocker when safe recovery or reminder attempts are exhausted.
- Do not remove, disable, or narrow either behavior without explicit user approval for that specific
  change. A refactor, alpha hard cut, or general architectural principle is not that approval.
- Test the actual model handoff, correction, bounded recovery, and cancellation behavior. The presence
  of restart APIs or tests that merely assert no further turn occurs is not proof of preservation.
- The general post-workflow turn and missing-submission reminders still require runtime restoration.
  Do not mark that work complete based on documentation changes or narrower repair paths.

## Built-in workflow skill style

Skills that start a built-in workflow must help the model make one complete start call. Follow this
structure in every such `SKILL.md`:

1. Put a `Start the workflow` section near the top.
2. State when to list workflows and when to make the single `start` call.
3. List every input field that affects scope, authority, safety, routing, or completion. Explain how to
   derive it from the conversation, when to omit it, and its safe default.
4. Include one exact, valid JSON `workflow` start example. Use obvious placeholder values and tell the
   model to replace them with facts from the conversation. Do not use comments or ellipses inside the
   JSON.
5. Tell the model to build the complete input before it starts. Do not rely on later turns to repair
   omitted fields.
6. Keep the active-workflow guard: a skill loaded inside a workflow step completes that step and does
   not start a nested workflow.

For workflows that can mutate code or remote state, examples and field rules must include:

- an absolute repository path;
- a concrete scope that names allowed repositories and allowed edit, test, commit, push,
  pull-request, merge, release, and deployment actions;
- inherited user and repository constraints;
- the base branch; and
- explicit merge and release authority, defaulting to false when authority is absent.

When one repository and task are unambiguous, instruct the model to derive a narrow scope instead of
asking the user to restate it. A repository path alone is not a scope. The derived scope must exclude
unrelated repositories and consequential actions that the user did not authorize.

Keep examples short enough to copy as a unit, but complete enough to execute after placeholder values
are replaced. Use the same headings and field language across the built-in workflow skills.

## Alpha compatibility policy

pi-workflows is in alpha. Until the repository explicitly leaves alpha:

- Do not preserve backward compatibility unless the user explicitly requires it for a task.
- Change persisted schemas and public contracts in place. Keep their current version identifiers.
- Do not add `v2` schemas, compatibility readers, migration shims, dual reads, dual writes, aliases,
  deprecated paths, or feature flags only to support older alpha state.
- Remove the superseded implementation in the same change.
- If old local state is incompatible, fail with a clear reset instruction. Do not silently
  reinterpret or delete that state.

For changes that affect what operators can see or do in Grok Build, read the workflow operator map at `~/repos/grok-build/docs/workflow-operator-map.md` on the Mini.
