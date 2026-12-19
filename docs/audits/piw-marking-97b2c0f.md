# Marking sheet: rules from commit 97b2c0f (the skill split, Dec 16)

Status: for owner decision, not policy. Mark each row **keep**, **cut** or **fix** in the last column.
Rule text and IDs come from `piw-rule-audit-2026-12-18.md` (read at HEAD 5dc71aa). Line numbers have drifted since; match by rule text.
Overlap: CONFLICT = cannot both be followed. DUP = same rule elsewhere. TENSION = pulls apart, both followable.

Rows: 146


## piw-run (RUN)

| ID | Rule | Kind | Overlap | Mark |
|---|---|---|---|---|
| RUN-03 | The workflow tool schema is the authority for call shapes. | rule |  |  |
| RUN-04 | The current step message is the authority for request ID, step, attempt and expected output. | rule |  |  |
| RUN-05 | Never reuse a value from an earlier attempt. | rule |  |  |
| RUN-06 | Find a definition with list (page by its offset) and read its input contract. | rule |  |  |
| RUN-07 | Load the matching workflow skill if one exists. | rule |  |  |
| RUN-08 | Build the complete input (scope, authority, constraints, identifiers, finish criteria) with no placeholders. | rule | DUP AGT-47 |  |
| RUN-09 | Call start once per requested run. | rule | DUP AGT-41, AGT-43 |  |
| RUN-10 | Save the run ID. | rule |  |  |
| RUN-11 | After start, end your turn; the first step arrives as a new turn. | rule |  |  |
| RUN-12 | Before starting, know how to stop the run (/workflow cancel, Ctrl+c then Stop, run.cancel). | gate |  |  |
| RUN-15 | status reads the active run, or the run named by runId. | fact |  |  |
| RUN-16 | When the user says continue or resume, call resume at once; do not call status first. | rule |  |  |
| RUN-17 | pause, resume and cancel act on the current active run. | fact |  |  |
| RUN-18 | One active workflow per Pi session. | limit | DUP AUT-33 |  |
| RUN-19 | answer completes only the exact ordinary checkpoint; it cannot finish an agent step or a protected humanDecision() gate. | gate | DUP DES-27, AUT-26 |  |
| RUN-20 | Do not poll a workflow that schedules its own work. | rule |  |  |
| RUN-21 | Use the monitor skill for monitoring requests. | rule |  |  |
| RUN-26 | Do the requested work with the tools the step allows. | rule |  |  |
| RUN-27 | Submitted step: produce the exact expected shape and call submit with the exact requestId. | rule |  |  |
| RUN-28 | If validation rejects the submit, fix it and submit to the same request. | rule |  |  |
| RUN-29 | Assistant-message step: reply normally; do not call submit. | rule |  |  |
| RUN-30 | After an accepted result, wait for the next contract; each loop attempt has a new requestId. | rule |  |  |
| RUN-31 | A missing-submission reminder targets the same request; submit it. | rule | DUP AUT-31, AGT-30 |  |
| RUN-32 | Never start another workflow to escape a reminder. | rule |  |  |
| RUN-33 | The server allows two reminders, then fails the step. | limit | CONFLICT AGT-39 |  |
| RUN-34 | update with the exact requestId publishes a durable note; it does not complete the step or change routing. | fact |  |  |
| RUN-35 | For progress, publish pi-workflows.progress.v1 with stable track keys. | rule |  |  |
| RUN-36 | Report observed counts and source-provided estimates only. | rule | DUP AUT-29 |  |
| RUN-37 | Send a terminal state before a track disappears. | rule |  |  |
| RUN-38 | A terminal message returns the task to you: explain the result, inspect failures, fix mistakes within existing permission. | rule | DUP AUT-31, AGT-27 |  |
| RUN-39 | Do not repeat accepted work or a summary the user already saw. | rule |  |  |
| RUN-40 | Before any retry, check saved results, command outcomes and unsettled effects. | rule |  |  |
| RUN-41 | Never blindly repeat a side effect. | rule | DUP AGT-33 |  |
| RUN-42 | restart creates fresh work; pass the terminal runId and the view's runRevision as expectedRevision. | rule |  |  |
| RUN-43 | restart copies no old steps, settings, approvals or effects. | fact |  |  |
| RUN-48 | If recovery is unsafe or exhausted, state what succeeded, what remains and the exact blocker. | rule | DUP AGT-34 |  |

## piw-design (DES)

| ID | Rule | Kind | Overlap | Mark |
|---|---|---|---|---|
| DES-03 | Design the smallest graph that does the job. | rule |  |  |
| DES-04 | Teach each stage what it needs; do not prescribe the answer it must reach. | rule | DUP STG-10 |  |
| DES-05 | Keep one-turn work, a lookup or a single judgment outside a workflow; call a function or one model with a bounded input. | rule |  |  |
| DES-06 | Use a workflow for durable multi-step work that needs enforced boundaries, retries, human gates or cross-agent handoffs. | rule |  |  |
| DES-07 | The skill is the invocation (resolve intent, check inputs, start once); the workflow is the execution. | fact |  |  |
| DES-08 | Find the closest proven case in Workflow precedents and change only what differs. | rule | DUP PS-07 |  |
| DES-09 | New modules with clean file boundaries and fast checks: scout, zero-tool build, integrate, verify, review. | rule | CONFLICT DES-13; DUP STG-16, PS-03 |  |
| DES-10 | Refactors or bug sweeps across existing files: scout, one loose editor, deterministic check, fresh review. | rule |  |  |
| DES-11 | A choice before an effect: proposal, humanDecision(), effect. | rule |  |  |
| DES-12 | Repairs or resumption: verify, route fix or pass, bounded loop, review. | rule |  |  |
| DES-13 | Prefer one writer on one branch with a fresh reviewer over parallel writers that merge. | rule | CONFLICT DES-09, PS-09 |  |
| DES-14 | Do structural splits first, so later stages land once. | rule |  |  |
| DES-15 | Use models only for judgment; routing, waits, builds, diffs and arithmetic go in compute or shell nodes. | rule | DUP STG-29 |  |
| DES-16 | agent() without agent: runs in the origin Pi conversation; agent: claude or agy starts a separate session through ACPX. | fact |  |  |
| DES-17 | Put boundaries in the harness (allowedTools, scoped commands, maxToolCalls for agy), not in the prompt. | rule | DUP DES-31, TSK-16 |  |
| DES-18 | Scope commands; do not strip the shell from a coding stage that needs a compile loop. | rule |  |  |
| DES-19 | Give a finding stage the same reach for submitting as for reading. | rule | DUP STG-09 |  |
| DES-20 | Watch loaded Claude settings: their allow rules can widen a step's tool list. | rule |  |  |
| DES-21 | Graph edges do not fork. | fact |  |  |
| DES-22 | Run N-way work inside one action (Promise.all over child sessions) or as independent child runs. | rule |  |  |
| DES-23 | Know the server's concurrency limit. | rule |  |  |
| DES-24 | Queued runs keep the definition they started with. | fact |  |  |
| DES-26 | Use humanDecision() before destructive, shared or high-impact effects. | rule | DUP AUT-27 |  |
| DES-27 | Ordinary checkpoints can be answered by the model. | fact | DUP RUN-19, AUT-26 |  |
| DES-28 | Use a fresh read-only review for large or subtle changes. | rule | DUP STG-38, AUT-38 |  |
| DES-29 | Match verification depth to the stage: compile, targeted tests, full suite before landing. | rule |  |  |
| DES-30 | Add a diff-scope check or branch guard where stray edits or main commits have happened before. | rule |  |  |
| DES-31 | Use a protected or deterministic check, never a polite instruction, for anything that must not happen. | rule | DUP DES-17, TSK-16 |  |
| DES-32 | Write the contract per stage: input, tools, output, check and failure branch. | rule |  |  |
| DES-33 | Then use piw-author. | rule |  |  |

## piw-author (AUT)

| ID | Rule | Kind | Overlap | Mark |
|---|---|---|---|---|
| AUT-03 | A workflow is a .workflow.ts/.js/.mts/.mjs module whose default export comes from defineWorkflow(...). | fact |  |  |
| AUT-04 | Start from the examples in examples/workflows. | rule |  |  |
| AUT-05 | Compose existing node and edge primitives before adding a new one. | rule |  |  |
| AUT-06 | Each node has at most one outgoing edge: plain { from, to } or a switch. | limit |  |  |
| AUT-07 | Keep compute pure; put external effects in agent, function-action or shell-action nodes. | rule |  |  |
| AUT-08 | Every action and shell node declares idempotentEffect(type) or manualEffect(type). | gate |  |  |
| AUT-09 | Reuse a finite workflow with a typed includeWorkflow() mount. | rule |  |  |
| AUT-10 | Give the mount named exits, map its input explicitly and keep parent edges out of its internals. | rule |  |  |
| AUT-11 | Use a controller only for an independent run or indefinite reconciliation. | rule |  |  |
| AUT-12 | Use the shared plan-change workflow for plan approval and replanning; do not copy it. | rule |  |  |
| AUT-13 | Use a structured output when the graph inspects fields or routes on them. | rule |  |  |
| AUT-14 | Use expectedOutput: assistantMessage() when the visible text is the result. | rule |  |  |
| AUT-15 | Put every check the next stage depends on into this stage's validate. | rule | DUP STG-11, STG-41 |  |
| AUT-16 | A validate rejection returns to the model as a retry in the same step; an error thrown in a later node ends the run. | fact |  |  |
| AUT-17 | Fail closed: reject empty change lists, empty picks and no-op results so later stages cannot pass vacuously. | rule | DUP STG-32 |  |
| AUT-18 | Leave out optional keys; never return key: undefined (outputs go through a strict JSON round-trip). | rule |  |  |
| AUT-19 | Inside action({ run }) use process.cwd(); the context has no cwd. | rule |  |  |
| AUT-20 | Set explicit step and command timeouts. | rule |  |  |
| AUT-21 | The default timeout is 15 minutes. | limit |  |  |
| AUT-22 | Use timeoutMs: null only on a loose editing stage that must not stop mid-change. | rule |  |  |
| AUT-23 | Bound every loop with maxSteps or a compute router that counts attempts. | rule |  |  |
| AUT-24 | Route on verified results. | rule |  |  |
| AUT-25 | Keep accepted work when a later stage fails. | rule | DUP RUN-24, AGT-32 |  |
| AUT-26 | Use an ordinary checkpoint for continuation data the model may submit. | rule | DUP RUN-19, DES-27 |  |
| AUT-27 | Use humanDecision() for a verified human choice. | rule | DUP DES-26 |  |
| AUT-28 | Add a typed onTimeout only when an automatic answer is acceptable. | rule |  |  |
| AUT-29 | Publish progress from function and shell actions when the runtime already has exact counts. | rule | DUP RUN-36 |  |
| AUT-30 | Do not add an agent step only to format progress. | rule |  |  |
| AUT-31 | Preserve the post-workflow recovery turn and missing-submission reminders. | rule | DUP RUN-38, AGT-27; DUP RUN-31, AGT-30 |  |
| AUT-32 | A summary node does not replace them. | rule | DUP AGT-29 |  |
| AUT-33 | Preserve the single active workflow rule. | rule | DUP RUN-18 |  |
| AUT-34 | Load every new or edited definition with the real loader (type checks miss runtime rules such as $.field switch paths). | rule |  |  |
| AUT-35 | Exercise success, failure, routing, retries or loops, checkpoints, timeouts, cancellation and resume, as they apply. | rule |  |  |
| AUT-36 | Feed each validate the mistakes a model is likely to make. | rule |  |  |
| AUT-37 | Run a one-node read-only smoke test for a new harness or model pairing. | rule |  |  |
| AUT-38 | Have a fresh read-only reviewer check tool scope, empty-output guards, retry caps and isolation. | rule | DUP DES-28, STG-38 |  |
| AUT-39 | Get user approval before the first live run. | gate | TENSION AGT-09 |  |
| AUT-40 | For engine or extension changes, run the repository checks and the real-Pi end-to-end suite. | rule | DUP AGT-03, AGT-04, AGT-06 |  |
| AUT-41 | Test discovery through the installed package. | rule |  |  |

## piw-stages (STG)

| ID | Rule | Kind | Overlap | Mark |
|---|---|---|---|---|
| STG-03 | Each stage does one job and hands the next stage only what it needs. | rule |  |  |
| STG-04 | Give a stage reach and judgment; check its output in code. | rule |  |  |
| STG-05 | Scout purpose: find the facts and integration points a later stage needs. | fact |  |  |
| STG-06 | Scout input: the objective, the target, a few starting leads. | rule |  |  |
| STG-07 | Scout output: verbatim excerpts with file and line ranges, a short reason, and a gap note. | rule | DUP TSK-10 |  |
| STG-08 | Scout tools: read-only (Read, Grep, Glob, code graph, scoped lookup commands) with reach across the whole repository and its dependencies. | rule |  |  |
| STG-09 | Mistake: letting the scout read more than it may submit. | rule | DUP DES-19 |  |
| STG-10 | Mistake: prescribing where the scout should look. | rule | CONFLICT TSK-07; DUP DES-04 |  |
| STG-11 | Mistake: validating picks only in a later node, so one typo ends the run. | rule | DUP AUT-15, STG-41 |  |
| STG-12 | Mistake: treating every gap as a failure; "this does not exist yet" is a correct finding. | rule |  |  |
| STG-13 | Builder purpose: produce the requested artifact. | fact |  |  |
| STG-14 | Builder input: the brief and the scout's excerpts only, not the scout's reasoning. | rule | DUP STG-40 |  |
| STG-15 | Builder output: the artifact, through the workflow submission tool. | rule |  |  |
| STG-16 | Builder tools: none for the project; focused context needs no exploration. | rule | DUP DES-09, PS-03 |  |
| STG-17 | Mistake: giving the builder whole files instead of excerpts. | rule | DUP PS-43 |  |
| STG-18 | Mistake: an output larger than any return on record without a pilot. | rule | DUP PS-26 |  |
| STG-19 | Mistake: thinking that shares the output cap and truncates the file. | rule | DUP PS-47 |  |
| STG-20 | Mistake: resending an accepted pilot. | rule | DUP PS-130, LES-11 |  |
| STG-21 | Integrator purpose: connect the artifacts to the existing system. | fact |  |  |
| STG-22 | Integrator input: the returned artifacts, the live repository, the contracts. | rule |  |  |
| STG-23 | Integrator output: a working change that builds. | rule |  |  |
| STG-24 | Integrator tools: full editing tools, the build, targeted tests. | rule |  |  |
| STG-25 | Mistake: assuming artifacts that pass alone fit together; check that each path reaches the right runtime. | rule |  |  |
| STG-26 | Verifier purpose: establish correctness with executable checks. | fact |  |  |
| STG-27 | Verifier input: the integrated change. | rule |  |  |
| STG-28 | Verifier output: pass or fail per check, with the command and its result. | rule |  |  |
| STG-29 | Verifier tools: shell nodes, not a model, wherever the check is deterministic. | rule | DUP DES-15 |  |
| STG-30 | Mistake: a hand-picked subset reported as "tests pass". | rule |  |  |
| STG-31 | Mistake: mixing new failures with ones that already fail on the base. | rule |  |  |
| STG-32 | Mistake: checks that pass vacuously when a stage produced nothing. | rule | DUP AUT-17 |  |
| STG-33 | Reviewer purpose: independently judge whether the intended outcome works. | fact |  |  |
| STG-34 | Reviewer input: the goal and the running result, not the builder's argument. | rule |  |  |
| STG-35 | Reviewer output: findings with evidence, split into blockers and notes. | rule |  |  |
| STG-36 | Reviewer tools: read-only, plus the real interface where users meet it. | rule |  |  |
| STG-37 | Mistake: reviewing only the diff; use the actual screen or client, since green tests do not show what the user sees. | rule | DUP PS-135 |  |
| STG-38 | Use a fresh reviewer, not the author. | rule | DUP DES-28, AUT-38 |  |
| STG-39 | Count separately: returned, accepted, integrated, observed working. | rule | DUP PS-126, PS-145 |  |
| STG-40 | Pass data, not conclusions; excerpts and contracts travel, opinions stay with their stage. | rule | DUP STG-14 |  |
| STG-41 | Check at the boundary in code; a stage's validate should reject what the next stage would reject. | rule | DUP AUT-15, STG-11 |  |
| STG-42 | A stage that reports a gap has done its job. | rule |  |  |
| STG-43 | Route the gap: back to the scout, to the integrator, or to a human. | rule | DUP RUN-25 |  |
