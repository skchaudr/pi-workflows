---
title: "Open doc contradictions"
date: 2026-12-30
tags: []
---

# Open doc contradictions

Sab's rule, 2026-12-30: docs are not authoritative, the code is. Fix the text or remove it.

That rule closed ten of the seventeen questions that were here. Seven are left, because the code
cannot answer them: each is a choice about what the code or a skill should do. Write the choice on
the `Answer:` line. This prints nothing when all seven are answered:

```bash
rg -n '^Answer:$' docs/audits/open-doc-contradictions.md
```

Line numbers were read on 2026-12-30. They drift, so match by wording.

## Left for Sab

### 1. Is the recovery turn restored?

`AGENTS.md:154` and `docs/DESIGN_PHILOSOPHY.md:45` say the post-workflow turn and the
missing-submission reminders still need restoring. The code has both: a terminal result starts a
turn unless the run was cancelled (`src/workflows/workflow-message-content.ts:133`), and the server
sends two reminders and then fails the run (`src/server/server.ts:1509`). `AGENTS.md` forbids
calling it done without a test of the real handoff.

Suggested: run one real-model live E2E. If both turns arrive, delete the two "still needs
restoring" lines.

Answer:

### 2. Does `legacySources` break the alpha policy?

`AGENTS.md:190` allows no compatibility code. `src/builtins/catalog.ts:44` keeps hashes of older
`monitor` sources so runs started on them still load, and `docs/WORKFLOW_COMPOSITION.md:330`
promises that existing runs stay readable.

Suggested: delete both. This is a code change and needs a build.

Answer:

### 3. Do the built-in skills keep the pull-request flow?

Sab works on `main` with no pull requests. `skills/autoimplement/SKILL.md`, `README.md:421-422`
and `AGENTS.md:125` ("PR titles") describe a pull-request flow, and
`docs/WORKFLOW_ESSENTIALS.md:85` lists a guard that refuses `git commit` on `main`.

Suggested: keep it. The flow is what `autoimplement` does when a run grants pull-request
authority, and nothing forces a run to grant it.

Answer:

### 4. Is a scout told where to look?

`skills/parallel-slices/references/task-slices.md:14` says to name the file, struct or function.
`skills/piw-build/SKILL.md:68` lists "prescribing where to look" as a mistake.

Suggested: `piw-build` wins, because it is the newer lesson. Delete the `task-slices.md` line.

Answer:

### 5. Which copy of the operator map is the real one?

`AGENTS.md:202` and `project-context.md:2` point at `~/repos/grok-build/docs/workflow-operator-map.md`
(34 lines, last changed 2026-11-27). `workflow-operator-map.md` at this repo's root is a different,
newer copy (49 lines, 2026-12-13). Its line 13 cites `~/repos/grok-build-acpx-src`, which exists on
neither Mac.

Suggested: keep the copy in this repo, point both references at it, and delete the `grok-build`
copy.

Answer:

### 6. Must `piw-run` carry a start example and the nested-workflow guard?

`AGENTS.md:157` requires both of any skill that starts a built-in workflow. The five workflow
skills have them. `skills/piw-run/SKILL.md` tells the model to call `start` and has neither.

Suggested: the rule covers only the five. `piw-run` starts any workflow, so one example cannot fit
it. Say so in `AGENTS.md`.

Answer:

### 7. Two output limits with no named interface

`AGENTS.md:134` allows a limit on user-visible output only when a named external interface needs
it. Two limits name none: the presentation sizes in `docs/HUMAN_DECISION_PRESENTATIONS.md:157-161`
and `maxChars: 2_000` in `src/builtins/sanity-check.workflow.ts:369`.

Suggested: none yet. Someone has to read the code to see whether an interface stands behind each.

Answer:

## Still wrong, not yet fixed

Each of these is a doc against the code, so the rule already decides it. Nobody has made the edit.

- `docs/WORKFLOW_COMPOSITION.md:308` names a `repair.merge` input. The monitor has no such input.
- `docs/WORKFLOW_COMPOSITION.md:312` says the monitor authorizes repair by default. Not checked
  against the code.
- `docs/WORKFLOW_STEP_MESSAGES.md:236` says capture finalizes after the terminal notice without
  starting a model turn. That holds only for a cancelled run.
- `docs/WORKFLOW_OPERATIONS.md:3` says it holds the full rules that the skills summarize. The
  skills carry rules it lacks.
- `docs/HUMAN_DECISIONS.md:113` does not document the function form of `onTimeout`
  (`src/workflows/human-decision.ts:47-56`).
- `skills/parallel-slices/references/acp-neon-runbook.md:67` and `:94` use `pane_zoom`, a file that
  was removed.

## Closed

| What                                | How                                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| Which document wins                 | The code. The rule is at the top of `AGENTS.md`.                                   |
| Old plans beside current docs       | 56 plans from July to October moved to `docs/archive/` (`7cafd6d`).                |
| Terminal message and model turns    | `README.md` and `docs/WORKFLOW_STEP_MESSAGES.md` now match the code.               |
| Queued run and a changed definition | `docs/WORKFLOW_ESSENTIALS.md` and `skills/piw-run/SKILL.md` now say the run parks. |
| Wrong facts                         | Viewer and SQLite, monitor `repair`, reserved names, `browser-script`: fixed.      |
| One engine for slices               | `skills/parallel-slices/SKILL.md` now says one engine per route.                   |
| Gate answers itself on a timeout    | The code allows `onTimeout`. Nothing to decide.                                    |
| Checks against build approval       | `AGENTS.md` already says to use the checks selectively.                            |
| Primary operator surface            | The two texts did not disagree.                                                    |
| Skills that need missing things     | `autodoc` clones what it needs. The runbook line is listed above.                  |

The first version of this file, a 1,547-line inventory of every claim in the docs:

```bash
git show 23018be:docs/audits/piw-vision-ledger-2026-12-17.md
```
