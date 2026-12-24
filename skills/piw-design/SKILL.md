---
name: piw-design
description: Use before building a new pi-workflows workflow or reshaping an existing one - choosing whether a workflow is needed, its stages, agents and models, tool permissions, concurrency, gates and checks. Use piw-stages for what makes each stage effective and piw-author to write the definition.
compatibility: Requires the pi-workflows extension.
---

# Design workflows

Design the smallest graph that does the job. Teach each stage what it needs; do not prescribe the answer it must reach.

## Decide whether it is a workflow

- Keep one-turn work, a lookup or a single judgment outside a workflow. Call a function or one model with a bounded input.
- Use a workflow for durable multi-step work that needs enforced boundaries, retries, human gates or cross-agent handoffs.
- The skill is the invocation: it resolves intent, checks inputs and starts once. The workflow is the execution: sequence, permissions, checks, retry limits, decisions.
- Find the closest proven case in [Workflow precedents](../../docs/WORKFLOW_PRECEDENTS.md) and change only what differs.

## Pick a shape

| Work | Shape |
| --- | --- |
| New modules with clean file boundaries and fast checks | scout → zero-tool build → integrate → verify → review (see `parallel-slices`) |
| Refactors or bug sweeps across existing files | scout → one loose editor → deterministic check → fresh review |
| A choice before an effect | proposal → `humanDecision()` → effect |
| Repairs or resumption | verify → route fix or pass → bounded loop → review |

- Prefer one writer on one branch with a fresh reviewer over parallel writers that merge.
- Do structural splits first, so later stages land once.
- Use models only for judgment. Routing, waits, builds, diffs and arithmetic belong in `compute` or `shell` nodes.

## Agents, models and permissions

- An `agent()` without `agent:` runs in the conversation that started the workflow and shares its context. `agent: "claude"` or `"agy"` starts a separate session through ACPX.
- Put boundaries in the harness, not the prompt: `allowedTools`, scoped commands such as `Bash(cargo check:*)`, `maxToolCalls` for agy.
- Scope commands; do not strip the shell from a coding stage that needs a compile loop.
- Give a finding stage the same reach for submitting as for reading. Narrowing only what it may submit throws away what it found.
- Watch loaded Claude settings: their allow rules can widen a step's list.

## Concurrency

- Graph edges do not fork. Run N-way work inside one `action` (`Promise.all` over child sessions) or as independent child runs.
- Know the server's concurrency limit. Queued runs keep the definition they started with.

## Gates and checks

Propose a mechanism only when the task's real risk calls for it. Explain what triggers it and whether it can pause, redirect or end the run.

- `humanDecision()` before destructive, shared or high-impact effects. Ordinary checkpoints can be answered by the model.
- A fresh read-only review for large or subtle changes.
- **Tests do not block by default.** Only make a test or suite a blocking gate if you can explicitly argue why every test in it must block (a real functional invariant, not implementation details pinned by AI-generated tests). If you cannot make that argument, leave it out of the blocking path or report it non-blocking.
- Keep inner-loop checks fast and scoped to what changed (e.g., debug checks/tests); reserve `--release` builds for final build, live review, and install.
- A diff-scope check or branch guard where stray edits or `main` commits have happened before.
- A protected or deterministic check, never a polite instruction, for anything that must not happen.

## Before you build it

Write the contract per stage: input, tools, output, check and failure branch. Then use `piw-author`. Details: [Workflow essentials](../../docs/WORKFLOW_ESSENTIALS.md), [Human decisions](../../docs/HUMAN_DECISIONS.md), [Composition](../../docs/WORKFLOW_COMPOSITION.md).
