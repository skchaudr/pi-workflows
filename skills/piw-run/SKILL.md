---
name: piw-run
description: Use when starting, monitoring, controlling, recovering or finishing a pi-workflows run, or when a workflow step message arrives and must be completed, updated or submitted. Covers the workflow tool's actions, step contracts, progress updates and terminal recovery.
compatibility: Requires the pi-workflows extension.
---

# Run workflows

The `workflow` tool schema is the authority for call shapes. The current step message is the authority for its request ID, step, attempt and expected output. Never reuse a value from an earlier attempt. Full rules: [Operating workflows](../../docs/WORKFLOW_OPERATIONS.md).

## Launch

- Find a definition with `list` (page with its offset). Read its input contract.
- Load the matching workflow skill if one exists. Build the complete input: scope, authority, constraints, identifiers, finish criteria. No placeholders.
- Call `start` once per requested run. Save the run ID. Then end your turn: the first step arrives as a new turn.
- Before starting, know how to stop it: `/workflow cancel` in Pi, Ctrl+c → Stop in Grok Build, `run.cancel` from a client.

## Monitor and intervene

- `status` reads the active run, or the run named by `runId`.
- When the user says continue or resume, call `resume` at once. Do not call `status` first.
- `pause`, `resume` and `cancel` act on the current active run. One active workflow per Pi session.
- `answer` completes the exact ordinary checkpoint request. It cannot finish an agent step or a protected `humanDecision()` gate; those need the authorized human channel.
- Do not poll a workflow that schedules its own work. Use the `monitor` skill for monitoring requests.
- A definition is fixed when the run starts. Editing the file changes nothing for a running or queued run; cancel and start again.
- If a prerequisite stage failed or produced nothing, cancel first and report second.

## Complete a step

1. Do the requested work with the tools the step allows.
2. Submitted step: produce the exact expected shape and call `submit` with the exact `requestId`. If validation rejects it, fix it and submit to the same request.
3. Assistant-message step: reply normally. Do not call `submit`.
4. After an accepted result, wait for the next contract. Each loop attempt has a new `requestId`.
5. A missing-submission reminder targets the same request. Submit it; never start another workflow to escape it. The server allows two reminders, then fails the step.

## Progress

- `update` with the exact `requestId` publishes a durable note while that request is active. It does not complete the step or change routing.
- For progress, publish `pi-workflows.progress.v1` with stable track keys. Report observed counts and source-provided estimates only. Send a terminal state before a track disappears. Details: [Workflow updates](../../docs/WORKFLOW_UPDATES.md).

## Recover and finish

- A terminal message returns the task to you. Explain the result, inspect failures and fix mistakes within existing permission. Do not repeat accepted work or a summary the user already saw.
- Before any retry, check saved results, command outcomes and unsettled effects. Never blindly repeat a side effect.
- `restart` creates fresh work. Pass the terminal `runId` and the view's `runRevision` as `expectedRevision`. It copies no old steps, settings, approvals or effects.
- At most two automatic starts or restarts per chain, and 15 minutes of active time per terminal turn. A new workflow name does not reset this. Explicit cancellation stops all automatic continuation.
- If recovery is unsafe or exhausted, state what succeeded, what remains and the exact blocker.
