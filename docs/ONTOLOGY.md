# Ontology

> Status: proposal for review.
> Based on pi-workflows commit `37aca7e`. First drafted against `ed6cde6`, then checked
> against `16d3fb8`, which removed the workflow's own commit. If `main` has moved since,
> re-check the sections tagged **[enforced]** before relying on them.
> Scope: the `parallel-slices` loop (`skills/parallel-slices/loop/`). Other workflows
> appear only where the same concept already exists in these docs.

A concept is named here only when the name separates identity, evidence, authority,
lifecycle, or a failure that happened. Status tags:

- **[enforced]**: the code does it.
- **[tested]**: `check-loop.ts` exercises it.
- **[proposed]**: not built.
- **[gap]**: not done, and the invariant needs it.
- **[history]**: built once, since removed. Kept because it explains the current design.

## The spine

    Chat -> Scout -> Slice/Build -> Wire/Integrate -> Test/Verify -> Run (E2E) -> Commit

| Stage          | Concepts                                                                       |
| :------------- | :----------------------------------------------------------------------------- |
| Chat           | Task, Baseline                                                                 |
| Scout          | Plan with Acceptance Points, Facts; plan approval                              |
| Slice/Build    | Slice (assignment), Return (draft), Record                                     |
| Wire/Integrate | Integration, Report                                                            |
| Test/Verify    | Evidence, Judgment, Verdict                                                    |
| Run (E2E)      | `screen` Acceptance Points, decided by the operator at the review gate         |
| Commit         | The operator commits the uncommitted change with git. The workflow never does. |

Two human decisions sit on the spine as notes, not stages: plan approval before scouting,
and review before commit.

## The rule everything else serves

A claim is not evidence, and evidence is not a decision. No edge routes on a claim
**[enforced]**.

| Actor                                        | May produce                                                                       | May not decide                           |
| :------------------------------------------- | :-------------------------------------------------------------------------------- | :--------------------------------------- |
| Operator                                     | the task; plan approval or revision; screen checks; the review answer; the commit |                                          |
| Workflow code                                | Baseline, command Evidence, the git diff, Verdict                                 | whether the work is committed            |
| Agents (planner, scouts, writer, integrator) | a Plan proposal, Facts, slices, a Report                                          | whether the work is done                 |
| Slice workers                                | a Return (text only)                                                              | whether it applies, compiles or is done  |
| Jev                                          | a Judgment on one bounded question                                                | the Verdict; it is one input to the rule |

## Concepts

### Baseline

The loop refuses to start unless the checkout is clean (no staged, unstaged or untracked
changes), then records HEAD. Everything uncommitted at the end is therefore the run's
change. **[enforced, tested]**

### Plan and Fact

- **Plan**: objective, scout questions, Acceptance Points. The operator approves or revises
  it. Its approval makes the Acceptance Points authoritative.
- **Fact**: a claim tied to a path, line and exact text. The workflow checks that the quoted
  line matches the file **[enforced, tested]**. That shows the line exists, not that it
  supports the claim. **[proposed: one Jev question per Fact]**

### Acceptance Point

A condition approved at the plan gate, each saying who may decide it: `command` (an exit
code), `judgment` (Jev, against the diff), `screen` (the operator).

- Verification starts from approved Acceptance Points, not from the integrator's summary.
  **[enforced]**
- `screen` points are never decided by the workflow or Jev; they go to the operator at
  review. **[enforced]**

### Slice, Return, Packet

A **Slice** is one bounded assignment to a text-only worker: a spec plus the exact source
ranges it may see. The worker has no tools, cannot ask questions, and cannot touch the
repository. Its **Return** is text: a new file, an exact old/new edit list, or a Packet.

- Created by: the planner and operator design them. In the loop, a zero-tool writer drafts
  them from checked Facts.
- Authority: a Return is a proposal and a claim, never repository state. It becomes state
  only when the integrator applies it, and it is checked only through the diff captured
  afterwards.
- Invariants:
  - A loop slice has a unique kebab-case id, a spec, and a context range inside a real
    file; a packet holds 1–4 slices. **[enforced]**
  - An edit applies only if its OLD block matches exactly once at that moment; otherwise
    application stops and names the edit. **[enforced, `apply_edits.py`]**
  - Every slice is accounted for as returned or missing; missing slices are handed to the
    integrator by name. **[enforced]**
  - Slices touch disjoint code. **[proposed: stated in the writer prompt only; a collision
    first surfaces as an OLD-match failure at integration]**
  - The worker is toolless. **[stated by the skill and the builder prompt; not verified
    here for the `slices acp` path]**
- Two shapes should keep distinct names: a **file slice** (one new file, one owner per file;
  skill) and an **edit slice** (an edit list against existing ranges; loop).
- **Packet** is used two ways: a bundle of slices (`type Packet = { slices }`) and, in the
  skill and in operator usage, the assignment one builder receives. Pick one.

### Record

The durable account of work done: for every launched Slice, its assignment (spec and
context ranges), its Return exactly as it came back, usage and outcome. The same goes for
the Plan, scout answers and Facts, and the Evidence and Judgments.

- **Requirement: every launched slice is committed and pushed, whatever the outcome**:
  returned, failed, cut off, empty, skipped, run blocked, run stopped. Nothing is discarded
  because it was replaced or did not pass.
- Created by: the workflow writes the files. Committing is the operator's or lead session's
  step, since the workflow never commits.
- Records must stay outside the checkout while the run is in progress. A file written into
  the checkout would be read as part of the run's change and judged.
- Commits: Record commits are separate from the commit of the change itself.
- Identity: append-only. A retry adds a Record and never overwrites one.
- Today **[gap]**: Records are loose files under `~/.pi/agent/loop-runs/<runId>`, outside
  the repo and outside the engine's database, which keeps run steps and accepted outputs
  but not the Return text. The engine deletes terminal runs after 30 days. Files such as
  `evidence.json` are overwritten on retry.

### Evidence, Report, Judgment

- **Evidence**: facts the workflow collected itself: each command check's exit code and
  output tail, and the `git diff` of the run's change against the starting commit.
  **[enforced, tested]**
- **Report**: the integrator's own account. Advisory; shown to the operator labelled "not
  checked". **[enforced]**
- **Judgment**: Jev's answer to one narrow question, with probabilities: one per judgment
  point, one per changed file (`serves`, `out_of_scope`, `weakens_check`, `unsure`). Evidence
  for the rule, never the verdict. **[enforced]**
- A Judgment sees a clipped diff (16,000 characters per file, 48,000 for point
  judgments). **[gap]**
- The diff is read after the command checks, so a check that edits files changes what is
  judged. **[enforced as written; previously this blocked the run]**

### Verdict

The workflow's pure rule, `decide()`: review only if HEAD has not moved, something changed,
every command exits 0, every point is `met`, and every file `serves`. Otherwise blocked,
with every failure listed. **[enforced, tested]** (seven single-failure cases)

### Human Decision

An operator answer bound to one request. The loop has three: plan approval, review
(done, notes back, stop), and blocked-retry.

- The engine records the request digest with the answer (`docs/HUMAN_DECISIONS.md`).
  The review request's subject is the evidence itself: the diffs, judgments and verdict.
  **[enforced by engine]**
- Nothing ties what the operator later commits to the diff they reviewed. **[gap]** This is
  accepted: committing is the operator's job.

## Design history

### Operator Work, Candidate, Landing **[history]**

`ed6cde6` (first built) treated the operator's own uncommitted changes as a concept and
captured the run's change as an immutable, content-addressed **Candidate** (called a
"changeset" in the code): git blobs plus an id over the base commit and each changed path.
Verification, Judgment, approval and the commit all named that id, and **Landing** built the
commit in a temporary index from the base plus exactly those blobs.

It existed to answer three failures found in review: an unrelated staged file could ride
into the commit, an already-dirty file could be verified but not committed, and files could
change after review. `16d3fb8` removed all of it ("Sab's call: no workflow-managed
commits") and closed the same failures differently: a clean-checkout precondition, so there
is no Operator Work to mix in, and no workflow commit, so there is nothing to land.

Candidate stays useful as a proposed concept for any workflow that does commit. The same
name is used for the changed checkout verified against a base revision in autoimplement
(`docs/WORKFLOWS.md`, `docs/archive/2026-09-07-verification-recovery-plan.md`). Its proposed
identity is `(baseCommitOID, treeOID)`.

Worked example of what Candidate guaranteed (design history): the operator has `config.rs`
staged. The run changes `src/lib.rs`. Capture skipped `config.rs` because its blob equalled
the baseline blob, Landing built the commit from HEAD in a temporary index and never read the
operator's index, and the built commit was checked against the exact path set. A staged edit
could not enter it. If the run had touched `config.rs`, the verdict blocked.

## Invariants (current)

| #   | Invariant                                           | Status                                        |
| :-- | :-------------------------------------------------- | :-------------------------------------------- |
| I1  | The run starts from a clean checkout                | enforced, tested                              |
| I2  | No agent claim decides routing                      | enforced                                      |
| I3  | Verification starts from approved Acceptance Points | enforced                                      |
| I4  | Command checks ran against exactly the run's change | enforced (clean start)                        |
| I5  | Judgment saw the whole change                       | **gap**: clipped diffs                        |
| I6  | Every launched slice leaves a committed Record      | **gap**: not built                            |
| I7  | A superseded attempt stays identifiable             | **gap**: `evidence.json` overwritten on retry |
| I8  | The operator's commit equals the reviewed diff      | not enforced, by design                       |

## Open terminology

1. "Candidate" has other meanings: the candidate checkout vs a base revision (autoimplement),
   "human candidate" / "answer candidate" (`docs/HUMAN_DECISIONS.md`, `docs/SQLITE_STATE.md`),
   and "candidates" in autoplan.
2. "Baseline": the loop's Baseline, the "base revision" in autoimplement, and the cost
   baseline in the skill (the comparable earlier run).
3. "decide": the loop's pure `decide()`, the human decision, and autoimplement's `decide`
   controller.
4. Packet: a bundle of slices, or one builder's assignment.
5. The skill says "a working method, not a built-in executable workflow"; `loop.workflow.ts`
   is one executable realisation of it.

## Not in this ontology

Contract and FileScope (scope is judged afterwards by Jev, not enforced), Run, Step, Effect
and Receipt (engine concepts in `docs/WORKFLOWS.md`), Jev (a tool; the concept is Judgment),
Scout (a role; its output is Facts).
