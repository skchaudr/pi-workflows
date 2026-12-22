---
name: piw-stages
description: Use when designing, prompting or fixing an individual workflow stage - a scout, builder, integrator, verifier or reviewer - or the handoff between two stages. Covers each stage's purpose, inputs, outputs, tools and common mistakes, from recorded runs.
compatibility: Requires the pi-workflows extension.
---

# Design stages and handoffs

Each stage does one job and hands the next stage only what it needs. Give a stage reach and judgment; check its output in code. Evidence for each point: [Workflow precedents](../../docs/WORKFLOW_PRECEDENTS.md).

## Scout

**Purpose:** find the facts and integration points a later stage needs.
**Input:** the objective, the target, a few starting leads.
**Output:** verbatim excerpts with file and line ranges, a short reason, and a gap note for what it could not find.
**Tools:** read-only: Read, Grep, Glob, a code graph such as Gortex, scoped lookup commands. Reach across the whole repository and its dependencies.
**Mistakes:** letting it read more than it may submit, so it finds the right file and cannot hand it over. Prescribing where to look. Validating picks only in a later node, so one typo ends the run. Treating every gap as a failure: "this does not exist yet" is a correct finding for a builder to act on.
**Rules:**
- Query the live code-graph daemon, the one already indexed under the real HOME. A throwaway daemon per query re-indexes the repository each time and drives the scout back to grep loops. No daemon, or a root it does not track: fail at once with the command that fixes it.
- Pre-fetch graph context in an action before the scout: symbol hits with callers, callees and types. Put it in the prompt as leads.
- When a graph tool exists, drop Grep and Glob from the scout's tools. Keep Read for line ranges.
- Have the scout submit file and line ranges, never text. The packet action reads the excerpt from disk, so it is verbatim by construction.
- Check each range in the scout's own `validate`: the root is an alias, the path is relative, has no hidden or `..` segment and resolves inside the root, the range is within the file and not blank. A typo then retries in the scout. Run the same check again in the packet action.
- Anchor freshness to the scouted lines, not the whole file. A whole-file mtime check aborts the run on an unrelated edit elsewhere in the file. Compare against the scout step's own start, not the run's, and prefer a hash of the picked lines taken at `validate`.
- A mounted workflow's step ids are prefixed with the mount (`scout/scout`). Match `nodeId === "scout" || nodeId.endsWith("/scout")` and take the latest, or the lookup misses and falls back to run start.
- Drift and a missing root are environment failures. Raise them from the action, not the scout's `validate`: a model cannot repair them.
- Widen the packet's source-extension allowlist to the file types the target repository has, or a scout that picks one is rejected.

## Builder

**Purpose:** produce the requested artifact.
**Input:** the brief and the scout's excerpts only. Not the scout's reasoning: the builder keeps its own design judgment.
**Output:** the artifact, through the workflow submission tool.
**Tools:** none for the project. A builder with focused context needs no exploration.
**Mistakes:** whole files instead of excerpts. An output larger than any return on record without a pilot. Thinking that shares the output cap and truncates the file. Resending an accepted pilot.

## Integrator

**Purpose:** connect the artifacts to the existing system: registration, routing, call sites, shared types.
**Input:** the returned artifacts, the live repository, the contracts.
**Output:** a working change that builds.
**Tools:** full editing tools, the build, targeted tests.
**Mistakes:** assuming artifacts that each pass alone fit together. Wiring bugs live at the seams: check that each path reaches the right runtime.

## Verifier

**Purpose:** establish correctness with executable checks.
**Input:** the integrated change.
**Output:** pass or fail per check, with the command and its result.
**Tools:** shell nodes, not a model, wherever the check is deterministic.
**Mistakes:** a hand-picked subset reported as "tests pass". Mixing new failures with ones that already fail on the base. Checks that pass vacuously when a stage produced nothing.

## Reviewer

**Purpose:** independently judge whether the intended outcome works.
**Input:** the goal and the running result, not the builder's argument.
**Output:** findings with evidence, split into blockers and notes.
**Tools:** read-only, plus the real interface where users meet it.
**Mistakes:** reviewing only the diff. Green tests do not show what the user sees; use the actual screen or client. A fresh reviewer, not the author.

## Handoffs

- Count separately: returned, accepted, integrated, observed working.
- Pass data, not conclusions. Excerpts and contracts travel; opinions stay with their stage.
- Check at the boundary in code. A stage's `validate` should reject what the next stage would reject.
- A stage that reports a gap has done its job. Route the gap: back to the scout, to the integrator, or to a human.
