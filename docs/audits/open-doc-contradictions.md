---
title: "Open doc contradictions"
date: 2026-12-30
tags: []
---

# Open doc contradictions

Seventeen places where this repo's docs, skills and code say different things. Each one waits on a
decision from Sab. Write the choice on the `Answer:` line. The file is finished when this prints
nothing:

```bash
rg -n '^Answer:$' docs/audits/open-doc-contradictions.md
```

Every line cited below was read at `23018be` on 2026-12-30. Line numbers drift, so match by wording.

This file replaces `piw-vision-ledger-2026-12-17.md`, a 1,547-line inventory of every claim in the
docs, written by ten workers on 2026-12-18. These questions were its Part III and keep their IDs
from it. Six IDs are missing because later commits settled them (see the end). The old file:

```bash
git show 23018be:docs/audits/piw-vision-ledger-2026-12-17.md
```

## Recovery and turns

### D1. Is the post-workflow recovery turn shipped or pending?

- Pending: `AGENTS.md:146` and `docs/DESIGN_PHILOSOPHY.md:45` say it still needs restoration.
- Shipped: `docs/archive/2026-09-08-workflow-recovery-plan.md:5` says `status: implemented`, and the limits
  exist in `src/server/recovery.ts:6-8`.
- Options: (a) declare it restored and delete the "pending" lines; (b) keep "pending" until one
  named real-model live E2E proves it; (c) split it: reminders shipped, general turn not.

Answer:

### D12. Does a terminal workflow message start a model turn?

- Yes: `docs/WORKFLOW_STEP_MESSAGES.md:24` and `:217`, and the code at
  `src/workflows/workflow-message-content.ts:133` (a turn unless the run was cancelled).
- No: `README.md:98` and `docs/WORKFLOW_STEP_MESSAGES.md:163`.
- Related: `docs/WORKFLOW_STEP_MESSAGES.md:183` says the server adds no reminder turn, and
  `src/server/recovery.ts:6` allows two.
- Options: (a) fix the README and STEP_MESSAGES to match the code; (b) narrow the rule to failed
  or timed-out runs; (c) mark STEP_MESSAGES as a plan.

Answer:

### D18. What happens to a queued run when its definition file changes?

- `docs/WORKFLOW_ESSENTIALS.md:65` and `skills/piw-run/SKILL.md:28` say running and queued runs
  keep their original definition.
- `docs/WORKFLOW_SERVER.md:179` says a source mismatch parks the run with `workflowSourceChanged`.
  `docs/WORKFLOW_PRECEDENTS.md:70` records two queued runs that failed this way.
- Options: (a) snapshot the definition when the run is queued; (b) keep parking and reword the two
  rules to say so; (c) snapshot at start, park on a change while queued, and document both.

Answer:

## Which text is the rule

### D5. Which document wins when a skill and a doc disagree?

- `docs/WORKFLOW_OPERATIONS.md:3` says it holds the full rules that the skills summarize.
- The skills carry rules it does not have: one writer per branch (`skills/piw-build/SKILL.md:29`),
  fail closed (`skills/piw-build/SKILL.md:126`), know how to stop a run before starting it
  (`skills/piw-run/SKILL.md:16`).
- Options: (a) code and `docs/WORKFLOWS.md` are the rule, skills only summarize; (b) skills are the
  rule for agent behaviour, docs for engine facts; (c) one accepted-rules file, and every other
  doc is marked as not the rule.

Answer:

### D6. What is the status of the old plans?

- 47 files in `docs/plans/` and 15 dated files at the top of `docs/` sit beside the current docs
  with no marker.
- Example: `docs/archive/2026-08-23-sqlite-state-plan.md:84` has viewers opening the database, and
  `docs/SQLITE_STATE.md:69` says no other process opens it.
- Options: (a) move them all to `docs/archive/` under a "historical" banner; (b) keep only the
  plans not yet implemented; (c) leave them in place, add a banner and an index.

Answer:

### D21. Docs that state the wrong fact

- `docs/DEVELOPMENT.md:30` says the viewer reads SQLite read-only. `docs/WORKFLOW_SERVER.md:221`
  and `docs/TUI_VIEWER.md:82` say no client opens the database.
- `docs/WORKFLOW_COMPOSITION.md:312` says to set `repair: false`. `skills/monitor/SKILL.md:24` says
  `repair` is an invalid input.
- `README.md:137-138` lists six reserved workflow names. `src/workflows/schema.ts:459-469` has nine.
- `docs/WORKFLOWS.md` never mentions `browser-script`, which ships in `src/builtins/catalog.ts:21`.
- Options: (a) authorize one docs-only fix pass; (b) agents report these and leave them; (c) stamp
  each doc with the commit it was last checked against.

Answer:

## Repo policy

### D7. Alpha means no compatibility, yet compatibility is promised

- `AGENTS.md:182-191`: no backward compatibility, remove the superseded implementation.
- `src/builtins/catalog.ts:44` still ships `legacySources`. `docs/WORKFLOW_COMPOSITION.md:332-334`
  promises that existing runs stay readable under a "pre-1.0 policy".
- Options: (a) strict alpha: delete the text and the code; (b) allow named exceptions and list
  them; (c) leave both and update `AGENTS.md`.

Answer:

### D8. The repo's checks against "builds need Sab's approval"

- `AGENTS.md:99-102` makes `npm run check` (tsc, build, vitest) the finish line, marked "USE THIS
  SELECTIVELY". `docs/DEVELOPMENT.md:87` calls it "the single gate".
  `docs/HUMAN_DECISION_PRESENTATIONS.md:291` requires `cargo test`.
- `~/AGENTS.md` forbids starting a compile without asking, and any Rust build on the Air.
- Options: (a) keep the checks, agents ask once per session; (b) approve a named check set on the
  Mini in advance; (c) the repo `AGENTS.md` says "ask before running".

Answer:

### D9. Main only, or branches and pull requests?

- Sab's rule: `main` only, no pull requests.
- Pull-request flow: `README.md:421-422`, `skills/autoimplement/SKILL.md:54,102,143`,
  `AGENTS.md:117` ("PR titles"). `docs/WORKFLOW_ESSENTIALS.md:85` describes a guard that refuses
  `git commit` on `main`.
- Options: (a) `main` only in Sab's checkouts, pull requests only for upstream contributions;
  (b) `main` only everywhere, and rewrite the built-in skills; (c) leave it, the run's authority
  field decides.

Answer:

### D20. Which output limits are allowed?

- `AGENTS.md:126-127`: no limit on user-visible output unless a named external interface needs it.
- Named: the prompt ceiling (`docs/WORKFLOWS.md:1119`) and the compact-run frame
  (`docs/WORKFLOW_SERVER.md:274`).
- Not named: `docs/HUMAN_DECISION_PRESENTATIONS.md:157-161` (64,000 and 16,000 code units, 256
  blocks, 20 parts) and `src/builtins/sanity-check.workflow.ts:369` (`maxChars: 2_000`).
- Options: (a) name the interface behind each of the two, or remove it; (b) remove both;
  (c) allow limits a workflow author sets.

Answer:

## Skills

### D11. Is a scout told where to look?

- `skills/parallel-slices/references/task-slices.md:14`: "Name where to look (file, struct,
  function) when you know it."
- `skills/piw-build/SKILL.md:68` lists "prescribing where to look" as a mistake, and `:67` gives a
  scout reach across the repository.
- Options: (a) `piw-build` wins, update `task-slices.md`; (b) narrow scouts for text-only slices,
  wide scouts for workflows, and both files say so; (c) set it per run.

Answer:

### D16. Must `piw-run` carry a start example and the nested-workflow guard?

- `AGENTS.md:149` ("Built-in workflow skill style") requires both of any skill that starts a
  built-in workflow. `autodoc`, `autoimplement`, `autoplan`, `monitor` and `sanity-check` have them.
- `skills/piw-run/SKILL.md:12-16` tells the model to call `start` and has neither.
- Options: (a) the rule covers every skill that calls `start`, so add both; (b) the rule covers
  only the five workflow skills, and `AGENTS.md` says so; (c) add only the example.

Answer:

### D22. Is `slices.py` the one engine for parallel slices?

- `skills/parallel-slices/SKILL.md:9`: "a working method, not a built-in executable workflow".
  `:56`: "One engine", `scripts/slices.py`.
- `skills/parallel-slices/SKILL.md:116` adds a section that runs Claude slices through a workflow
  over ACPX.
- Options: (a) split it into a method skill and a slice workflow; (b) keep one skill and drop the
  "one engine" claim; (c) make the workflow the engine and retire `slices.py`.

Answer:

### D23. Skills that point at things that are gone

- `skills/parallel-slices/references/acp-neon-runbook.md:67` and `:94` use `pane_zoom`. No
  `tui/src/ui/pane_zoom.rs` exists. Line 7 points at `/Volumes/Mini-SSD/`, which is absent on the
  Air. The Mini was not checked.
- `skills/autodoc/SKILL.md:69-72` requires the `plain-writing` and `simpledoc` skills and
  `~/repos/SimpleDoc`. The skills are not installed on the Air. The Mini was not checked.
- Options: (a) refresh or delete each one; (b) date-stamp them as a record of one run; (c) move
  them to an archive.

Answer:

## Operator surface

### D13. Which copy of the operator map is the real one?

- `AGENTS.md:194` and `project-context.md:2` point at the copy in `grok-build`.
- `workflow-operator-map.md` at this repo's root is a second copy, 49 lines. Its line 13 cites a
  checkout, `~/repos/grok-build-acpx-src`, that the old inventory said no longer exists. Neither
  that path nor the `grok-build` copy was checked for this file.
- `docs/GROK_BUILD.md:193-194` says `/runs` and `/open` do not list pi-workflows runs.
- Options: (a) one copy in `grok-build`, delete the root copy; (b) one copy here, `grok-build`
  links to it; (c) the contract here, checkout notes in `grok-build`.

Answer:

### D14. Which is the primary operator surface?

- `what-we're-building.md:7`: Grok Build is the keyboard-driven surface.
- `README.md:260`: `piw` is "the full interactive terminal UI".
- Options: (a) Grok Build is primary, `piw` is the reference viewer; (b) `piw` is primary, Grok
  Build mirrors it; (c) equal, with the server protocol as the contract.

Answer:

### D15. May a protected gate answer itself on a timeout?

- `README.md:198` and `docs/WORKFLOW_ESSENTIALS.md:56`: the model cannot answer a protected gate.
- `docs/HUMAN_DECISIONS.md:113` lets `onTimeout` supply the answer when no human does. The function
  form of `onTimeout` (`src/workflows/human-decision.ts:47-56`) is not documented there.
- Options: (a) a timeout may pick only a named default, recorded as such; (b) no automatic answer
  on a protected gate; (c) each workflow declares it. Also: is the function form public?

Answer:

## Settled since the inventory

| ID | Question | How it ended |
|---|---|---|
| D2 | Stage fails: cancel first or recover? | Recover first. The "cancel first" wording is gone. |
| D3 | What counts as a change to the plan? | The operator authority rule was removed in `d3e1566`. |
| D4 | Are reviews required or risk-based? | Definition review is required; review stages inside a workflow are risk-based (`docs/WORKFLOW_ESSENTIALS.md:50`, `:77`, `:82`). |
| D10 | Is the builder tool-less? | `skills/piw-build/SKILL.md` has both a tool-less builder and an editor with a scoped shell. |
| D17 | Warnings dropped by the skill split | The recovery warning is back at `skills/piw-build/SKILL.md:139`. |
| D19 | Retry and recovery numbers | Two reminders, two launches, 15 minutes (`src/server/recovery.ts:6-8`). |
