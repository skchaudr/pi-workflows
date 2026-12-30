# pi-workflows rule audit, 2026-12-18

Date: 2026-12-18  
Status: audit for owner decision, not policy

Read from HEAD `5dc71aa` with `git show HEAD:<path>`. Sab decides every row. The `Sab` column is blank on purpose (keep | cut | fix).

Sources:

- `skills/piw-run/SKILL.md`
- `skills/piw-design/SKILL.md`
- `skills/piw-author/SKILL.md`
- `skills/piw-stages/SKILL.md`
- `skills/parallel-slices/SKILL.md`
- `skills/parallel-slices/references/acp-neon-runbook.md`
- `skills/parallel-slices/references/piw-lessons.md`
- `skills/parallel-slices/references/review-brief.md`
- `skills/parallel-slices/references/runs.md`
- `skills/parallel-slices/references/session-findings.md`
- `skills/parallel-slices/references/slice-template.md`
- `skills/parallel-slices/references/task-slices.md`
- `AGENTS.md`

Notes on reading the tables:

- Frontmatter (`name`, `description`, `compatibility`) is not audited. Only the body is.
- Kind: rule = tells an agent to do, avoid or require; limit = a number or cap; gate = a check or approval that must pass; example = sample call or template; fact = plain statement, not a rule.
- Line numbers are HEAD lines. A row that spans a table or a long line uses the first line.
- Origin = first commit that added that exact line text (git log -S, following renames). `*` = the text first appears in another file. `~` = taken from git blame (line too short for -S). Commit subjects are in the legend at the end.
- Overlap: DUP = same rule in another place. CONFLICT = the two cannot both be followed as written. TENSION = they pull apart but can both be followed. Details are in the Overlap summary.
- IDs: RUN, DES, AUT, STG, PS (parallel-slices SKILL.md), then PS references: ACP, LES, REV, RUNS, SES, TPL, TSK. AGT = AGENTS.md.

## RUN: `skills/piw-run/SKILL.md`

48 rows: 43 rules, limits, gates or examples; 5 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| RUN-01 | L9 | Follow approved routes and retries without asking again. | rule | ba47327 2026-12-18 | DUP DES-01, AUT-01, STG-01, PS-01 |  |
| RUN-02 | L9 | Get explicit approval before changing how the run proceeds. | gate | ba47327 2026-12-18 | DUP DES-02, AUT-02, STG-02, PS-02 |  |
| RUN-03 | L11 | The workflow tool schema is the authority for call shapes. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-04 | L11 | The current step message is the authority for request ID, step, attempt and expected output. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-05 | L11 | Never reuse a value from an earlier attempt. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-06 | L15 | Find a definition with list (page by its offset) and read its input contract. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-07 | L16 | Load the matching workflow skill if one exists. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-08 | L16 | Build the complete input (scope, authority, constraints, identifiers, finish criteria) with no placeholders. | rule | 97b2c0f 2026-12-16 | DUP AGT-47 |  |
| RUN-09 | L17 | Call start once per requested run. | rule | 97b2c0f 2026-12-16 | DUP AGT-41, AGT-43 |  |
| RUN-10 | L17 | Save the run ID. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-11 | L17 | After start, end your turn; the first step arrives as a new turn. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-12 | L18 | Before starting, know how to stop the run (/workflow cancel, Ctrl+c then Stop, run.cancel). | gate | 97b2c0f 2026-12-16 |  |  |
| RUN-13 | L22 | Watch agent commands, results and resource use on the host doing the work; match restrictions to specific risks. | rule | ba47327 2026-12-18 |  |  |
| RUN-14 | L23 | Report high load, memory pressure, heat, a pinned core or a runaway process first, and diagnose it at once even if load drops. | rule | ba47327 2026-12-18 |  |  |
| RUN-15 | L24 | status reads the active run, or the run named by runId. | fact | 97b2c0f 2026-12-16 |  |  |
| RUN-16 | L25 | When the user says continue or resume, call resume at once; do not call status first. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-17 | L26 | pause, resume and cancel act on the current active run. | fact | 97b2c0f 2026-12-16 |  |  |
| RUN-18 | L26 | One active workflow per Pi session. | limit | 97b2c0f 2026-12-16 | DUP AUT-33 |  |
| RUN-19 | L27 | answer completes only the exact ordinary checkpoint; it cannot finish an agent step or a protected humanDecision() gate. | gate | 97b2c0f 2026-12-16 | DUP DES-27, AUT-26 |  |
| RUN-20 | L28 | Do not poll a workflow that schedules its own work. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-21 | L28 | Use the monitor skill for monitoring requests. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-22 | L29 | Running and queued runs keep their original definition. | fact | ba47327 2026-12-18 |  |  |
| RUN-23 | L29 | Explain what a new run would repeat before proposing a restart. | rule | ba47327 2026-12-18 |  |  |
| RUN-24 | L30 | If a stage fails or yields no required output, preserve accepted work. | rule | ba47327 2026-12-18 | DUP AUT-25, AGT-32 |  |
| RUN-25 | L30 | Route the problem to the stage that owns the fix, retry only the affected work within agreed limits, verify and continue. | rule | ba47327 2026-12-18 | DUP STG-43 |  |
| RUN-26 | L34 | Do the requested work with the tools the step allows. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-27 | L35 | Submitted step: produce the exact expected shape and call submit with the exact requestId. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-28 | L35 | If validation rejects the submit, fix it and submit to the same request. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-29 | L36 | Assistant-message step: reply normally; do not call submit. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-30 | L37 | After an accepted result, wait for the next contract; each loop attempt has a new requestId. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-31 | L38 | A missing-submission reminder targets the same request; submit it. | rule | 97b2c0f 2026-12-16 | DUP AUT-31, AGT-30 |  |
| RUN-32 | L38 | Never start another workflow to escape a reminder. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-33 | L38 | The server allows two reminders, then fails the step. | limit | 97b2c0f 2026-12-16 | CONFLICT AGT-39 |  |
| RUN-34 | L42 | update with the exact requestId publishes a durable note; it does not complete the step or change routing. | fact | 97b2c0f 2026-12-16 |  |  |
| RUN-35 | L43 | For progress, publish pi-workflows.progress.v1 with stable track keys. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-36 | L43 | Report observed counts and source-provided estimates only. | rule | 97b2c0f 2026-12-16 | DUP AUT-29 |  |
| RUN-37 | L43 | Send a terminal state before a track disappears. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-38 | L47 | A terminal message returns the task to you: explain the result, inspect failures, fix mistakes within existing permission. | rule | 97b2c0f 2026-12-16 | DUP AUT-31, AGT-27 |  |
| RUN-39 | L47 | Do not repeat accepted work or a summary the user already saw. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-40 | L48 | Before any retry, check saved results, command outcomes and unsettled effects. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-41 | L48 | Never blindly repeat a side effect. | rule | 97b2c0f 2026-12-16 | DUP AGT-33 |  |
| RUN-42 | L49 | restart creates fresh work; pass the terminal runId and the view's runRevision as expectedRevision. | rule | 97b2c0f 2026-12-16 |  |  |
| RUN-43 | L49 | restart copies no old steps, settings, approvals or effects. | fact | 97b2c0f 2026-12-16 |  |  |
| RUN-44 | L50 | At most two automatic starts or restarts per chain. | limit | ba47327 2026-12-18 | CONFLICT AGT-39 |  |
| RUN-45 | L50 | At most 15 minutes of active time per terminal turn. | limit | ba47327 2026-12-18 | CONFLICT AGT-39 |  |
| RUN-46 | L50 | Changing the workflow name does not reset the limit. | rule | ba47327 2026-12-18 |  |  |
| RUN-47 | L50 | Explicit cancellation stops all automatic continuation. | rule | ba47327 2026-12-18 | DUP AGT-28 |  |
| RUN-48 | L51 | If recovery is unsafe or exhausted, state what succeeded, what remains and the exact blocker. | rule | 97b2c0f 2026-12-16 | DUP AGT-34 |  |

## DES: `skills/piw-design/SKILL.md`

33 rows: 28 rules, limits, gates or examples; 5 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| DES-01 | L9 | Keep agreed reviews and recovery paths. | rule | ba47327 2026-12-18 | DUP RUN-01, AUT-01, STG-01, PS-01 |  |
| DES-02 | L9 | Get explicit approval before introducing a change to the plan. | gate | ba47327 2026-12-18 | DUP RUN-02, AUT-02, STG-02, PS-02 |  |
| DES-03 | L11 | Design the smallest graph that does the job. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-04 | L11 | Teach each stage what it needs; do not prescribe the answer it must reach. | rule | 97b2c0f 2026-12-16 | DUP STG-10 |  |
| DES-05 | L15 | Keep one-turn work, a lookup or a single judgment outside a workflow; call a function or one model with a bounded input. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-06 | L16 | Use a workflow for durable multi-step work that needs enforced boundaries, retries, human gates or cross-agent handoffs. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-07 | L17 | The skill is the invocation (resolve intent, check inputs, start once); the workflow is the execution. | fact | 97b2c0f 2026-12-16 |  |  |
| DES-08 | L18 | Find the closest proven case in Workflow precedents and change only what differs. | rule | 97b2c0f 2026-12-16 | DUP PS-07 |  |
| DES-09 | L24 | New modules with clean file boundaries and fast checks: scout, zero-tool build, integrate, verify, review. | rule | 97b2c0f 2026-12-16 | CONFLICT DES-13; DUP STG-16, PS-03 |  |
| DES-10 | L25 | Refactors or bug sweeps across existing files: scout, one loose editor, deterministic check, fresh review. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-11 | L26 | A choice before an effect: proposal, humanDecision(), effect. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-12 | L27 | Repairs or resumption: verify, route fix or pass, bounded loop, review. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-13 | L29 | Prefer one writer on one branch with a fresh reviewer over parallel writers that merge. | rule | 97b2c0f 2026-12-16 | CONFLICT DES-09, PS-09 |  |
| DES-14 | L30 | Do structural splits first, so later stages land once. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-15 | L31 | Use models only for judgment; routing, waits, builds, diffs and arithmetic go in compute or shell nodes. | rule | 97b2c0f 2026-12-16 | DUP STG-29 |  |
| DES-16 | L35 | agent() without agent: runs in the origin Pi conversation; agent: claude or agy starts a separate session through ACPX. | fact | 97b2c0f 2026-12-16 |  |  |
| DES-17 | L36 | Put boundaries in the harness (allowedTools, scoped commands, maxToolCalls for agy), not in the prompt. | rule | 97b2c0f 2026-12-16 | DUP DES-31, TSK-16 |  |
| DES-18 | L37 | Scope commands; do not strip the shell from a coding stage that needs a compile loop. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-19 | L38 | Give a finding stage the same reach for submitting as for reading. | rule | 97b2c0f 2026-12-16 | DUP STG-09 |  |
| DES-20 | L39 | Watch loaded Claude settings: their allow rules can widen a step's tool list. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-21 | L43 | Graph edges do not fork. | fact | 97b2c0f 2026-12-16 |  |  |
| DES-22 | L43 | Run N-way work inside one action (Promise.all over child sessions) or as independent child runs. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-23 | L44 | Know the server's concurrency limit. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-24 | L44 | Queued runs keep the definition they started with. | fact | 97b2c0f 2026-12-16 |  |  |
| DES-25 | L48 | Propose a gate or check only when the task's real risk calls for it; explain its trigger and whether it can pause, redirect or end the run. | rule | ba47327 2026-12-18 |  |  |
| DES-26 | L50 | Use humanDecision() before destructive, shared or high-impact effects. | rule | 97b2c0f 2026-12-16 | DUP AUT-27 |  |
| DES-27 | L50 | Ordinary checkpoints can be answered by the model. | fact | 97b2c0f 2026-12-16 | DUP RUN-19, AUT-26 |  |
| DES-28 | L51 | Use a fresh read-only review for large or subtle changes. | rule | 97b2c0f 2026-12-16 | DUP STG-38, AUT-38 |  |
| DES-29 | L52 | Match verification depth to the stage: compile, targeted tests, full suite before landing. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-30 | L53 | Add a diff-scope check or branch guard where stray edits or main commits have happened before. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-31 | L54 | Use a protected or deterministic check, never a polite instruction, for anything that must not happen. | rule | 97b2c0f 2026-12-16 | DUP DES-17, TSK-16 |  |
| DES-32 | L58 | Write the contract per stage: input, tools, output, check and failure branch. | rule | 97b2c0f 2026-12-16 |  |  |
| DES-33 | L58 | Then use piw-author. | rule | 97b2c0f 2026-12-16 |  |  |

## AUT: `skills/piw-author/SKILL.md`

41 rows: 39 rules, limits, gates or examples; 2 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| AUT-01 | L9 | Implement the agreed routes and retries. | rule | ba47327 2026-12-18 | DUP RUN-01, DES-01, STG-01, PS-01 |  |
| AUT-02 | L9 | Get explicit approval before changing execution, including through error handling. | gate | ba47327 2026-12-18 | DUP RUN-02, DES-02, STG-02, PS-02 |  |
| AUT-03 | L11 | A workflow is a .workflow.ts/.js/.mts/.mjs module whose default export comes from defineWorkflow(...). | fact | 97b2c0f 2026-12-16 |  |  |
| AUT-04 | L11 | Start from the examples in examples/workflows. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-05 | L15 | Compose existing node and edge primitives before adding a new one. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-06 | L16 | Each node has at most one outgoing edge: plain { from, to } or a switch. | limit | 97b2c0f 2026-12-16 |  |  |
| AUT-07 | L17 | Keep compute pure; put external effects in agent, function-action or shell-action nodes. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-08 | L18 | Every action and shell node declares idempotentEffect(type) or manualEffect(type). | gate | 97b2c0f 2026-12-16 |  |  |
| AUT-09 | L19 | Reuse a finite workflow with a typed includeWorkflow() mount. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-10 | L19 | Give the mount named exits, map its input explicitly and keep parent edges out of its internals. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-11 | L19 | Use a controller only for an independent run or indefinite reconciliation. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-12 | L20 | Use the shared plan-change workflow for plan approval and replanning; do not copy it. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-13 | L24 | Use a structured output when the graph inspects fields or routes on them. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-14 | L24 | Use expectedOutput: assistantMessage() when the visible text is the result. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-15 | L25 | Put every check the next stage depends on into this stage's validate. | rule | 97b2c0f 2026-12-16 | DUP STG-11, STG-41 |  |
| AUT-16 | L25 | A validate rejection returns to the model as a retry in the same step; an error thrown in a later node ends the run. | fact | 97b2c0f 2026-12-16 |  |  |
| AUT-17 | L26 | Fail closed: reject empty change lists, empty picks and no-op results so later stages cannot pass vacuously. | rule | 97b2c0f 2026-12-16 | DUP STG-32 |  |
| AUT-18 | L27 | Leave out optional keys; never return key: undefined (outputs go through a strict JSON round-trip). | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-19 | L28 | Inside action({ run }) use process.cwd(); the context has no cwd. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-20 | L32 | Set explicit step and command timeouts. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-21 | L32 | The default timeout is 15 minutes. | limit | 97b2c0f 2026-12-16 |  |  |
| AUT-22 | L32 | Use timeoutMs: null only on a loose editing stage that must not stop mid-change. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-23 | L33 | Bound every loop with maxSteps or a compute router that counts attempts. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-24 | L34 | Route on verified results. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-25 | L34 | Keep accepted work when a later stage fails. | rule | 97b2c0f 2026-12-16 | DUP RUN-24, AGT-32 |  |
| AUT-26 | L38 | Use an ordinary checkpoint for continuation data the model may submit. | rule | 97b2c0f 2026-12-16 | DUP RUN-19, DES-27 |  |
| AUT-27 | L38 | Use humanDecision() for a verified human choice. | rule | 97b2c0f 2026-12-16 | DUP DES-26 |  |
| AUT-28 | L38 | Add a typed onTimeout only when an automatic answer is acceptable. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-29 | L42 | Publish progress from function and shell actions when the runtime already has exact counts. | rule | 97b2c0f 2026-12-16 | DUP RUN-36 |  |
| AUT-30 | L42 | Do not add an agent step only to format progress. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-31 | L46 | Preserve the post-workflow recovery turn and missing-submission reminders. | rule | 97b2c0f 2026-12-16 | DUP RUN-38, AGT-27; DUP RUN-31, AGT-30 |  |
| AUT-32 | L46 | A summary node does not replace them. | rule | 97b2c0f 2026-12-16 | DUP AGT-29 |  |
| AUT-33 | L46 | Preserve the single active workflow rule. | rule | 97b2c0f 2026-12-16 | DUP RUN-18 |  |
| AUT-34 | L50 | Load every new or edited definition with the real loader (type checks miss runtime rules such as $.field switch paths). | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-35 | L51 | Exercise success, failure, routing, retries or loops, checkpoints, timeouts, cancellation and resume, as they apply. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-36 | L51 | Feed each validate the mistakes a model is likely to make. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-37 | L52 | Run a one-node read-only smoke test for a new harness or model pairing. | rule | 97b2c0f 2026-12-16 |  |  |
| AUT-38 | L53 | Have a fresh read-only reviewer check tool scope, empty-output guards, retry caps and isolation. | rule | 97b2c0f 2026-12-16 | DUP DES-28, STG-38 |  |
| AUT-39 | L53 | Get user approval before the first live run. | gate | 97b2c0f 2026-12-16 | TENSION AGT-09 |  |
| AUT-40 | L54 | For engine or extension changes, run the repository checks and the real-Pi end-to-end suite. | rule | 97b2c0f 2026-12-16 | DUP AGT-03, AGT-04, AGT-06 |  |
| AUT-41 | L54 | Test discovery through the installed package. | rule | 97b2c0f 2026-12-16 |  |  |

## STG: `skills/piw-stages/SKILL.md`

43 rows: 38 rules, limits, gates or examples; 5 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| STG-01 | L9 | Use the agreed handoffs and retries without asking again. | rule | ba47327 2026-12-18 | DUP RUN-01, DES-01, AUT-01, PS-01 |  |
| STG-02 | L9 | Get explicit approval before changing where a stage sends work or when it stops. | gate | ba47327 2026-12-18 | DUP RUN-02, DES-02, AUT-02, PS-02 |  |
| STG-03 | L11 | Each stage does one job and hands the next stage only what it needs. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-04 | L11 | Give a stage reach and judgment; check its output in code. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-05 | L15 | Scout purpose: find the facts and integration points a later stage needs. | fact | 97b2c0f 2026-12-16 |  |  |
| STG-06 | L16 | Scout input: the objective, the target, a few starting leads. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-07 | L17 | Scout output: verbatim excerpts with file and line ranges, a short reason, and a gap note. | rule | 97b2c0f 2026-12-16 | DUP TSK-10 |  |
| STG-08 | L18 | Scout tools: read-only (Read, Grep, Glob, code graph, scoped lookup commands) with reach across the whole repository and its dependencies. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-09 | L19 | Mistake: letting the scout read more than it may submit. | rule | 97b2c0f 2026-12-16 | DUP DES-19 |  |
| STG-10 | L19 | Mistake: prescribing where the scout should look. | rule | 97b2c0f 2026-12-16 | CONFLICT TSK-07; DUP DES-04 |  |
| STG-11 | L19 | Mistake: validating picks only in a later node, so one typo ends the run. | rule | 97b2c0f 2026-12-16 | DUP AUT-15, STG-41 |  |
| STG-12 | L19 | Mistake: treating every gap as a failure; "this does not exist yet" is a correct finding. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-13 | L23 | Builder purpose: produce the requested artifact. | fact | 97b2c0f 2026-12-16 |  |  |
| STG-14 | L24 | Builder input: the brief and the scout's excerpts only, not the scout's reasoning. | rule | 97b2c0f 2026-12-16 | DUP STG-40 |  |
| STG-15 | L25 | Builder output: the artifact, through the workflow submission tool. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-16 | L26 | Builder tools: none for the project; focused context needs no exploration. | rule | 97b2c0f 2026-12-16 | DUP DES-09, PS-03 |  |
| STG-17 | L27 | Mistake: giving the builder whole files instead of excerpts. | rule | 97b2c0f 2026-12-16 | DUP PS-43 |  |
| STG-18 | L27 | Mistake: an output larger than any return on record without a pilot. | rule | 97b2c0f 2026-12-16 | DUP PS-26 |  |
| STG-19 | L27 | Mistake: thinking that shares the output cap and truncates the file. | rule | 97b2c0f 2026-12-16 | DUP PS-47 |  |
| STG-20 | L27 | Mistake: resending an accepted pilot. | rule | 97b2c0f 2026-12-16 | DUP PS-130, LES-11 |  |
| STG-21 | L31 | Integrator purpose: connect the artifacts to the existing system. | fact | 97b2c0f 2026-12-16 |  |  |
| STG-22 | L32 | Integrator input: the returned artifacts, the live repository, the contracts. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-23 | L33 | Integrator output: a working change that builds. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-24 | L34 | Integrator tools: full editing tools, the build, targeted tests. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-25 | L35 | Mistake: assuming artifacts that pass alone fit together; check that each path reaches the right runtime. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-26 | L39 | Verifier purpose: establish correctness with executable checks. | fact | 97b2c0f 2026-12-16 |  |  |
| STG-27 | L40 | Verifier input: the integrated change. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-28 | L41 | Verifier output: pass or fail per check, with the command and its result. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-29 | L42 | Verifier tools: shell nodes, not a model, wherever the check is deterministic. | rule | 97b2c0f 2026-12-16 | DUP DES-15 |  |
| STG-30 | L43 | Mistake: a hand-picked subset reported as "tests pass". | rule | 97b2c0f 2026-12-16 |  |  |
| STG-31 | L43 | Mistake: mixing new failures with ones that already fail on the base. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-32 | L43 | Mistake: checks that pass vacuously when a stage produced nothing. | rule | 97b2c0f 2026-12-16 | DUP AUT-17 |  |
| STG-33 | L47 | Reviewer purpose: independently judge whether the intended outcome works. | fact | 97b2c0f 2026-12-16 |  |  |
| STG-34 | L48 | Reviewer input: the goal and the running result, not the builder's argument. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-35 | L49 | Reviewer output: findings with evidence, split into blockers and notes. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-36 | L50 | Reviewer tools: read-only, plus the real interface where users meet it. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-37 | L51 | Mistake: reviewing only the diff; use the actual screen or client, since green tests do not show what the user sees. | rule | 97b2c0f 2026-12-16 | DUP PS-135 |  |
| STG-38 | L51 | Use a fresh reviewer, not the author. | rule | 97b2c0f 2026-12-16 | DUP DES-28, AUT-38 |  |
| STG-39 | L55 | Count separately: returned, accepted, integrated, observed working. | rule | 97b2c0f 2026-12-16 | DUP PS-126, PS-145 |  |
| STG-40 | L56 | Pass data, not conclusions; excerpts and contracts travel, opinions stay with their stage. | rule | 97b2c0f 2026-12-16 | DUP STG-14 |  |
| STG-41 | L57 | Check at the boundary in code; a stage's validate should reject what the next stage would reject. | rule | 97b2c0f 2026-12-16 | DUP AUT-15, STG-11 |  |
| STG-42 | L58 | A stage that reports a gap has done its job. | rule | 97b2c0f 2026-12-16 |  |  |
| STG-43 | L58 | Route the gap: back to the scout, to the integrator, or to a human. | rule | 97b2c0f 2026-12-16 | DUP RUN-25 |  |

## PS: `skills/parallel-slices/SKILL.md`

146 rows: 128 rules, limits, gates or examples; 18 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| PS-01 | L9 | Follow the agreed slice plan, including required reviews and retries, without asking again. | rule | ba47327 2026-12-18 | DUP RUN-01, DES-01, AUT-01, STG-01 |  |
| PS-02 | L9 | Get explicit approval before changing the slice plan. | gate | ba47327 2026-12-18 | DUP RUN-02, DES-02, AUT-02, STG-02 |  |
| PS-03 | L11 | You coordinate: prepare contracts, send independent text-only requests, then review and integrate the returned files. | rule | 21f9dd9 2026-11-21 | DUP DES-09, STG-16 |  |
| PS-04 | L11 | The generation model does not browse, run commands or edit the repository. | fact | 21f9dd9 2026-11-21 |  |  |
| PS-05 | L11 | This is a working method, not a built-in workflow; do not invent a workflow start call for it. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-06 | L11 | Loaded inside an active workflow step, complete that step within its contract; do not start a nested workflow or acquire more authority. | rule | 21f9dd9 2026-11-21 | DUP AGT-48 |  |
| PS-07 | L13 | For a new design, compare the viewer, ACPX, GDAD and gated workflow runs before choosing a runner. | rule | 6b15a85 2026-12-13 | DUP DES-08 |  |
| PS-08 | L13 | Use the ledger for sizing. | rule | 6b15a85 2026-12-13 |  |  |
| PS-09 | L17 | Propose slices before you start writing or brief a subagent, when the work is mostly new files whose public names, inputs and outputs you can write down now. | rule | 47c495b 2026-11-28 | CONFLICT DES-13; DUP SES-05 |  |
| PS-10 | L17 | The user should not have to ask for slices. | rule | 47c495b 2026-11-28 |  |  |
| PS-11 | L19 | Cost table: lead edits 162 lines/h at $0.07 a line; tool-using subagents 1,634 lines/h at $0.01; one slice batch about 20,700 lines/h under $0.001 for generation. | fact | 3a68cb4 2026-11-29 |  |  |
| PS-12 | L25 | Figures come from eight long Claude Code sessions and one nine-slice batch; the lead pays for its whole conversation on every call. | fact | 47c495b 2026-11-28 |  |  |
| PS-13 | L27 | Stay with hand edits for wiring, registration, fixes of some tens of lines, and work already nearly done. | rule | 47c495b 2026-11-28 | TENSION PS-84 |  |
| PS-14 | L27 | Say which you chose and why in one line. | rule | 47c495b 2026-11-28 |  |  |
| PS-15 | L31 | Name whether each slice is small (edit list) or large (code generation) when you propose the batch. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-16 | L35 | A small slice returns old/new pairs against existing files, each old block copied verbatim from current source. | rule | 67fd5c2 2026-12-04 | DUP PS-83, TPL-08 |  |
| PS-17 | L35 | A large slice returns one whole new file, usually hundreds of lines. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-18 | L36 | Use a small slice for a change spread over many sites in existing code that one contract can describe. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-19 | L36 | Use a large slice for a new module, component or test file whose public surface you can write down now. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-20 | L37 | Small slice input is large: every region it edits goes in verbatim. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-21 | L37 | Large slice input is small: the interfaces it calls, not the code around them. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-22 | L38 | Ledger rows: 2026-11-27 edit lists matched once with 3 fix rounds; 2026-12-02 GDAD 20 files, 166/166 tests passed. | fact | 67fd5c2 2026-12-04 |  |  |
| PS-23 | L39 | Main risks: a stale or duplicate old block (small); the 64k output cap shared with thinking (large). | fact | 67fd5c2 2026-12-04 |  |  |
| PS-24 | L41 | Cut a small slice's excerpts from the source as it is at send time. | rule | 67fd5c2 2026-12-04 | DUP TPL-10 |  |
| PS-25 | L41 | Send a small slice after any slice whose edits it overlaps has been applied. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-26 | L42 | A large slice longer than 731 lines / 25.3 KB is untested; pilot it or split the file along its own seams. | limit | 67fd5c2 2026-12-04 | DUP STG-18 |  |
| PS-27 | L43 | One batch can mix both: large slices write new files, small slices adapt call sites, the coordinator does the few-line wiring. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-28 | L47 | You and the user design the slices. | rule | 47c495b 2026-11-28 | DUP PS-32, SES-07 |  |
| PS-29 | L47 | Do not hand the design to another agent that has to read the context again. | rule | 47c495b 2026-11-28 |  |  |
| PS-30 | L48 | Review the prompts before dispatch. | rule | ba47327 2026-12-18 | DUP PS-91, SES-06 |  |
| PS-31 | L48 | Re-review only prompts changed beyond wording. | rule | ba47327 2026-12-18 | DUP PS-96 |  |
| PS-32 | L48 | Do not add extra rounds or reviewers without approval. | gate | ba47327 2026-12-18 | DUP PS-28, SES-07 |  |
| PS-33 | L49 | A return is a draft; a defect is integration work or a follow-up slice, not a reason to hold the batch. | rule | 47c495b 2026-11-28 | DUP TPL-21 |  |
| PS-34 | L50 | A prompt carries only what the user's code and setup need; leave out an edge case you know from elsewhere, or ask. | rule | 47c495b 2026-11-28 | DUP SES-08 |  |
| PS-35 | L51 | When the reading is enough to write the contracts, stop reading and write them. | rule | 47c495b 2026-11-28 |  |  |
| PS-36 | L55 | Breaking any cost rule is the user's decision, raised before any send with the cost beside the baseline's. | gate | 21f9dd9 2026-11-21 |  |  |
| PS-37 | L57 | Cost rule 1: Read the run ledger before writing prompts. | rule | 21f9dd9 2026-11-21 | DUP RUNS-01 |  |
| PS-38 | L57 | The most recent successful comparable run is the baseline (runner, input and output per slice, cost). | rule | 21f9dd9 2026-11-21 |  |  |
| PS-39 | L58 | Cost rule 2: Send with scripts/slices.py in this skill (slices acp or slices send). | rule | f6e4a1e 2026-12-01 |  |  |
| PS-40 | L58 | A tasks file holds only REPOS, TASKS and optionally SYSTEM. | rule | f6e4a1e 2026-12-01 | DUP PS-41, REV-10, RUNS-06, TPL-20 |  |
| PS-41 | L58 | Do not copy, patch or replace the engine. | rule | f6e4a1e 2026-12-01 | DUP PS-40, REV-10, RUNS-06, TPL-20 |  |
| PS-42 | L58 | If the engine lacks something, change it in the pi-workflows repository in its own commit and tell the user. | rule | f6e4a1e 2026-12-01 |  |  |
| PS-43 | L59 | Cost rule 3: Send excerpts, not whole files. | rule | 21f9dd9 2026-11-21 | DUP STG-17 |  |
| PS-44 | L59 | The engine refuses any context entry over 32 KB. | limit | 21f9dd9 2026-11-21 |  |  |
| PS-45 | L59 | Cut a large file with path#Lstart-end and summarize the rest in the prompt. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-46 | L59 | Above twice the baseline's largest slice input, get the user's OK. | gate | 21f9dd9 2026-11-21 | DUP TPL-15, REV-13 |  |
| PS-47 | L60 | Cost rule 4: --effort is required. | rule | 21f9dd9 2026-11-21 | DUP STG-19 |  |
| PS-48 | L60 | Use low for a model that bills reasoning as output, unless the user chose otherwise. | rule | 21f9dd9 2026-11-21 | TENSION PS-111 |  |
| PS-49 | L61 | Cost rule 5: --expect-out is the ledger's returned size for comparable slices plus a thinking allowance. | rule | 80ca5de 2026-11-21 |  |  |
| PS-50 | L61 | Rates come live from OpenRouter; pass --rates only to override them or for another endpoint. | rule | 80ca5de 2026-11-21 |  |  |
| PS-51 | L62 | Cost rule 6: --baseline is the ledger's cost per slice. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-52 | L62 | Show the user the dry run's per-slice multiples and batch total. | rule | 21f9dd9 2026-11-21 | CONFLICT PS-116 |  |
| PS-53 | L62 | Name the causes of any multiple above 2x: price, input, thinking, output size. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-54 | L62 | The engine refuses to send above 2x. | limit | 21f9dd9 2026-11-21 | CONFLICT PS-116 |  |
| PS-55 | L62 | Pass --accept-multiple only with the number the user approved. | gate | 21f9dd9 2026-11-21 |  |  |
| PS-56 | L63 | Cost rule 7: If the model, runner, context policy or thinking level differs from the baseline, send one slice first. | rule | 21f9dd9 2026-11-21 | DUP PS-77 |  |
| PS-57 | L63 | Read the pilot's usage (tokens in, out, reasoning, cost, finish reason) before sending the rest. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-58 | L64 | Cost rule 8: Save each return's provider usage as <id>.usage.json. | rule | 47c495b 2026-11-28 |  |  |
| PS-59 | L64 | After review, add the run to the ledger. | rule | 47c495b 2026-11-28 | DUP PS-144, TSK-25 |  |
| PS-60 | L64 | Put three times in the ledger's Outcome cell: minutes preparing, generating and wiring. | rule | 47c495b 2026-11-28 |  |  |
| PS-61 | L64 | Preparation has never been measured. | fact | 47c495b 2026-11-28 |  |  |
| PS-62 | L64 | A subscription run (slices acp via agy) has no dollar bill; its cost is the share of the weekly and five-hour limits. | fact | 47c495b 2026-11-28 |  |  |
| PS-63 | L64 | Put the whole run's share from slices quota --run <output dir> in the ledger's Cost column. | rule | 47c495b 2026-11-28 |  |  |
| PS-64 | L64 | A single slice's quota figure includes its neighbours' use. | fact | 47c495b 2026-11-28 |  |  |
| PS-65 | L64 | For agy work outside the runner, save slices quota --json before it and run slices quota --since <file> after. | rule | 47c495b 2026-11-28 |  |  |
| PS-66 | L66 | A risk you list stays in your recommendation until it is refuted on its own merits. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-67 | L66 | When the user challenges one reason, answer that one; the others stand unless you show they are wrong. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-68 | L70 | Read the goal, repository instructions, existing code, the ledger and the baseline run's returns. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-69 | L70 | When the repository and task are clear, derive a narrow scope; do not ask the user to restate it. | rule | 21f9dd9 2026-11-21 | DUP AGT-54 |  |
| PS-70 | L71 | Establish the absolute repository path, base branch, allowed edits and checks, and any commit, push, pull-request, merge, release or deployment authority. | rule | 21f9dd9 2026-11-21 | DUP AGT-50 |  |
| PS-71 | L71 | Absent authority means no permission. | rule | 21f9dd9 2026-11-21 | DUP AGT-53 |  |
| PS-72 | L71 | A generation request alone does not authorize integration or publication. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-73 | L72 | Keep the user's exact provider, endpoint and model choice. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-74 | L72 | If none is given, prepare the slices and ask once before paid dispatch. | gate | 21f9dd9 2026-11-21 | TENSION PS-108 |  |
| PS-75 | L72 | Do not change the model to save money; show the cost and let the user choose. | rule | 21f9dd9 2026-11-21 | DUP LES-02, SES-09 |  |
| PS-76 | L72 | Reuse authorization already given for the same work; do not ask once per slice. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-77 | L73 | State the sequence: prepare, review, dry run, pilot if the setup changed, dispatch, integrate and validate. | rule | 21f9dd9 2026-11-21 | TENSION SES-10; DUP PS-56 |  |
| PS-78 | L73 | Say which stages the user authorized. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-79 | L73 | Preparing this skill or a plan is not permission to launch a batch. | rule | 21f9dd9 2026-11-21 | DUP TPL-02 |  |
| PS-80 | L77 | Split by ownership boundaries, not a target count. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-81 | L78 | Several slices may edit the same file if their old blocks do not overlap. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-82 | L78 | Two slices that need the same lines become one slice. | rule | 67fd5c2 2026-12-04 |  |  |
| PS-83 | L78 | The coordinator applies every edit list in one pass and checks that each old block matches exactly once before applying. | rule | 67fd5c2 2026-12-04 | DUP PS-16, TPL-08 |  |
| PS-84 | L79 | The coordinator keeps the few-line wiring (registering a module, one action in a list, one call site). | rule | 67fd5c2 2026-12-04 | TENSION PS-13 |  |
| PS-85 | L79 | Do not send a slice for a three-line change; the prompt costs more than the change. | limit | 67fd5c2 2026-12-04 |  |  |
| PS-86 | L80 | Write each assignment with the slice template: exact public names, signatures, imports, shared types, behavior, edge cases, tests, return format. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-87 | L81 | Define each shared interface once and paste the same text into every dependent prompt. | rule | 21f9dd9 2026-11-21 | DUP TPL-03, LES-07 |  |
| PS-88 | L81 | A slice written against an interface not yet built or wired waits until it exists. | rule | 21f9dd9 2026-11-21 | DUP REV-19 |  |
| PS-89 | L82 | Check every excerpt against current source: derives, visibility, module paths, optional fields, packages. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-90 | L83 | Resolve cross-slice changes before sending (for example new keys in both help and the keyboard audit). | rule | 21f9dd9 2026-11-21 | TENSION TPL-22 |  |
| PS-91 | L87 | Before dispatch, have an independent reviewer check the prompts in a tab the user can watch, using the review brief as written. | gate | ba47327 2026-12-18 | TENSION SES-07; DUP PS-30, SES-06 |  |
| PS-92 | L87 | Add facts and paths to the review brief. | rule | ba47327 2026-12-18 | DUP PS-93, REV-01, REV-02, REV-03 |  |
| PS-93 | L87 | Keep every required check in the review brief. | rule | ba47327 2026-12-18 | DUP PS-92, REV-01, REV-02, REV-03 |  |
| PS-94 | L87 | Fix the must-fix findings. | rule | ba47327 2026-12-18 |  |  |
| PS-95 | L87 | When the reviewer recommends dropping, merging or redesigning a slice, bring that to the user. | gate | ba47327 2026-12-18 |  |  |
| PS-96 | L87 | Re-review any prompt you change beyond a wording fix. | rule | ba47327 2026-12-18 | DUP PS-31 |  |
| PS-97 | L92 | slices send TASKS.py --model <id> --effort low --expect-out <tokens> --baseline <usd> --dry-run | example | 22e4a65 2026-11-21 |  |  |
| PS-98 | L95 | Use python3 <skill>/scripts/slices.py on a machine without the slices shim. | rule | d8f020d 2026-11-27 |  |  |
| PS-99 | L95 | show, runs, status, ledger and quota are read-only and never send or write; quota opens agy's usage panel and sends no prompt. | fact | d8f020d 2026-11-27 |  |  |
| PS-100 | L97 | Drop --dry-run to send. | rule | bcf1ec7 2026-11-21 |  |  |
| PS-101 | L97 | The engine counts down 30 s before the first request; read the cost screen and stop with Ctrl-C if the numbers are off. | gate | bcf1ec7 2026-11-21 |  |  |
| PS-102 | L97 | Add --only <ids> for a pilot, retry or follow-up slice. | rule | bcf1ec7 2026-11-21 |  |  |
| PS-103 | L97 | The engine sends each slice as one tool-less completion request, prints the endpoint and model but never the key, retries transient errors a bounded number of times, stages returns in <tasks>_out/, treats empty, cut-off or incomplete returns as failures, exits nonzero if any slice failed, and never executes generated output. | fact | bcf1ec7 2026-11-21 |  |  |
| PS-104 | L97 | Omit tools and tool execution entirely. | rule | bcf1ec7 2026-11-21 | DUP ACP-06 |  |
| PS-105 | L97 | Send only context permitted for that service, and no secrets. | rule | bcf1ec7 2026-11-21 |  |  |
| PS-106 | L97 | Match SYSTEM to the return format. | rule | bcf1ec7 2026-11-21 |  |  |
| PS-107 | L97 | A timed-out request may still be billed. | fact | bcf1ec7 2026-11-21 |  |  |
| PS-108 | L101 | Use slices acp unless the user names another route or the model must be an OpenRouter one. | rule | f6e4a1e 2026-12-01 | TENSION PS-74 |  |
| PS-109 | L101 | The user prefers acpx: it runs on the agy subscription (no per-token bill, no OpenRouter key) and uses the same tasks file. | fact | f6e4a1e 2026-12-01 |  |  |
| PS-110 | L104 | slices acp TASKS.py --dry-run / --only <id> / [--only a,b] [--rex] | example | f6e4a1e 2026-12-01 |  |  |
| PS-111 | L109 | Defaults: --model gemini-4-neon, --thought-level medium, --agent 'agy acp --sandbox', --timeout 360. | fact | f6e4a1e 2026-12-01 | TENSION PS-48 |  |
| PS-112 | L109 | --model and --thought-level are verified against what the agent reports; a mismatch exits 1 instead of running on another model. | gate | f6e4a1e 2026-12-01 | DUP ACP-10 |  |
| PS-113 | L110 | Each slice is one acpx exec from its own empty scratch directory, with one prompt and no retries. | limit | f6e4a1e 2026-12-01 | DUP ACP-11 |  |
| PS-114 | L111 | Any tool call, fs/* or terminal/* event rejects the slice and exits 1; a slice that used a tool is not a return. | gate | f6e4a1e 2026-12-01 | DUP ACP-12 |  |
| PS-115 | L112 | Returns land in <tasks>_out/_returns/ and the parsed files in <tasks>_out/<repo label>/; nothing is written into the repository. | fact | f6e4a1e 2026-12-01 |  |  |
| PS-116 | L113 | slices acp has no cost screen, baseline multiple or countdown; cost is a share of agy's limits, read with slices quota --run; it writes no line to slices runs. | fact | f6e4a1e 2026-12-01 | CONFLICT PS-52, PS-54, PS-143; TENSION REV-11 |  |
| PS-117 | L114 | The ACP runbook shows a full run; its task file and paths are one past run's, not a template. | fact | f6e4a1e 2026-12-01 |  |  |
| PS-118 | L116 | A request for an acpx smoke test means exercising the path: send a few tiny slices that only prove the route works. | rule | f6e4a1e 2026-12-01 |  |  |
| PS-119 | L116 | A smoke run is a pilot and needs the same authorization as any send. | gate | f6e4a1e 2026-12-01 |  |  |
| PS-120 | L116 | Dry-run it, send it, then read each usage.json and confirm the return parsed, model and thought level matched, and no tool call was rejected. | rule | f6e4a1e 2026-12-01 |  |  |
| PS-121 | L116 | Do not integrate a smoke run's files; they are throwaways. | rule | f6e4a1e 2026-12-01 |  |  |
| PS-122 | L116 | Adapt the example's slices to the thing being exercised and keep each to one tiny file. | rule | f6e4a1e 2026-12-01 |  |  |
| PS-123 | L118 | Read every dry-run prompt in <tasks>_out/_prompts/, not just the sizes. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-124 | L118 | Run the engine in a named tab the user can watch (for example a Rex tab), tell them its name, and leave it open. | rule | 21f9dd9 2026-11-21 | DUP PS-125, TSK-17, TSK-18 |  |
| PS-125 | L118 | Do not pipe the engine's output through anything that holds it until exit. | rule | 21f9dd9 2026-11-21 | DUP PS-124, TSK-17, TSK-18 |  |
| PS-126 | L122 | Account for every slice: returned, failed, cut off or skipped; "returned" means text arrived, not that it compiles. | rule | 21f9dd9 2026-11-21 | DUP STG-39, PS-145 |  |
| PS-127 | L123 | Check public interfaces, reuse of existing types, dependency rules and requested tests. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-128 | L123 | Repair small mechanical problems yourself. | rule | 21f9dd9 2026-11-21 | TENSION PS-133 |  |
| PS-129 | L123 | Send a focused correction only when it helps. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-130 | L123 | Do not regenerate accepted files because another slice failed. | rule | 21f9dd9 2026-11-21 | DUP STG-20, LES-11 |  |
| PS-131 | L124 | Integrate through one coordinator: register modules, connect state and events, adapt real call sites. | rule | 47c495b 2026-11-28 |  |  |
| PS-132 | L124 | Integration is where the time goes: 3.7 minutes generating, 24.6 minutes wiring; half of the wiring commits hit a failed check first. | fact | 47c495b 2026-11-28 |  |  |
| PS-133 | L124 | When a hand repair would cost about what a better slice costs, send the better slice. | rule | 47c495b 2026-11-28 | TENSION PS-128 |  |
| PS-134 | L125 | Run the repository's real format, compile, lint and test commands, with the new modules registered so their tests compile. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-135 | L126 | Validate behavior in the running product. | rule | 21f9dd9 2026-11-21 | DUP STG-37 |  |
| PS-136 | L126 | For a keyboard UI check Tab and Shift+Tab, focus-specific keys, both directions, wrap or clamp, empty states, Enter and Esc, modifiers, modal priority and global shortcuts. | rule | 21f9dd9 2026-11-21 | DUP LES-09, LES-10 |  |
| PS-137 | L126 | Report what was not exercised. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-138 | L127 | Turn a real gap into a narrow follow-up slice with updated contracts, and dispatch only that slice within existing authorization. | rule | 21f9dd9 2026-11-21 |  |  |
| PS-139 | L127 | Ask if the follow-up changes model, spending or scope. | gate | 21f9dd9 2026-11-21 |  |  |
| PS-140 | L129 | The piw run lessons show that compile success and interaction success are separate. | fact | 21f9dd9 2026-11-21 |  |  |
| PS-141 | L133 | For task-generating slices, start with a zero-tool writer. | rule | 707d0b8 2026-11-29 | DUP TSK-02 |  |
| PS-142 | L133 | Add tool-using scouts only for facts the packet measurably lacked, as workflow steps with an enforced call limit. | rule | 707d0b8 2026-11-29 | DUP TSK-04 |  |
| PS-143 | L137 | Report what was generated and integrated, checks actually run, blockers, artifact paths, and the actual cost from the usage files with its multiple against the baseline. | rule | 21f9dd9 2026-11-21 | CONFLICT PS-116 |  |
| PS-144 | L137 | Add the run to the ledger. | rule | 21f9dd9 2026-11-21 | DUP PS-59, TSK-25 |  |
| PS-145 | L137 | Do not claim live verification from compilation, or integration from staged files. | rule | 21f9dd9 2026-11-21 | DUP STG-39, PS-126 |  |
| PS-146 | L137 | On cancellation stop further dispatch, keep what was received, and name any requests still in flight. | rule | 21f9dd9 2026-11-21 |  |  |

## ACP: `skills/parallel-slices/references/acp-neon-runbook.md`

19 rows: 14 rules, limits, gates or examples; 5 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| ACP-01 | L5 | Documents the one-shot ACP path (slices acp, agy acp --sandbox, gemini-4-neon at thought_level medium) and the Grok 4.7 integration sequence for the seven acpx-piw-slices. | fact | 78a4ed3 2026-11-25 |  |  |
| ACP-02 | L7 | Task file, runner, packet, return and staged-output paths are absolute paths from one past run on /Volumes/Mini-SSD. | fact | 78a4ed3 2026-11-25 |  |  |
| ACP-03 | L15 | Dry-render all seven packets locally first (zero quota used). | rule | 78a4ed3 2026-11-25 |  |  |
| ACP-04 | L18 | slices acp <tasks.py> --model gemini-4-neon --thought-level medium --dry-run | example | 78a4ed3 2026-11-25 |  |  |
| ACP-05 | L22 | Each packet holds the shared worker SYSTEM text, up to N context excerpts each under 32 KB, and a task spec ending in one fenced rust block. | fact | 78a4ed3 2026-11-25 |  |  |
| ACP-06 | L24 | Worker SYSTEM text: use only this packet; do not use tools, read or write files, or run shell commands. | rule | 78a4ed3 2026-11-25 | DUP PS-104 |  |
| ACP-07 | L28 | Launch the first pilot slice (step_evidence) alone at Neon medium in a named Rex pane. | rule | 78a4ed3 2026-11-25 |  |  |
| ACP-08 | L33 | slices acp <tasks.py> --only step_evidence --model gemini-4-neon --thought-level medium --rex | example | 78a4ed3 2026-11-25 |  |  |
| ACP-09 | L44 | slices acp runs acpx in an empty scratch directory outside the repo with --deny-all --no-fs --no-terminal --prompt-retries 0 --timeout 360. | fact | 78a4ed3 2026-11-25 |  |  |
| ACP-10 | L57 | No silent fallback: effective model and thought level must match the request, or exit 1. | gate | 78a4ed3 2026-11-25 | DUP PS-112 |  |
| ACP-11 | L58 | Omit --only to launch all slices concurrently, or use --only id1,id2; each slice sends exactly one prompt with --prompt-retries 0. | rule | a792390 2026-11-25 | DUP PS-113 |  |
| ACP-12 | L59 | Any tool_call, tool_call_update, fs/* or terminal/* event prints REJECTED, unstages the output file and exits 1. | gate | 78a4ed3 2026-11-25 | DUP PS-114 |  |
| ACP-13 | L60 | Raw events, raw text and the extracted .rs file go to separate files so ANSI codes never reach the .rs file. | fact | 78a4ed3 2026-11-25 |  |  |
| ACP-14 | L62 | After the pilot is reviewed, dispatch the remaining six slices, each into its own named Rex pane. | rule | 78a4ed3 2026-11-25 |  |  |
| ACP-15 | L67 | for id in step_digest ...; do slices acp <tasks.py> --only "$id" --model gemini-4-neon --thought-level medium --rex; done | example | 78a4ed3 2026-11-25 |  |  |
| ACP-16 | L75 | Start integration only once the seven staged Rust files are generated and verified. | rule | 78a4ed3 2026-11-25 |  |  |
| ACP-17 | L77 | Stage 1: Grok 4.7 applies C3 in xai-grok-pager, wires the five pager slices, registers modules and runs cargo test -p xai-grok-pager. | rule | 78a4ed3 2026-11-25 |  |  |
| ACP-18 | L91 | Stage 2 starts only after Stage 1 passes: apply C1 and C2, wire run_path.rs, run cargo test -p xai-grok-pager-bin, verify the four beta8-merge acceptance checks. | rule | 78a4ed3 2026-11-25 |  |  |
| ACP-19 | L94 | Stage 3 (piw TUI) is independent: wire pane_zoom.rs and run cargo test in tui. | rule | 78a4ed3 2026-11-25 |  |  |

## LES: `skills/parallel-slices/references/piw-lessons.md`

15 rows: 8 rules, limits, gates or examples; 7 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| LES-01 | L3 | Describes the Rust piw viewer run: independent requests, focused context, a coordinator that compiled and wired the results; the method does not depend on Claude or one model. | fact | 3e3a37a 2026-11-20 |  |  |
| LES-02 | L5 | The model is the operator's choice; a cost comparison informs it and does not override it. | rule | 21f9dd9 2026-11-21 | DUP PS-75, SES-09 |  |
| LES-03 | L7 | Source-checkout evidence is not a dependency required to install the skill; commits 1b55c91, a67b1ca, d9e1f75 and merge 03e1df8 are cited. | fact | 3e3a37a 2026-11-20 |  |  |
| LES-04 | L10 | Do not hardcode the batch count. | rule | 3e3a37a 2026-11-20 |  |  |
| LES-05 | L17 | Independent file ownership plus explicit interfaces made parallel generation possible without workers touching a shared worktree. | fact | 3e3a37a 2026-11-20 |  |  |
| LES-06 | L18 | The graph navigation slice needed only the real NodeBounds declaration, not the whole viewer. | fact | 3e3a37a 2026-11-20 |  |  |
| LES-07 | L19 | Give slices consistent shared facts (for example the same reserved navigation keys); isolated context is useful only when shared facts agree. | rule | 3e3a37a 2026-11-20 | DUP PS-87, TPL-03 |  |
| LES-08 | L20 | select_graph_node selected a historical step, not a graph node; a helper's name did not establish its semantics. | fact | 3e3a37a 2026-11-20 |  |  |
| LES-09 | L21 | Test Tab and Shift+Tab, not merely the presence of a key handler. | rule | 3e3a37a 2026-11-20 | DUP PS-136, LES-10 |  |
| LES-10 | L22 | Exercise shortcut precedence across focus and modal states, not only isolated module tests. | rule | 3e3a37a 2026-11-20 | DUP PS-136, LES-09 |  |
| LES-11 | L23 | Treat a newly found gap as another focused generation request; preserve accepted modules and revise contract, wiring, docs and regression coverage rather than restarting the batch. | rule | 3e3a37a 2026-11-20 | DUP STG-20, PS-130 |  |
| LES-12 | L25 | Read these as execution lessons, not proof that current behavior is verified or that a cost or code volume will recur. | rule | 3e3a37a 2026-11-20 |  |  |
| LES-13 | L29 | The 2026-11-17 timeline is from commit times only; no interval in it is a wiring time and wiring was not measured. | fact | 4310368 2026-11-29 |  |  |
| LES-14 | L31 | Timeline table of eight commit steps from engine fix (13:04) to shortcut conflicts (20:44-23:38). | fact | 4310368 2026-11-29 |  |  |
| LES-15 | L42 | Slice contracts and the integrator's checklist must state inferred behavior (Shift+Tab, reverse focus, Space/Enter precedence) explicitly. | rule | 4310368 2026-11-29 |  |  |

## REV: `skills/parallel-slices/references/review-brief.md`

23 rows: 22 rules, limits, gates or examples; 1 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| REV-01 | L3 | Give the brief to the reviewer as written. | rule | 21f9dd9 2026-11-21 | DUP PS-92, PS-93, REV-02, REV-03 |  |
| REV-02 | L3 | Add the paths below and any facts the reviewer needs. | rule | 21f9dd9 2026-11-21 | DUP PS-92, PS-93, REV-01, REV-03 |  |
| REV-03 | L3 | Do not remove, narrow or exempt any check. | rule | 21f9dd9 2026-11-21 | DUP PS-92, PS-93, REV-01, REV-02 |  |
| REV-04 | L3 | Do not tell the reviewer to leave context size or cost alone. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-05 | L5 | Fill in the tasks file path, the engine command with all flags, the dry-run output, each repository's absolute path and branch, and the report path. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-06 | L8 | Reviewer is read-only: change no file except your report. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-07 | L8 | Each slice is one tool-less request that sees only its prompt and returns whole files as text. | fact | 21f9dd9 2026-11-21 |  |  |
| REV-08 | L11 | Read first the parallel-slices SKILL.md, slice-template.md and runs.md. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-09 | L13 | Check with file:line evidence. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-10 | L15 | Check 1: confirm the send uses scripts/slices.py unmodified (git diff it) with a data-only tasks file. | rule | 21f9dd9 2026-11-21 | DUP PS-40, PS-41, RUNS-06, TPL-20 |  |
| REV-11 | L15 | Check 1: check each flag (--effort, --max-tokens, --rates, --expect-out, --baseline, --accept-multiple) against the ledger. | rule | 21f9dd9 2026-11-21 | TENSION PS-116 |  |
| REV-12 | L15 | Check 1: give each slice's tokens in and expected tokens out next to the ledger's figures. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-13 | L15 | Check 1: flag any slice above 2x the baseline's largest input and name what to cut. | limit | 21f9dd9 2026-11-21 | DUP PS-46, TPL-15 |  |
| REV-14 | L19 | Check 2: estimate each slice and the batch from the ledger's real output sizes plus thinking, and state the multiple against the baseline. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-15 | L21 | Check 3: compare expected file size plus thinking with max_tokens; name every slice likely to be cut off. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-16 | L22 | Check 4: verify paths, type and field names, functions, imports, packages and crates, layer rules, protocols. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-17 | L23 | Check 5: find contracts that cannot be implemented as written, contradict themselves, or leave a tested case open. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-18 | L24 | Check 6: find shared types, functions and wire shapes that one slice defines and another uses differently. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-19 | L25 | Check 7: find any slice written against an interface not yet built or wired, and say which slice goes first. | rule | 21f9dd9 2026-11-21 | DUP PS-88 |  |
| REV-20 | L26 | Check 8: find files a slice needs but lacks, and attached material it does not need. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-21 | L27 | Check 9: say in one paragraph whether the pieces are independent enough to send together; merge, split or drop any. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-22 | L29 | Report a Cost and baseline table first, then per slice its problems most serious first, each marked "must fix before sending" or "can be repaired at integration", then Between slices, Order and Split. | rule | 21f9dd9 2026-11-21 |  |  |
| REV-23 | L31 | No style review. | rule | 21f9dd9 2026-11-21 |  |  |

## RUNS: `skills/parallel-slices/references/runs.md`

13 rows: 2 rules, limits, gates or examples; 11 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| RUNS-01 | L3 | Read the ledger before writing prompts; append a row after every run. | rule | 21f9dd9 2026-11-21 | DUP PS-37 |  |
| RUNS-02 | L5 | Precedents doc covers the November 25 seven-slice ACPX run, integration commits and later PIW runs. | fact | 6b15a85 2026-12-13 |  |  |
| RUNS-03 | L7 | PIW run packet bytes measure context sent to the builder; returned bytes measure the submitted UTF-8 source. | fact | 08c0c03 2026-12-16 |  |  |
| RUNS-04 | L9 | Sizes are tokens unless marked; before 2026-11-21 costs were dry-run estimates, with a ceiling of $6.95 across about 40 requests (about $0.17 per slice). | fact | 08c0c03 2026-12-16 |  |  |
| RUNS-05 | L13 | Ledger table of ten runs from 2026-11-17 to 2026-12-15 with model, requests, sizes, cost and outcome. | fact | 08c0c03 2026-12-16 |  |  |
| RUNS-06 | L23 | From 2026-11-21 the only engine is scripts/slices.py, and tasks files hold data only. | rule | 21f9dd9 2026-11-21 | DUP PS-40, PS-41, REV-10, TPL-20 |  |
| RUNS-07 | L23 | Earlier runners each carried a copy of one engine with a 32 KB context cap and no thinking setting. | fact | 21f9dd9 2026-11-21 |  |  |
| RUNS-08 | L29 | 2026-11-21 failure: new runner with no context cap sent the 216 KB server.ts into five of six prompts (933k tokens in). | fact | 21f9dd9 2026-11-21 |  |  |
| RUNS-09 | L30 | 2026-11-21 failure: thinking left at default; 24k-46k thinking tokens inside the 64k max_tokens cut off three slices; a resend at low effort cost $1.06. | fact | 21f9dd9 2026-11-21 |  |  |
| RUNS-10 | L31 | 2026-11-21 failure: estimate assumed 20k out per slice with no thinking and was not compared with earlier runs. | fact | 21f9dd9 2026-11-21 |  |  |
| RUNS-11 | L32 | 2026-11-21 failure: the review brief told the reviewer not to suggest trimming context and asked nothing about cost. | fact | 21f9dd9 2026-11-21 |  |  |
| RUNS-12 | L33 | 2026-11-21 failure: a reviewer's recommendation to drop or redesign a slice was applied without a second review. | fact | 21f9dd9 2026-11-21 |  |  |
| RUNS-13 | L34 | 2026-11-21 failure: a recommended pilot was dropped after the user challenged one of three reasons; the two remaining reasons caused the failures. | fact | 21f9dd9 2026-11-21 |  |  |

## SES: `skills/parallel-slices/references/session-findings.md`

10 rows: 6 rules, limits, gates or examples; 4 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| SES-01 | L3 | Measured 2026-11-28 from the user's stored agent sessions. | fact | 47c495b 2026-11-28 |  |  |
| SES-02 | L10 | Table comparing lead edits, tool-using subagents and one slice batch on lines, time, cost, tool calls, context and commit outcomes (API list prices). | fact | 3a68cb4 2026-11-29 |  |  |
| SES-03 | L22 | Of the lead sessions' $460, $357 is cache writes and reads; slices are cheap at the writing and dear at the join (8 tool calls from change to commit versus 1). | fact | 47c495b 2026-11-28 |  |  |
| SES-04 | L30 | Limits: one timed batch and 12 commits; preparation cost not counted; lines are lines added, not lines that survived; checks were run by whoever wired the code. | fact | 47c495b 2026-11-28 |  |  |
| SES-05 | L40 | Propose slices; the user had to point at the option. | rule | 47c495b 2026-11-28 | DUP PS-09 |  |
| SES-06 | L42 | Review before sending. | rule | 47c495b 2026-11-28 | DUP PS-30, PS-91 |  |
| SES-07 | L43 | No extra process: the user and the lead are enough to design and send; once the reading is enough, write. | rule | 47c495b 2026-11-28 | TENSION PS-91; DUP PS-28, PS-32 |  |
| SES-08 | L45 | No guesses in prompts (a prompt handled a terminal multiplexer the user does not run). | rule | 47c495b 2026-11-28 | DUP PS-34 |  |
| SES-09 | L46 | The model is the user's choice; do not swap it or argue it down on price. | rule | 47c495b 2026-11-28 | DUP PS-75, LES-02 |  |
| SES-10 | L47 | The whole sequence: research, review, create slices, provide context, send, land with review and integration tests, test the final outcome. | rule | 47c495b 2026-11-28 | TENSION PS-77 |  |

## TPL: `skills/parallel-slices/references/slice-template.md`

22 rows: 20 rules, limits, gates or examples; 2 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| TPL-01 | L3 | Replace the placeholders with facts from the repository. | rule | 3e3a37a 2026-11-20 |  |  |
| TPL-02 | L3 | The template is a prompt template, not an executable workflow or permission to dispatch. | fact | 3e3a37a 2026-11-20 | DUP PS-79 |  |
| TPL-03 | L3 | Keep shared declarations identical across slices. | rule | 3e3a37a 2026-11-20 | DUP PS-87, LES-07 |  |
| TPL-04 | L5 | Large-slice assignment template: id, target file, goal, ownership, environment, existing interfaces, public surface, behavior, tests, return format. | example | 3e3a37a 2026-11-20~ |  |  |
| TPL-05 | L11 | Template text: return this complete file only; do not modify other files, add dependencies or redefine existing types. | rule | 3e3a37a 2026-11-20 |  |  |
| TPL-06 | L30 | Template text: tests must not need real network calls, user files or an interactive terminal. | rule | 3e3a37a 2026-11-20 |  |  |
| TPL-07 | L34 | Template text: no omitted implementations, pseudocode or extra files. | rule | 3e3a37a 2026-11-20 |  |  |
| TPL-08 | L37 | For a small slice use the edit-list variant: return edits only, each old block copied verbatim and occurring exactly once, no lines touched outside quoted regions, no whole files. | rule | 67fd5c2 2026-12-04 | DUP PS-16, PS-83 |  |
| TPL-09 | L39 | Small-slice variant: Target files, Ownership and Return format blocks. | example | 67fd5c2 2026-12-04~ |  |  |
| TPL-10 | L52 | Quote every region the slice edits in full, cut from the source as it is at send time. | rule | 67fd5c2 2026-12-04 | DUP PS-24 |  |
| TPL-11 | L54 | Attach complete relevant source excerpts with repository-relative paths and label elided bodies explicitly. | rule | 3e3a37a 2026-11-20 |  |  |
| TPL-12 | L54 | The worker sees only the supplied prompt, not the coordinator's tools, conversation, repository or sibling returns. | fact | 3e3a37a 2026-11-20 |  |  |
| TPL-13 | L58 | Preflight: confirm the worker can implement every public function from this information alone. | gate | 3e3a37a 2026-11-20 |  |  |
| TPL-14 | L59 | Preflight: confirm all attached files exist and all required declarations fit in the request. | gate | 3e3a37a 2026-11-20 |  |  |
| TPL-15 | L60 | Preflight: confirm the input is within twice the baseline's largest slice, using excerpts. | gate | 21f9dd9 2026-11-21 | DUP PS-46, REV-13 |  |
| TPL-16 | L61 | Preflight: confirm the target is unique, confined to the intended repository, and staged outside production source. | gate | 3e3a37a 2026-11-20 |  |  |
| TPL-17 | L62 | Preflight: confirm public types are imported, not copied into competing modules. | gate | 3e3a37a 2026-11-20 |  |  |
| TPL-18 | L63 | Preflight: confirm test fixtures are constructible with the provided fields and derives. | gate | 3e3a37a 2026-11-20 |  |  |
| TPL-19 | L64 | Preflight: confirm all consumers received the same shared contract and key or protocol changes. | gate | 3e3a37a 2026-11-20 |  |  |
| TPL-20 | L65 | Preflight: confirm the request uses the chosen provider and model through scripts/slices.py, without tools or autonomous execution. | gate | 21f9dd9 2026-11-21 | DUP PS-40, PS-41, REV-10, RUNS-06 |  |
| TPL-21 | L67 | Do not make low-risk generation wait on hypothetical integration issues. | rule | 3e3a37a 2026-11-20 | DUP PS-33 |  |
| TPL-22 | L67 | Fix demonstrated prompt contradictions before dispatch; handle ordinary adapter code and mechanical repairs during integration. | rule | 3e3a37a 2026-11-20 | TENSION PS-90 |  |

## TSK: `skills/parallel-slices/references/task-slices.md`

25 rows: 23 rules, limits, gates or examples; 2 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| TSK-01 | L3 | A task-generating slice returns a task packet (the prompt for a later code slice); scouts are tool-using agents that answer narrow repository questions. | fact | 707d0b8 2026-11-29 |  |  |
| TSK-02 | L7 | Write the packet first with a zero-tool writer (instructions, examples of good packets, excerpts). | rule | 707d0b8 2026-11-29 | DUP PS-141 |  |
| TSK-03 | L7 | Review that packet and write down each gap as a fact the writer could not see. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-04 | L7 | Those gaps, and nothing else, are the scouts' questions. | rule | 707d0b8 2026-11-29 | DUP PS-142 |  |
| TSK-05 | L9 | On 2026-11-29 four scouts with wide questions and no limit made 313 tool calls. | fact | 707d0b8 2026-11-29 |  |  |
| TSK-06 | L13 | Ask one question per scout, answerable from the repository. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-07 | L14 | Name where to look (file, struct, function) when you know it. | rule | 707d0b8 2026-11-29 | CONFLICT STG-10 |  |
| TSK-08 | L15 | Do not paste the operator's whole request into a scout prompt. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-09 | L16 | Do not tell the scout its citations will be checked or ask it to verify its own work; check citations afterwards with a script. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-10 | L17 | Ask for a fixed answer shape with exact quoted lines and line numbers. | rule | 707d0b8 2026-11-29 | DUP STG-07 |  |
| TSK-11 | L18 | Allow a partial answer: when calls run out the scout submits what it has and lists what is unfinished. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-12 | L19 | Ask for a debrief: each call and why, what it skipped, unasked findings, what to cut next time. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-13 | L23 | Scouts run as pi-workflows agent steps, never from a raw acpx command or shell script. | gate | 707d0b8 2026-11-29 |  |  |
| TSK-14 | L23 | Before launching, check all three conditions; do not launch if one fails. | gate | 707d0b8 2026-11-29 |  |  |
| TSK-15 | L25 | Condition 1: it is a workflow step with allowedTools, timeoutMs and a validated expectedOutput. | gate | 707d0b8 2026-11-29 |  |  |
| TSK-16 | L26 | Condition 2: something enforces a tool-call limit (on agy, the step hook counts calls through maxToolCalls). | gate | 707d0b8 2026-11-29 | DUP DES-17, DES-31 |  |
| TSK-17 | L27 | Condition 3: the run is visible live in a tab the operator can watch, with every allowed and refused call shown. | gate | 707d0b8 2026-11-29 | DUP PS-124, PS-125, TSK-18 |  |
| TSK-18 | L27 | Never redirect agent output to a file or pipe it through tail. | rule | 707d0b8 2026-11-29 | DUP PS-124, PS-125, TSK-17 |  |
| TSK-19 | L29 | Prefer commands to many reads (run_command(rg)). | rule | 707d0b8 2026-11-29 |  |  |
| TSK-20 | L29 | List only read-only commands; a prefix allows any arguments. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-21 | L33 | Check every quoted line against the checkout with a script; drop mismatches. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-22 | L34 | Give the writer its earlier input plus the checked answers. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-23 | L34 | Show the operator the dry-rendered prompt before the send. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-24 | L35 | Compare the new packet with the zero-tool one on the gaps the scouts were for. | rule | 707d0b8 2026-11-29 |  |  |
| TSK-25 | L36 | Record the run in the ledger: calls per scout, time, quota share, and what the debriefs showed. | rule | 707d0b8 2026-11-29 | DUP PS-59, PS-144 |  |

## AGT: `AGENTS.md`

66 rows: 63 rules, limits, gates or examples; 3 facts.

| ID | Loc | Rule | Kind | Origin | Overlap | Sab |
| --- | --- | --- | --- | --- | --- | --- |
| AGT-01 | L3 | Match the check to the files you changed. | rule | b574cbc 2026-12-16 |  |  |
| AGT-02 | L5 | A documentation change is finished when you have read the diff and confirmed its claims, links and formatting. | gate | b574cbc 2026-12-16 |  |  |
| AGT-03 | L8 | A change to code, tests, workflow definitions or runtime behavior is finished when the four commands below pass. | gate | b574cbc 2026-12-16 | DUP AUT-40, AGT-04, AGT-06 |  |
| AGT-04 | L11 | npm run check passes (oxfmt, oxlint, tsc, build, vitest with coverage). | gate | 23eace2 2026-07-19 | DUP AUT-40, AGT-03, AGT-06 |  |
| AGT-05 | L11 | Coverage thresholds are 85%. | limit | 23eace2 2026-07-19 |  |  |
| AGT-06 | L12 | npm run test:e2e passes (non-destructive, real pi runtime). | gate | 23eace2 2026-07-19 | DUP AUT-40, AGT-03, AGT-04 |  |
| AGT-07 | L13 | npx slophammer-ts@latest dry . passes. | gate | 23eace2 2026-07-19 |  |  |
| AGT-08 | L14 | npx slophammer-ts@latest check . --only ts.dependency-boundaries-required passes. | gate | 23eace2 2026-07-19 |  |  |
| AGT-09 | L17 | Run one real-model live E2E when the change alters model handoff, tool use, prompts, provider routing or recovery. | rule | b574cbc 2026-12-16 | TENSION AUT-39 |  |
| AGT-10 | L18 | Use an exact provider and model ID for the live E2E. | rule | b574cbc 2026-12-16 |  |  |
| AGT-11 | L18 | Prefer gpt-5.6-luna via openai or openai-codex, or deepseek/deepseek-v4-flash via openrouter, when available. | rule | b574cbc 2026-12-16 |  |  |
| AGT-12 | L19 | Use a low-cost model when it can verify the same path. | rule | b574cbc 2026-12-16 |  |  |
| AGT-13 | L22 | If a check fails for a reason outside the change, report the failure and the reason, and leave it. | rule | b574cbc 2026-12-16 |  |  |
| AGT-14 | L26 | Use Conventional Commits for commit messages and PR titles. | rule | 23eace2 2026-07-19 |  |  |
| AGT-15 | L27 | src/workflows never imports pi or the other layers. | rule | 23eace2 2026-07-19 |  |  |
| AGT-16 | L27 | src/extension and src/viewer may import src/workflows and never each other. | rule | 23eace2 2026-07-19 |  |  |
| AGT-17 | L30 | Persisted structured values use camelCase fields and versioned schema identifiers. | rule | 04b40f4 2026-08-23 |  |  |
| AGT-18 | L30 | Live durable state follows docs/SQLITE_STATE.md. | rule | 04b40f4 2026-08-23 |  |  |
| AGT-19 | L32 | Automated tests must not write outside temp directories, call real models, or perform destructive actions. | rule | bf0f764 2026-09-04 |  |  |
| AGT-20 | L32 | A real-model live E2E is a separate manual validation run. | fact | bf0f764 2026-09-04 |  |  |
| AGT-21 | L35 | Do not add arbitrary limits to user-visible output. | rule | 5becdd7 2026-08-25 |  |  |
| AGT-22 | L35 | Add a limit only when a named external interface requires it; document the requirement. | rule | 5becdd7 2026-08-25 |  |  |
| AGT-23 | L35 | Keep the complete result available. | rule | 5becdd7 2026-08-25 |  |  |
| AGT-24 | L37 | New engine features need unit tests and a section in docs/WORKFLOWS.md. | rule | 13b4c5a 2026-09-07 |  |  |
| AGT-25 | L41 | Follow Required recovery behavior in docs/DESIGN_PHILOSOPHY.md. | rule | 056a798 2026-09-08 |  |  |
| AGT-26 | L42 | The recovery behaviors are part of the product design, not optional presentation features. | fact | 056a798 2026-09-08 |  |  |
| AGT-27 | L44 | Preserve a post-workflow model turn to explain results, inspect failures, correct mistakes, and automatically continue or restart within existing permission. | rule | 056a798 2026-09-08 | DUP RUN-38, AUT-31 |  |
| AGT-28 | L44 | Explicit user cancellation stops automatic continuation. | rule | 056a798 2026-09-08 | DUP RUN-47 |  |
| AGT-29 | L44 | A workflow-specific summary node is not a replacement. | rule | 056a798 2026-09-08 | DUP AUT-32 |  |
| AGT-30 | L47 | Preserve bounded missing-submission reminders so the model can submit or correct the exact pending result. | rule | 056a798 2026-09-08 | DUP RUN-31, AUT-31 |  |
| AGT-31 | L47 | Respect active turns, pause, cancellation, accepted results and protected human decisions. | rule | 056a798 2026-09-08 |  |  |
| AGT-32 | L50 | Preserve accepted work and existing authority checks. | rule | 056a798 2026-09-08 | DUP RUN-24, AUT-25 |  |
| AGT-33 | L50 | Never blindly repeat uncertain side effects. | rule | 056a798 2026-09-08 | DUP RUN-41 |  |
| AGT-34 | L50 | Stop with a clear blocker when safe recovery or reminder attempts are exhausted. | rule | 056a798 2026-09-08 | DUP RUN-48 |  |
| AGT-35 | L52 | Do not remove, disable or narrow either behavior without explicit user approval for that specific change. | gate | 056a798 2026-09-08 |  |  |
| AGT-36 | L52 | A refactor, alpha hard cut or general architectural principle is not that approval. | rule | 056a798 2026-09-08 |  |  |
| AGT-37 | L54 | Test the actual model handoff, correction, bounded recovery and cancellation behavior. | rule | 056a798 2026-09-08 |  |  |
| AGT-38 | L54 | Restart APIs, or tests that only assert no further turn occurs, are not proof of preservation. | rule | 056a798 2026-09-08 |  |  |
| AGT-39 | L56 | The general post-workflow turn and missing-submission reminders still require runtime restoration. | rule | 056a798 2026-09-08 | CONFLICT RUN-33, RUN-44, RUN-45 |  |
| AGT-40 | L56 | Do not mark that work complete based on documentation changes or narrower repair paths. | rule | 056a798 2026-09-08 |  |  |
| AGT-41 | L61 | Skills that start a built-in workflow must help the model make one complete start call. | rule | 7372884 2026-08-21 | DUP RUN-09, AGT-43 |  |
| AGT-42 | L64 | Put a Start the workflow section near the top of every such SKILL.md. | rule | 7372884 2026-08-21 |  |  |
| AGT-43 | L65 | State when to list workflows and when to make the single start call. | rule | 7372884 2026-08-21 | DUP RUN-09, AGT-41 |  |
| AGT-44 | L66 | List every input field that affects scope, authority, safety, routing or completion, with how to derive it, when to omit it and its safe default. | rule | 7372884 2026-08-21 |  |  |
| AGT-45 | L68 | Include one exact, valid JSON workflow start example with obvious placeholder values, and tell the model to replace them with facts from the conversation. | rule | 7372884 2026-08-21 |  |  |
| AGT-46 | L69 | Do not use comments or ellipses inside the JSON example. | rule | 7372884 2026-08-21 |  |  |
| AGT-47 | L71 | Tell the model to build the complete input before it starts; do not rely on later turns to repair omitted fields. | rule | 7372884 2026-08-21 | DUP RUN-08 |  |
| AGT-48 | L73 | Keep the active-workflow guard: a skill loaded inside a workflow step completes that step and starts no nested workflow. | rule | 7372884 2026-08-21 | DUP PS-06 |  |
| AGT-49 | L78 | For mutating workflows, examples and field rules include an absolute repository path. | rule | 7372884 2026-08-21 |  |  |
| AGT-50 | L79 | Include a concrete scope that names allowed repositories and allowed edit, test, commit, push, pull-request, merge, release and deployment actions. | rule | 7372884 2026-08-21 | DUP PS-70 |  |
| AGT-51 | L81 | Include inherited user and repository constraints. | rule | 7372884 2026-08-21 |  |  |
| AGT-52 | L82 | Include the base branch. | rule | 7372884 2026-08-21 |  |  |
| AGT-53 | L83 | Include explicit merge and release authority, defaulting to false when authority is absent. | rule | 7372884 2026-08-21 | DUP PS-71 |  |
| AGT-54 | L85 | When one repository and task are unambiguous, derive a narrow scope instead of asking the user to restate it. | rule | 7372884 2026-08-21 | DUP PS-69 |  |
| AGT-55 | L86 | A repository path alone is not a scope. | rule | 7372884 2026-08-21 |  |  |
| AGT-56 | L86 | The derived scope must exclude unrelated repositories and consequential actions the user did not authorize. | rule | 7372884 2026-08-21 |  |  |
| AGT-57 | L89 | Keep examples short enough to copy as a unit but complete enough to execute after placeholders are replaced. | rule | 7372884 2026-08-21 |  |  |
| AGT-58 | L90 | Use the same headings and field language across the built-in workflow skills. | rule | 7372884 2026-08-21 |  |  |
| AGT-59 | L94 | pi-workflows is in alpha until the repository explicitly leaves alpha. | fact | 0f7645a 2026-08-21 |  |  |
| AGT-60 | L96 | Do not preserve backward compatibility unless the user explicitly requires it for a task. | rule | f750f10 2026-08-20 |  |  |
| AGT-61 | L97 | Change persisted schemas and public contracts in place; keep their current version identifiers. | rule | f750f10 2026-08-20 |  |  |
| AGT-62 | L98 | Do not add v2 schemas, compatibility readers, migration shims, dual reads or writes, aliases, deprecated paths or feature flags only to support older alpha state. | rule | f750f10 2026-08-20 |  |  |
| AGT-63 | L100 | Remove the superseded implementation in the same change. | rule | f750f10 2026-08-20 |  |  |
| AGT-64 | L101 | If old local state is incompatible, fail with a clear reset instruction. | rule | f750f10 2026-08-20 |  |  |
| AGT-65 | L101 | Do not silently reinterpret or delete incompatible old state. | rule | f750f10 2026-08-20 |  |  |
| AGT-66 | L104 | For changes that affect what operators see or do in Grok Build, read ~/repos/grok-build/docs/workflow-operator-map.md on the Mini. | rule | dba6ee6 2026-12-01 |  |  |

## Overlap summary

Pair count: a DUPLICATE group of n rows counts n-1 pairs. A CONFLICT or TENSION counts one pair per row on each side. Totals: DUPLICATE 99, CONFLICT 9, TENSION 9.

### CONFLICT

| Rows | Why |
| --- | --- |
| TSK-07 vs STG-10 | Task-slices says name where the scout should look. Piw-stages lists prescribing where to look as a scout mistake. Piw-stages L16 also asks for starting leads. |
| RUN-33, RUN-44, RUN-45 vs AGT-39 | Piw-run states the 2-reminder, 2-restart and 15-minute limits as current behavior. AGENTS.md says the post-workflow turn and reminders still need runtime restoration. Owner to say which is true. |
| PS-116 vs PS-52, PS-54, PS-143 | The acp route has no cost screen, baseline multiple or 2x refusal. Cost rule 6 and Finish require the multiple. Both cannot be followed on an acp run. |
| DES-13 vs DES-09, PS-09 | Design prefers one writer and one branch over parallel writers. The same file lists a parallel-slices shape, and parallel-slices says to propose slices unasked. |

### TENSION

| Rows | Why |
| --- | --- |
| PS-48 vs PS-111 | Cost rule 4 says use low effort unless the user chose. The acp default is thought level medium with no user choice. |
| PS-74 vs PS-108 | Ask once before paid dispatch if no model given, versus use slices acp by default because it has no per-token bill. |
| PS-13 vs PS-84 | Hand edits for fixes of some tens of lines, versus coordinator keeps few-line wiring and a three-line change is not worth a slice. The thresholds differ. |
| PS-133 vs PS-128 | Repair small problems yourself, versus send a better slice when a hand repair costs about the same. No size line between them. |
| SES-07 vs PS-91 | No extra process, user and lead are enough, versus a required independent reviewer before every dispatch. |
| SES-10 vs PS-77 | Sessions list review before creating slices. The skill lists prepare, then review. The order differs. |
| AUT-39 vs AGT-09 | Authoring needs user approval before the first live run. AGENTS.md says run a live E2E when the change alters model paths, with no approval step. |
| REV-11 vs PS-116 | The review brief checks baseline, --baseline and 2x multiple. The acp route has none of these. |
| TPL-22 vs PS-90 | Template says fix only demonstrated contradictions before dispatch. Skill says resolve cross-slice changes before sending. |

### DUPLICATE

| Rows | Why |
| --- | --- |
| RUN-01, DES-01, AUT-01, STG-01, PS-01 | Same sentence: follow agreed routes and retries without asking again. |
| RUN-02, DES-02, AUT-02, STG-02, PS-02 | Same gate: explicit approval before changing the plan. |
| RUN-08, AGT-47 | Build the complete input before starting. |
| RUN-09, AGT-41, AGT-43 | Start the workflow with one complete call. |
| RUN-18, AUT-33 | Only one active workflow. |
| PS-06, AGT-48 | A skill loaded in a workflow step starts no nested workflow. |
| RUN-24, AUT-25, AGT-32 | Preserve accepted work when a stage fails. |
| RUN-25, STG-43 | Route a gap or failure to the stage that owns it. |
| RUN-38, AUT-31, AGT-27 | Post-workflow model turn that explains and fixes. |
| RUN-31, AUT-31, AGT-30 | Missing-submission reminders. |
| RUN-47, AGT-28 | Explicit cancellation stops automatic continuation. |
| RUN-41, AGT-33 | Never blindly repeat side effects. |
| RUN-48, AGT-34 | State the clear blocker when recovery is exhausted. |
| AUT-32, AGT-29 | A summary node does not replace the recovery turn. |
| RUN-36, AUT-29 | Publish progress from actions with exact counts. |
| RUN-19, DES-27, AUT-26 | Ordinary checkpoint versus protected human decision. |
| DES-26, AUT-27 | humanDecision() for a verified human choice. |
| DES-28, STG-38, AUT-38 | Use a fresh read-only reviewer. |
| DES-15, STG-29 | Routing, builds and checks belong in code, not a model. |
| DES-17, DES-31, TSK-16 | Enforce limits in the harness or a deterministic check, not by instruction. |
| DES-19, STG-09 | Give a finding stage the same reach for submitting as for reading. |
| AUT-15, STG-11, STG-41 | Validate what the next stage depends on, at the stage boundary. |
| AUT-17, STG-32 | Fail closed; no checks that pass vacuously. |
| DES-04, STG-10 | Do not prescribe the answer or where to look. |
| STG-14, STG-40 | Pass data, not conclusions. |
| DES-09, STG-16, PS-03 | Builder has no project tools; generation is text-only. |
| STG-17, PS-43 | Excerpts, not whole files. |
| STG-18, PS-26 | Do not exceed the longest return on record without a pilot. |
| STG-19, PS-47 | Thinking shares the output cap. |
| STG-20, PS-130, LES-11 | Do not resend or regenerate accepted work. |
| STG-37, PS-135 | Look at the running product, not only the diff or tests. |
| PS-136, LES-09, LES-10 | Test Tab and Shift+Tab and shortcut precedence. |
| STG-39, PS-126, PS-145 | Count returned, accepted and integrated separately. |
| DES-08, PS-07 | Find the closest precedent before choosing a pattern. |
| AUT-40, AGT-03, AGT-04, AGT-06 | Real repository checks and the real-Pi e2e suite. |
| PS-69, AGT-54 | Derive a narrow scope instead of asking the user. |
| PS-70, AGT-50 | List authority for commit, push, PR, merge, release, deploy. |
| PS-71, AGT-53 | No stated authority means no permission (default false). |
| PS-37, RUNS-01 | Read the ledger before prompts; add a row after each run. |
| PS-59, PS-144, TSK-25 | Add the run to the ledger. |
| PS-40, PS-41, REV-10, RUNS-06, TPL-20 | Use scripts/slices.py unmodified with a data-only tasks file. |
| PS-46, TPL-15, REV-13 | Input within twice the baseline's largest slice. |
| PS-56, PS-77 | Send one pilot slice first when the setup changes. |
| PS-75, LES-02, SES-09 | The model is the user's choice. |
| PS-09, SES-05 | Propose slices unasked. |
| PS-30, PS-91, SES-06 | Review prompts before dispatch. |
| PS-31, PS-96 | Re-review only prompts changed beyond wording. |
| PS-92, PS-93, REV-01, REV-02, REV-03 | Give the review brief as written, with no narrowing, and add facts. |
| PS-28, PS-32, SES-07 | Do not add extra process. |
| PS-34, SES-08 | No guesses or unneeded edge cases in prompts. |
| PS-87, TPL-03, LES-07 | Define each shared interface once and keep it identical. |
| PS-88, REV-19 | A slice against an unbuilt interface waits or goes later. |
| PS-16, PS-83, TPL-08 | Small slice old blocks match exactly once. |
| PS-24, TPL-10 | Cut excerpts from the source as at send time. |
| PS-33, TPL-21 | A defect in a return is integration work, not a reason to hold the batch. |
| PS-112, ACP-10 | acp verifies model and thought level; mismatch exits 1. |
| PS-113, ACP-11 | acp sends one prompt with no retries. |
| PS-114, ACP-12 | acp rejects any tool call and exits 1. |
| PS-124, PS-125, TSK-17, TSK-18 | Run the engine in a watchable tab; do not redirect or pipe its output. |
| PS-141, TSK-02 | Zero-tool writer first, scouts only for measured gaps. |
| PS-142, TSK-04 | Scouts only for gaps the packet lacked. |
| STG-07, TSK-10 | Scout answer shape: verbatim lines with line numbers. |
| PS-79, TPL-02 | Slice template says it is not permission to dispatch. |
| PS-104, ACP-06 | Worker SYSTEM text says use no tools; engine sends no tools. |

### Outside the audit sources (noted, not counted)

- Sab's `~/AGENTS.md` says never start a compile or run `cargo build/test/check/clippy` without his approval. PS-ACP rows that run `cargo test` and the AGT / AUT rows that require `npm run check` (which builds) need that approval first. Not in the audit sources, so not counted.
- Sab's `~/CLAUDE.md` says never open a window or app without asking. The PS rows that say to run the engine or reviewer "in a tab the user can watch" (for example a Rex tab) open a pane. Not in the audit sources, so not counted.
- Sab's global git rule says `main` only and no pull requests. AGT Conventional Commits row names PR titles, and DES-diff-scope row mentions a branch guard against `main` commits. Not in the audit sources, so not counted.

## UNCOMMITTED

Count: 0.

`git status --porcelain -uall` at 2026-12-18 shows one entry: untracked `docs/audits/piw-vision-ledger-2026-12-17.md` (not a rule source; replaced on 2026-12-30 by `open-doc-contradictions.md`). `git diff -- skills docs AGENTS.md` and `git diff --cached` are both empty. No working-tree edit to any source file exists.

The 7-file edit named in the brief matches commit `ba47327` (2026-12-18 00:31, "docs: clarify workflow approval, recovery and process supervision"). It changed 7 files: `docs/WORKFLOW_ESSENTIALS.md`, `docs/WORKFLOW_OPERATIONS.md` and the 5 skills below. It is already committed, so HEAD contains it and the tables above include its rules. This is an unverified match by file count and date. The rules it added or reworded are listed next.

Rules whose first line text is in commit `ba47327` (committed, in HEAD, 7 files incl. the 5 skills audited here; unverified whether this is the "unapproved 7-file edit"):

| ID | Loc | Rule |
| --- | --- | --- |
| RUN-01 | piw-run L9 | Follow approved routes and retries without asking again. |
| RUN-02 | piw-run L9 | Get explicit approval before changing how the run proceeds. |
| RUN-13 | piw-run L22 | Watch agent commands, results and resource use on the host doing the work; match restrictions to specific risks. |
| RUN-14 | piw-run L23 | Report high load, memory pressure, heat, a pinned core or a runaway process first, and diagnose it at once even if load drops. |
| RUN-22 | piw-run L29 | Running and queued runs keep their original definition. |
| RUN-23 | piw-run L29 | Explain what a new run would repeat before proposing a restart. |
| RUN-24 | piw-run L30 | If a stage fails or yields no required output, preserve accepted work. |
| RUN-25 | piw-run L30 | Route the problem to the stage that owns the fix, retry only the affected work within agreed limits, verify and continue. |
| RUN-44 | piw-run L50 | At most two automatic starts or restarts per chain. |
| RUN-45 | piw-run L50 | At most 15 minutes of active time per terminal turn. |
| RUN-46 | piw-run L50 | Changing the workflow name does not reset the limit. |
| RUN-47 | piw-run L50 | Explicit cancellation stops all automatic continuation. |
| DES-01 | piw-design L9 | Keep agreed reviews and recovery paths. |
| DES-02 | piw-design L9 | Get explicit approval before introducing a change to the plan. |
| DES-25 | piw-design L48 | Propose a gate or check only when the task's real risk calls for it; explain its trigger and whether it can pause, redirect or end the run. |
| AUT-01 | piw-author L9 | Implement the agreed routes and retries. |
| AUT-02 | piw-author L9 | Get explicit approval before changing execution, including through error handling. |
| STG-01 | piw-stages L9 | Use the agreed handoffs and retries without asking again. |
| STG-02 | piw-stages L9 | Get explicit approval before changing where a stage sends work or when it stops. |
| PS-01 | parallel-slices L9 | Follow the agreed slice plan, including required reviews and retries, without asking again. |
| PS-02 | parallel-slices L9 | Get explicit approval before changing the slice plan. |
| PS-30 | parallel-slices L48 | Review the prompts before dispatch. |
| PS-31 | parallel-slices L48 | Re-review only prompts changed beyond wording. |
| PS-32 | parallel-slices L48 | Do not add extra rounds or reviewers without approval. |
| PS-91 | parallel-slices L87 | Before dispatch, have an independent reviewer check the prompts in a tab the user can watch, using the review brief as written. |
| PS-92 | parallel-slices L87 | Add facts and paths to the review brief. |
| PS-93 | parallel-slices L87 | Keep every required check in the review brief. |
| PS-94 | parallel-slices L87 | Fix the must-fix findings. |
| PS-95 | parallel-slices L87 | When the reviewer recommends dropping, merging or redesigning a slice, bring that to the user. |
| PS-96 | parallel-slices L87 | Re-review any prompt you change beyond a wording fix. |

## Counts

| Prefix | File | Rows | Rules, limits, gates, examples | Facts |
| --- | --- | --- | --- | --- |
| RUN | piw-run | 48 | 43 | 5 |
| DES | piw-design | 33 | 28 | 5 |
| AUT | piw-author | 41 | 39 | 2 |
| STG | piw-stages | 43 | 38 | 5 |
| PS | parallel-slices/SKILL.md | 146 | 128 | 18 |
| ACP | references/acp-neon-runbook.md | 19 | 14 | 5 |
| LES | references/piw-lessons.md | 15 | 8 | 7 |
| REV | references/review-brief.md | 23 | 22 | 1 |
| RUNS | references/runs.md | 13 | 2 | 11 |
| SES | references/session-findings.md | 10 | 6 | 4 |
| TPL | references/slice-template.md | 22 | 20 | 2 |
| TSK | references/task-slices.md | 25 | 23 | 2 |
| AGT | AGENTS.md | 66 | 63 | 3 |
| | Total | 504 | 434 | 70 |

## Commit legend

| Commit | Date | Subject |
| --- | --- | --- |
| 23eace2 | 2026-07-19 | feat: workflow engine, pi extension, and live terminal viewer (#1) |
| f750f10 | 2026-08-20 | docs: define durable workflow launch plan [skip ci] |
| 7372884 | 2026-08-21 | feat(skills): add one-shot workflow start contracts |
| 0f7645a | 2026-08-21 | refactor: use pi-workflows in cosmetic names |
| 04b40f4 | 2026-08-23 | docs: refresh workflow completion guidance [skip ci] |
| 5becdd7 | 2026-08-25 | fix(sanity-check): preserve complete reports |
| bf0f764 | 2026-09-04 | docs: require low-cost real-model e2e [skip ci] |
| 13b4c5a | 2026-09-07 | docs: document recovery and apply SimpleDoc names [skip ci] |
| 056a798 | 2026-09-08 | docs: require workflow recovery turns and reminders [skip ci] |
| 3e3a37a | 2026-11-20 | skills: bundle parallel-slices (README and tests already listed it) |
| 21f9dd9 | 2026-11-21 | fix(skills): one capped slice engine, a run ledger, and a baseline-aware review |
| 80ca5de | 2026-11-21 | feat(skills): live OpenRouter prices, a pre-send cost screen and a 30 s cancel window for slice runs |
| 22e4a65 | 2026-11-21 | feat(skills): add send, show, runs, status and ledger subcommands and a run record to the slices engine |
| bcf1ec7 | 2026-11-21 | style(skills): one aligned cost table, one line per return and a short finish for slice runs |
| 78a4ed3 | 2026-11-25 | parallel-slices: add slices acp one-shot runner for acpx -> agy acp (gemini-4-neon medium) with tool-call rejection and Rex viewer |
| a792390 | 2026-11-25 | Allow concurrent ACP dispatch for all or selected slices |
| d8f020d | 2026-11-27 | feat(skills): slice runs on agy record the share of the weekly and five-hour limits they used |
| 47c495b | 2026-11-28 | docs(skills): parallel-slices says when to reach for slices and what past sessions measured |
| 3a68cb4 | 2026-11-29 | chore: parallel-slices docs pass the format and link checks again |
| 707d0b8 | 2026-11-29 | feat(acpx): agy steps refuse tool calls through agy's hook, with reasons the model reads |
| 4310368 | 2026-11-29 | docs(skills): the piw wiring timeline is not a wiring time |
| f6e4a1e | 2026-12-01 | docs(parallel-slices): dispatch through acpx, with a three-slice smoke example |
| dba6ee6 | 2026-12-01 | Project context docs updated |
| 67fd5c2 | 2026-12-04 | docs(parallel-slices): edit lists are allowed; small vs large slices |
| 6b15a85 | 2026-12-13 | docs: connect workflow skills to verified execution history |
| 97b2c0f | 2026-12-16 | Add the piw-design, piw-author, piw-run and piw-stages skills |
| 08c0c03 | 2026-12-16 | docs(workflows): add the Grok ACPX Fable run to the slice ledger and precedents |
| b574cbc | 2026-12-16 | docs(agents): match verification to the files that changed |
| ba47327 | 2026-12-18 | docs: clarify workflow approval, recovery and process supervision |
