---
name: piw-build
description: Use when designing, reshaping, authoring or fixing a pi-workflows definition (.workflow.ts, .mts, .js, .mjs) - choosing whether a workflow is needed, graph shape, stages and handoffs (scout, builder, integrator, verifier, reviewer), agents, permissions, concurrency, gates, nodes, edges, contracts, validation, retries, timeouts, effects, progress and tests. Use piw-run to launch, monitor, submit steps or recover runs.
compatibility: Requires the pi-workflows extension.
---

# Build workflows

Design the smallest graph that does the job, teach each stage what it needs without prescribing the answer, and enforce contracts in code. A workflow is a `.workflow.ts`, `.workflow.js`, `.workflow.mts` or `.workflow.mjs` module whose default export comes from `defineWorkflow(...)`. Start from [the examples](../../examples/workflows). References: [Workflows](../../docs/WORKFLOWS.md), [Workflow essentials](../../docs/WORKFLOW_ESSENTIALS.md), [Workflow precedents](../../docs/WORKFLOW_PRECEDENTS.md).

## 1. Design the graph

### Decide whether it is a workflow

- Keep one-turn work, a lookup or a single judgment outside a workflow. Call a function or one model with a bounded input.
- Use a workflow for durable multi-step work that needs enforced boundaries, retries, human gates or cross-agent handoffs.
- The skill is the invocation: it resolves intent, checks inputs and starts once. The workflow is the execution: sequence, permissions, checks, retry limits, decisions.
- Find the closest proven case in [Workflow precedents](../../docs/WORKFLOW_PRECEDENTS.md) and change only what differs.

### Pick a shape

| Work | Shape |
| --- | --- |
| New modules with clean file boundaries and fast checks | scout → zero-tool build → integrate → verify → review (see `parallel-slices`) |
| Refactors or bug sweeps across existing files | scout → one loose editor → deterministic check → fresh review |
| A choice before an effect | proposal → `humanDecision()` → effect |
| Repairs or resumption | verify → route fix or pass → bounded loop → review |

- Prefer one writer on one branch with a fresh reviewer over parallel writers that merge.
- Do structural splits first, so later stages land once.
- Use models only for judgment. Routing, waits, builds, diffs and arithmetic belong in `compute` or `shell` nodes.

### Agents, models and permissions

- An `agent()` without `agent:` runs in the conversation that started the workflow and shares its context. `agent: "claude"` or `"agy"` starts a separate session through ACPX.
- Put boundaries in the harness, not the prompt: `allowedTools`, scoped commands such as `Bash(cargo check:*)`, `maxToolCalls` for agy.
- Scope commands; do not strip the shell from a coding stage that needs a compile loop.
- Give a finding stage the same reach for submitting as for reading. Narrowing only what it may submit throws away what it found.
- Watch loaded Claude settings: their allow rules can widen a step's list.
- Never shell out to `claude -p` (or any agent CLI) inside an `action()` node — use native `agent()` steps so ACPX streams full replies and continues past `max_tokens` — never set an explicit output token cap without verifying the model's real default first (setting 64k halves a 128k default), and keep workflow files in a tracked repo folder rather than scratch.

### Concurrency

- Graph edges do not fork. Run N-way work inside one `action` (`Promise.all` over child sessions) or as independent child runs.
- **Parallel Claude slices over ACPX are already proven—do not re-test.** Launch separate concurrent PIW runs of a single-slice workflow (`build-slice`, 10 runs Dec 15; `build-hub-slice`, 9 runs, 4 at a time Dec 22; see [workflow-hub](../../skills/parallel-slices/examples/workflow-hub/README.md) and [precedents](../../docs/WORKFLOW_PRECEDENTS.md#ten-slices-from-scout-to-live-review)), rather than looping serially or shelling out to `claude -p`.
- Know the server's concurrency limit. Queued runs keep the definition they started with.

### Gates and checks

Propose a mechanism only when the task's real risk calls for it. Explain what triggers it and whether it can pause, redirect or end the run.

- `humanDecision()` before destructive, shared or high-impact effects, with typed `onTimeout` only when an automatic answer is acceptable. Ordinary checkpoints can be answered by the model. See [Human decisions](../../docs/HUMAN_DECISIONS.md).
- A fresh read-only review for large or subtle changes.
- **Tests do not block by default.** Only make a test or suite a blocking gate if you can explicitly argue why every test in it must block (a real functional invariant, not implementation details pinned by AI-generated tests). If you cannot make that argument, leave it out of the blocking path or report it non-blocking.
- Keep inner-loop checks fast and scoped to what changed (e.g., debug checks/tests); reserve `--release` builds for final build, live review, and install.
- A diff-scope check or branch guard where stray edits or `main` commits have happened before.
- A protected or deterministic check, never a polite instruction, for anything that must not happen.

## 2. Stages and handoffs

Each stage does one job and hands the next stage only what it needs. Write the contract per stage: input, tools, output, check and failure branch. Evidence for each point: [Workflow precedents](../../docs/WORKFLOW_PRECEDENTS.md).

### Scout

- **Purpose:** find the facts and integration points a later stage needs.
- **Input / Output:** objective, target, starting leads → verbatim excerpts with file and line ranges, a short reason, and a gap note for what it could not find.
- **Tools:** read-only (`Read`, `Grep`, `Glob`, a code graph such as Gortex, scoped lookup commands) with reach across the repository and its dependencies.
- **Mistakes:** letting it read more than it may submit; prescribing where to look; validating picks only in a later node so one typo ends the run; treating every gap as a failure ("this does not exist yet" is a valid finding for a builder).
- **Rules:**
  - Query the live code-graph daemon already indexed under the real `HOME`. A throwaway daemon per query re-indexes each time and drives the scout back to grep loops. No daemon, or an untracked root: fail at once with the command that fixes it.
  - Pre-fetch graph context in an action before the scout (symbol hits with callers, callees and types) and put it in the prompt as leads.
  - When a graph tool exists, drop `Grep` and `Glob` from the scout's tools; keep `Read` for line ranges.
  - Have the scout submit file and line ranges, never text. The packet action reads the excerpt from disk so it is verbatim by construction.
  - Check each range in the scout's own `validate`: root is an alias, path is relative with no hidden or `..` segment and resolves inside the root, range is within the file and not blank. A typo then retries in the scout. Run the same check again in the packet action.
  - Anchor freshness to the scouted lines, not the whole file. A whole-file mtime check aborts the run on an unrelated edit elsewhere in the file. Compare against the scout step's own start, not the run's, and prefer a hash of the picked lines taken at `validate`.
  - A mounted workflow's step ids are prefixed with the mount (`scout/scout`). Match `nodeId === "scout" || nodeId.endsWith("/scout")` and take the latest, or the lookup misses and falls back to run start.
  - Drift and a missing root are environment failures. Raise them from the action, not the scout's `validate`: a model cannot repair them.
  - Widen the packet's source-extension allowlist to the file types the target repository has, or a scout that picks one is rejected.

### Builder

- **Purpose:** produce the requested artifact from the brief and scout excerpts only (not the scout's reasoning, so the builder keeps its own design judgment).
- **Output / Tools:** artifact through the workflow submission tool; no project tools needed when context is focused.
- **Mistakes:** whole files instead of excerpts; an output larger than any return on record without a pilot; thinking that shares the output cap and truncates the file; resending an accepted pilot.

### Integrator

- **Purpose:** connect returned artifacts to the live repository (registration, routing, call sites, shared types) into a working change that builds.
- **Tools:** full editing tools, the build, targeted tests.
- **Mistakes:** assuming artifacts that each pass alone fit together. Wiring bugs live at the seams: check that each path reaches the right runtime.

### Verifier

- **Purpose:** establish correctness with executable checks (pass or fail per check, with command and result).
- **Tools:** shell nodes, not a model, wherever the check is deterministic.
- **Mistakes:** a hand-picked subset reported as "tests pass"; mixing new failures with ones that already fail on the base; checks that pass vacuously when a stage produced nothing.

### Reviewer

- **Purpose:** independently judge whether the intended outcome works (findings with evidence, split into blockers and notes) from the goal and the running result, not the builder's argument.
- **Tools:** read-only, plus the real interface where users meet it.
- **Mistakes:** reviewing only the diff. Green tests do not show what the user sees; use the actual screen or client. Use a fresh reviewer, not the author.

### Handoffs

- Count separately: returned, accepted, integrated, observed working.
- Pass data, not conclusions. Excerpts and contracts travel; opinions stay with their stage.
- Check at the boundary in code. A stage's `validate` should reject what the next stage would reject.
- A stage that reports a gap has done its job. Route the gap: back to the scout, to the integrator, or to a human.

## 3. Author the definition

### Nodes and edges

- Compose existing node and edge primitives before adding a new one.
- Each node has at most one outgoing edge: plain `{ from, to }` or a `switch`.
- Keep `compute` pure. Put external effects in agent, function-action or shell-action nodes.
- Every `action` and `shell` node declares `idempotentEffect(type)` or `manualEffect(type)`.
- Reuse a finite workflow with a typed `includeWorkflow()` mount. Give it named exits, map its input explicitly and keep parent edges out of its internals. Use a controller only for an independent run or indefinite reconciliation. See [Composition](../../docs/WORKFLOW_COMPOSITION.md).
- Use the shared plan-change workflow for plan approval and replanning. Do not copy it.

### Contracts and validation

- Use a structured output when the graph inspects fields or routes on them. Use `expectedOutput: assistantMessage()` when the visible text is the result.
- Put every check the next stage depends on into this stage's `validate`. A rejection returns to the model as a retry in the same step. An error thrown in a later node ends the run.
- Fail closed: reject empty change lists, empty picks and no-op results so later stages cannot pass vacuously.
- Leave out optional keys. Never return `key: undefined`; outputs go through a strict JSON round-trip.
- Inside `action({ run })`, use `process.cwd()`. The context has no `cwd`.

### Retries, loops and time

- Set explicit step, command and loop budgets. The default step timeout is 15 minutes; never blanket a workflow with `timeoutMs: null` (reserve it for a single loose editing stage that cannot be split, or a hung/serial loop can grind for hours unnoticed).
- Bound every loop with `maxSteps` or a `compute` router that counts attempts, and prefer batching or scoped slices over long serial loops.
- Route on verified results. Keep accepted work when a later stage fails.

### Progress and runtime contract

- Publish progress from function and shell actions when the runtime already has exact counts. Do not add an agent step only to format it. See [Workflow updates](../../docs/WORKFLOW_UPDATES.md).
- Preserve the post-workflow recovery turn and missing-submission reminders ([Design philosophy](../../docs/DESIGN_PHILOSOPHY.md#required-recovery-behavior)). A summary node does not replace them. Preserve the single active workflow rule.

### Test before calling it ready

- Load every new or edited definition with the real loader. Type checks miss runtime rules such as `$.field` switch paths.
- Exercise success, failure, routing, retries or loops, checkpoints, timeouts, cancellation and resume, as they apply. Feed each `validate` the mistakes a model is likely to make.
- Run a one-node read-only smoke test for a new harness or model pairing.
- Have a fresh read-only reviewer check tool scope, empty-output guards, retry caps and isolation. Get user approval before the first live run.
- For engine or extension changes, run the repository checks and the real-Pi end-to-end suite, and test discovery through the installed package.
