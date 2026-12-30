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

- Watch agent commands, results and resource use on the host doing the work. Match restrictions to specific risks.
- Do not let a run grind on for hours. Compare elapsed time and step cadence against the task and earlier attempts; when a step stalls, gets parked (`run.queue_parked`), loops without converging, or stretches far past what the work warrants, inspect why immediately (`status`, step output, host processes) and intervene—unwedge or fix the cause, narrow the remaining scope, or pause/cancel and bring options to the user rather than waiting passively.
- Report high load, memory pressure, heat warnings, a pinned core or a runaway process first. Diagnose it immediately, even if the load drops. [Identify the process and verify the intervention](../../docs/WORKFLOW_OPERATIONS.md#supervise-agents-and-their-processes).
- `status` reads the active run, or the run named by `runId`.
- When the user says continue or resume, call `resume` at once. Do not call `status` first.
- `pause`, `resume` and `cancel` act on the current active run. One active workflow per session.
- `answer` completes the exact ordinary checkpoint request. It cannot finish an agent step or a protected `humanDecision()` gate; those need the authorized human channel.
- Do not poll a workflow that schedules its own work. Use the `monitor` skill for monitoring requests.
- A changed definition file parks a queued or running run as `workflowSourceChanged` until the source is restored and resumed, or the run is cancelled. Explain what a new run would repeat before proposing a restart.
- If a stage fails or produces no required output, preserve accepted work. Route the problem to the stage that owns the fix, retry only the affected work within the agreed limits, verify and continue. See [Recover and finish](#recover-and-finish).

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
- [Terminal recovery](../../docs/WORKFLOW_OPERATIONS.md#recover-a-failed-stage) allows at most two automatic starts or restarts per chain and 15 minutes of active time per terminal turn. Changing the workflow name does not reset the limit. Explicit cancellation stops all automatic continuation.
- If recovery is unsafe or exhausted, state what succeeded, what remains and the exact blocker.
