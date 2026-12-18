---
name: piw-author
description: Use when writing or changing a pi-workflows definition (.workflow.ts, .mts, .js, .mjs) - nodes, edges, contracts, validation, retries, timeouts, effects, progress publishing and tests. Use piw-design first to choose the shape.
compatibility: Requires the pi-workflows extension.
---

# Author workflows

Implement the agreed routes and retries. Get explicit approval before changing execution, including through error handling. See [operator authority](../../docs/WORKFLOW_ESSENTIALS.md#operator-authority).

A workflow is a `.workflow.ts`, `.workflow.js`, `.workflow.mts` or `.workflow.mjs` module whose default export comes from `defineWorkflow(...)`. Start from [the examples](../../examples/workflows). Full reference: [Workflows](../../docs/WORKFLOWS.md).

## Nodes and edges

- Compose existing node and edge primitives before adding a new one.
- Each node has at most one outgoing edge: plain `{ from, to }` or a `switch`.
- Keep `compute` pure. Put external effects in agent, function-action or shell-action nodes.
- Every `action` and `shell` node declares `idempotentEffect(type)` or `manualEffect(type)`.
- Reuse a finite workflow with a typed `includeWorkflow()` mount. Give it named exits, map its input explicitly and keep parent edges out of its internals. Use a controller only for an independent run or indefinite reconciliation. See [Composition](../../docs/WORKFLOW_COMPOSITION.md).
- Use the shared plan-change workflow for plan approval and replanning. Do not copy it.

## Contracts and validation

- Use a structured output when the graph inspects fields or routes on them. Use `expectedOutput: assistantMessage()` when the visible text is the result.
- Put every check the next stage depends on into this stage's `validate`. A rejection returns to the model as a retry in the same step. An error thrown in a later node ends the run.
- Fail closed: reject empty change lists, empty picks and no-op results so later stages cannot pass vacuously.
- Leave out optional keys. Never return `key: undefined`; outputs go through a strict JSON round-trip.
- Inside `action({ run })`, use `process.cwd()`. The context has no `cwd`.

## Retries, loops and time

- Set explicit step and command timeouts. The default is 15 minutes. Use `timeoutMs: null` only on a loose editing stage that must not stop mid-change.
- Bound every loop with `maxSteps` or a `compute` router that counts attempts.
- Route on verified results. Keep accepted work when a later stage fails.

## Human input

- Ordinary checkpoint for continuation data the model may submit. `humanDecision()` for a verified human choice, with typed `onTimeout` only when an automatic answer is acceptable. See [Human decisions](../../docs/HUMAN_DECISIONS.md).

## Progress

Publish progress from function and shell actions when the runtime already has exact counts. Do not add an agent step only to format it. See [Workflow updates](../../docs/WORKFLOW_UPDATES.md).

## Keep the runtime contract

Preserve the post-workflow recovery turn and missing-submission reminders ([Design philosophy](../../docs/DESIGN_PHILOSOPHY.md#required-recovery-behavior)). A summary node does not replace them. Preserve the single active workflow rule.

## Test before calling it ready

- Load every new or edited definition with the real loader. Type checks miss runtime rules such as `$.field` switch paths.
- Exercise success, failure, routing, retries or loops, checkpoints, timeouts, cancellation and resume, as they apply. Feed each `validate` the mistakes a model is likely to make.
- Run a one-node read-only smoke test for a new harness or model pairing.
- Have a fresh read-only reviewer check tool scope, empty-output guards, retry caps and isolation. Get user approval before the first live run.
- For engine or extension changes, run the repository checks and the real-Pi end-to-end suite, and test discovery through the installed package.
