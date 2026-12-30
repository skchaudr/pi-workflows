# Known failures: candidate registry

Generated 2026-12-18 from the working tree at `/Users/sab-mini/repos/pi-workflows` (HEAD `5812f1d`). Facts only. No entry ranks or judges another. Purpose: a pre-launch validator can remind an agent of each failure.

## Sources read

- `docs/plans/2026-12-18-spec-to-preview-run-log.md` (the only `*run-log*.md`), `docs/plans/2026-12-18-spec-to-preview.md`
- `docs/WORKFLOW_PRECEDENTS.md`, `docs/WORKFLOW_ESSENTIALS.md`, `docs/AGY_HARNESS.md`, `AGENTS.md`
- `skills/piw-{author,design,run,stages}/SKILL.md`
- `skills/parallel-slices/SKILL.md` and `references/{runs,piw-lessons,session-findings,task-slices,acp-neon-runbook}.md`
- `skills/parallel-slices/examples/{agent-turn-colour,claude-step-budget}/README.md`, `.../agy-hook-probe/README.md`
- `.handoffs/005-*.md`, `.handoffs/006-*.md` (extra, because they record failed runs)
- `docs/audits/piw-vision-ledger-2026-12-17.md` (replaced on 2026-12-30 by `open-doc-contradictions.md`), `piw-rule-audit-2026-12-18.md`, `piw-marking-97b2c0f.md`: rule and claim inventories. They record no failed run that is not already listed below.
- `README.md`: no failure notes found.
- `git log --all` with the requested grep: 433 commits. Commit bodies read for commits about runs or workflow definitions. About 400 of the 433 are engine, viewer, state or client fixes with a one-line subject and no run-level description. They are not listed one by one. Their themes: viewer paging and replay (2026-07-29 to 2026-09-13), run-state and recovery fencing (2026-08-04 to 2026-09-11), progress updates (2026-08-16/17), built-in workflow migration (2026-08-13), human decision settlement (2026-08-19 to 2026-08-27), autoimplement and sanity-check bounds (2026-08-21 to 2026-09-18).
- Not opened: any `codex-session-*.md` file.

Detectability classes: STATIC (readable from the graph), BASE-RUN (run a gate or command on the untouched base), REAL-TARGET (run a script against the real page or repo), DRY-RUN (call a callback with a mock and check the return shape), ENGINE (only the engine can fix it), NONE (not detectable before launch).

## Registry

### F-001
- Date and source: 2026-07-19, commit `23eace2` (initial engine commit body)
- What happened: A workflow bundle stayed in `running`, and a hung `validate` callback blocked Pi's tool execution after a timeout or cancel.
- Root cause: A node output that was not JSON-serializable, and a `validate` that never returned, were not handled by the first engine.
- Detectability: ENGINE
- Evidence: "the bundle stuck in running"

### F-002
- Date and source: 2026-07-19, commit `267b708`
- What happened: Pi crashed when a workflow UI update used a stale extension context.
- Root cause: The extension kept using a context that Pi had already invalidated.
- Detectability: ENGINE
- Evidence: "tolerate stale extension ctx in UI updates so pi does not crash"

### F-003
- Date and source: 2026-09-08, commits `57e1dc1`, `4efcb76`; `AGENTS.md:81`
- What happened: Bounded workflow recovery and missing-submission reminders had been removed or narrowed, so a failed step could end a run with no model turn to explain or correct it. `AGENTS.md` says the runtime restoration is still owed.
- Root cause: A refactor or hard cut dropped the recovery turn and the reminders. `AGENTS.md` does not say which commit. Cause of the original removal unknown.
- Detectability: ENGINE
- Evidence: "The general post-workflow turn and missing-submission reminders still require runtime restoration."

### F-004
- Date and source: 2026-09-12, commit `ad83f1c`
- What happened: A started run stalled and the first step never arrived.
- Root cause: The agent kept its own turn alive while it waited, and the coordinator delivers a step only while Pi is idle.
- Detectability: ENGINE
- Evidence: "A started run could stall because the agent kept its own turn alive while it waited for the first step."

### F-005
- Date and source: 2026-09-14, commit `23e3479`
- What happened: A `start` call for a Pi session that already held an interactive run returned a raw SQLite error.
- Root cause: The queue insert hit a unique index on the origin session and did not check the reservation first.
- Detectability: ENGINE
- Evidence: "UNIQUE constraint failed: run_queue.origin_session_id"

### F-006
- Date and source: 2026-09-14, commit `6117c13`
- What happened: Test runs left workflow servers running as orphans.
- Root cause: The per-case stop request missed a server that was still starting, so the server outlived the run and kept writing to the temp root.
- Detectability: ENGINE
- Evidence: "holds about 80 MB for the life of the machine"

### F-007
- Date and source: 2026-09-18, commits `c80561f`, `93f9249`, `705c53c` (Autoimplement decide prompt)
- What happened: The run failed because the decide prompt grew past the model context window.
- Root cause: The prompt embedded raw step results, and one 265,600-byte verification result reached it twice.
- Detectability: ENGINE
- Evidence: "The decide prompt embedded raw step results."

### F-008
- Date and source: 2026-09-27, commits `cebde5f`, `3c55da0`
- What happened: A structured `start` input arrived as JSON text and crashed the runner after the run existed. The first fix then rejected genuine string values in the extension and RPC submission paths.
- Root cause: Some tool transports deliver untyped parameters as raw JSON text. The first coercion parsed every string.
- Detectability: ENGINE
- Evidence: "crashed it with 'input must be an object'"

### F-009
- Date and source: 2026-09-27, commit `1aefbcb`
- What happened: After a macOS suspend and wake, the workflow server stopped itself, and every open session warned that the server did not become ready.
- Root cause: `renewServer` required an unexpired lease, and the deaf process kept the server lock.
- Detectability: ENGINE
- Evidence: "After a macOS suspend the server killed itself on the first heartbeat"

### F-010
- Date and source: 2026-10-08, commits `5dbe01f`, `75dc4f3`, `32b88ad`
- What happened: A resumed step was cancelled by the server and every later step stayed pending (the "resumed-step incident").
- Root cause: Since Pi 0.87.0 a turn requested from an `agent_settled` handler starts only after all handlers return, so the branch report lacked the new step and the server read that as a lost delivery.
- Detectability: ENGINE
- Evidence: "fix: keep resumed steps deliverable when Pi adds them late"

### F-011
- Date and source: 2026-11-17 (viewer, `docs/WORKFLOW_PRECEDENTS.md:35`, `skills/parallel-slices/references/piw-lessons.md:21,22,42`), 2026-11-27 (`WORKFLOW_PRECEDENTS.md:47`), 2026-12-16 (`WORKFLOW_PRECEDENTS.md:72,73,78`)
- What happened: Pieces that compiled and passed their own tests failed at their seams in the running product: no reverse focus, Space competing with playback, a clipped failure explanation, Pi workflows launched through native ACPX, a dead `d` key, overlapping hint rows, a design form that collected only a name and intent.
- Root cause: Slice contracts never stated the intended behavior, and integrators checked compile and unit tests, not the live interface.
- Detectability: REAL-TARGET
- Evidence: "The coordinator caught one wiring bug that tests missed: Pi workflows were launched through native ACPX."

### F-012
- Date and source: 2026-11-21, `skills/parallel-slices/references/runs.md:29`, commit `21f9dd9`
- What happened: A six-slice run cost $8.83 against a $4.37 estimate. The prompts held 933k input tokens.
- Root cause: A new copy of the runner dropped the 32 KB per-file context cap and attached whole files.
- Detectability: DRY-RUN
- Evidence: "the 216 KB `server.ts` went into five of six prompts"

### F-013
- Date and source: 2026-11-21, `skills/parallel-slices/references/runs.md:17,30`
- What happened: Three of six returns were cut off at the 64k output cap and the batch was not integrated.
- Root cause: Thinking was left at the model default and shared the 64k `max_tokens` with the returned file.
- Detectability: STATIC (the effort setting is readable; a one-slice pilot confirms the cap)
- Evidence: "so three slices were cut off"

### F-014
- Date and source: 2026-11-21, `skills/parallel-slices/references/runs.md:31`
- What happened: The cost estimate was about half the real bill and nobody compared it with earlier runs.
- Root cause: The dry run assumed 20k output per slice with no thinking and was shown without the ledger beside it.
- Detectability: STATIC
- Evidence: "The dry run assumed 20k out per slice with no thinking and showed $4.37 without the earlier runs beside it."

### F-015
- Date and source: 2026-11-21, `skills/parallel-slices/references/runs.md:32`
- What happened: A 37-finding pre-dispatch review said nothing about the largest problem, the context size.
- Root cause: The review brief told the reviewer not to look at context and asked nothing about cost.
- Detectability: STATIC
- Evidence: "The review brief said "Do not suggest trimming context" and asked nothing about cost"

### F-016
- Date and source: 2026-11-21, `skills/parallel-slices/references/runs.md:33,34`
- What happened: A redesigned slice was sent without a second review, and a recommended pilot was dropped. The two reasons left standing (an unwired wire format, the 64k output cap) were the ones that failed.
- Root cause: The user challenged one of three reasons, and all three safeguards were dropped.
- Detectability: NONE
- Evidence: "it was redesigned and sent without a second review."

### F-017
- Date and source: 2026-11-27, `skills/parallel-slices/references/runs.md:18`
- What happened: The first pilot try was killed at 163 s, mid-write, and its quota was spent without a return.
- Root cause: Cause unknown. The ledger says the lead killed it.
- Detectability: NONE
- Evidence: "first try killed by the lead at 163 s, mid-write"

### F-018
- Date and source: 2026-11-27 (`runs.md:19`), 2026-11-28 (`skills/parallel-slices/examples/agent-turn-colour/README.md:28-30`)
- What happened: Integration needed three fix rounds (8 missing test-literal fields, 2 test updates). A packet picked a palette with three duplicate colour pairs, and 18 to 26 existing `RowExtra` literals needed a new field.
- Root cause: The writer saw struct field names and excerpts, not values or the count of literals in the real repository.
- Detectability: REAL-TARGET
- Evidence: "The coordinator counted 18 in `ledger.rs` and added `record_ids: Vec::new()` to each during integration."

### F-019
- Date and source: 2026-11-28, `skills/parallel-slices/SKILL.md:122`, `references/session-findings.md:13,19`
- What happened: In the one timed batch, generation took 3.7 minutes and wiring took 24.6 minutes. Half of the wiring commits hit a failed check first.
- Root cause: Integration cost was not budgeted. Cause of each failed check not recorded.
- Detectability: NONE
- Evidence: "3.7 minutes generated 9,767 lines and 24.6 minutes wired them"

### F-020
- Date and source: 2026-11-29, `skills/parallel-slices/references/task-slices.md:9`
- What happened: Four scouts made 313 tool calls to rediscover what a zero-tool writer already had.
- Root cause: Scouts got the whole problem, wide questions and no tool-call limit.
- Detectability: STATIC
- Evidence: "made 313 tool calls to rediscover what the zero-tool writer already had"

### F-021
- Date and source: 2026-11-28, `skills/parallel-slices/SKILL.md:48`, `references/session-findings.md:44-45`
- What happened: A slice prompt handled a terminal multiplexer that the user does not run.
- Root cause: The prompt author added an edge case known from elsewhere (a guess).
- Detectability: STATIC
- Evidence: "one prompt handled tmux, which the user does not run"

### F-022
- Date and source: 2026-11-29, `docs/AGY_HARNESS.md:101-104`
- What happened: An `agy` step ran 311 tool calls with 0 permission requests despite a client deny policy.
- Root cause: Without its own settings folder `agy` followed the operator's `always-proceed` settings.
- Detectability: BASE-RUN
- Evidence: "A client deny policy alone controls nothing."

### F-023
- Date and source: 2026-11-29, `docs/AGY_HARNESS.md:108`, `agy-hook-probe/README.md:34-36`
- What happened: An ACP permission denial ended `agy`'s turn with no text and no Stop hook call.
- Root cause: `agy` treats an ACP denial as the end of the turn. Cause inside `agy` unknown.
- Detectability: BASE-RUN
- Evidence: "An ACP denial ends the turn silently"

### F-024
- Date and source: 2026-11-29, `skills/parallel-slices/examples/agent-turn-colour/1-scouts/agy-hook-probe/README.md:26-27`
- What happened: A hook plugin installed in the `agy` app-data folder never ran.
- Root cause: Only `<checkout>/.agents/hooks.json` loaded. Cause unknown.
- Detectability: BASE-RUN
- Evidence: "only `<checkout>/.agents/hooks.json` loaded"

### F-025
- Date and source: 2026-11-29, `.../agy-hook-probe/README.md:53-55`, `docs/AGY_HARNESS.md:47,93,107`
- What happened: The Stop hook meant to push back once pushed back three times.
- Root cause: It tested `continuationActive`, which was never true. The field name may be `continuation_active`. Unverified, the hook did not log the raw payload.
- Detectability: BASE-RUN
- Evidence: "so it pushed back three times"

### F-026
- Date and source: 2026-11-30, commit `382295a`
- What happened: The slice parser rejected a complete packet as a missing file block.
- Root cause: Gemini appended `=== END OF FILE ===` after the block.
- Detectability: DRY-RUN
- Evidence: "Gemini added `=== END OF FILE ===` after a complete packet and the parser rejected it as a missing file block."

### F-027
- Date and source: 2026-11-30, commit `382295a`
- What happened: `--replay-events` pointed at the run's own events file truncated that file before reading it.
- Root cause: The engine opened the file for writing before it read it.
- Detectability: ENGINE
- Evidence: "`--replay-events` pointed at the run's own events file truncated it before reading."

### F-028
- Date and source: 2026-11-30, commit `ed6cde6`
- What happened: The loop workflow input parser would have refused every start.
- Root cause: It destructured `{ input }` from the raw input instead of accepting a bare sentence.
- Detectability: DRY-RUN
- Evidence: "would have refused every start"

### F-029
- Date and source: 2026-12-02, `docs/WORKFLOW_PRECEDENTS.md:51`
- What happened: An accepted pilot slice was sent again with the batch (one pilot plus 20 requests).
- Root cause: The pilot was not excluded from the next send. The source says "accidentally resent".
- Detectability: STATIC
- Evidence: "because the pilot was accidentally resent"

### F-030
- Date and source: 2026-12-08, `.handoffs/005-agy-hook-shared-across-sessions-2026-12-08.md` (cause 1), commit `4043de7`
- What happened: Run `20261208T110922659Z-g-room-z-view-sheets-444e127c` failed at step `build`, which ended with no submission after 2 reminders.
- Root cause: `agy` exposed the workflow tool lazily as `call_mcp_tool`, and the step gate refused that call twice.
- Detectability: BASE-RUN
- Evidence: "The gate refused that call twice"

### F-031
- Date and source: 2026-12-08, `.handoffs/005-agy-hook-shared-across-sessions-2026-12-08.md` (cause 2, open)
- What happened: Another `agy` chat in the same folder received the step's push-backs and denials. The step's own `agy` got none.
- Root cause: The step writes `<cwd>/.agents/hooks.json`, `agy` loads workspace hooks for every session in the folder, and the push-back count is per step, not per session.
- Detectability: ENGINE
- Evidence: "So both push-backs went to the chat."

### F-032
- Date and source: 2026-12-16, `docs/WORKFLOW_PRECEDENTS.md:70`
- What happened: Scout runs `21c7ffc5` and `9779e812` failed and were restarted.
- Root cause: The definition file changed while the runs were queued.
- Detectability: ENGINE
- Evidence: "failed only because the definition file changed while they were queued"

### F-033
- Date and source: 2026-12-16, `docs/WORKFLOW_PRECEDENTS.md:84,92`, `skills/piw-stages/SKILL.md:17`
- What happened: Scouts found and read the missing files for slices 2, 3 and 9 but could not submit them.
- Root cause: The coordinator hardcoded the roots a scout could submit from, narrower than what it could read.
- Detectability: STATIC
- Evidence: "The biggest mistake was restricting what scouts could submit after they had already successfully discovered it."

### F-034
- Date and source: 2026-12-18, `skills/parallel-slices/examples/claude-step-budget/README.md:32-34`
- What happened: In live run 1 the step budget counted and refused `ToolSearch`, so a step that spent its budget could not load the submit tool.
- Root cause: `claude-mods/step-budget` counted `ToolSearch`, which Claude uses to load the deferred workflow tool. Fixed by exempting it (run 2).
- Detectability: BASE-RUN
- Evidence: "In run 1 the mod counted `ToolSearch` and refused it once the budget was spent."

### F-035
- Date and source: 2026-12-18, run 1 `20261218T225158700Z-spec-to-preview-41b0b63d`, `docs/plans/2026-12-18-spec-to-preview-run-log.md:8-23,63`, commit `bf8999e`
- What happened: The check ran the full Aqua Stone suite. 74 tests in 7 unrelated vision-board files failed, and the run stopped. Generation had taken 8 min 55 s.
- Root cause: The same 74 tests fail on the untouched base, so the gate could never pass. Nobody ran the gate on the base before the run. Why `main` fails them: cause unknown.
- Detectability: BASE-RUN
- Evidence: "The same 74 tests fail on the untouched base code, so the gate could never pass."

### F-036
- Date and source: 2026-12-18, run 1 and run 2, `run-log.md:16,36`
- What happened: Fable made no change in the repair step (32 s in run 1, 13 s in run 2). In run 2 that used up the only repair.
- Root cause: The failure was not in the code (base failures, a lint and build crash). The graph allows one repair and has no guard that the repair changed something.
- Detectability: STATIC
- Evidence: "Fable changed nothing (13 s). This used up the only repair."

### F-037
- Date and source: 2026-12-19 (UTC), run 2 `20261219T003917898Z-estimator-from-change-dad5e7c1`, `run-log.md:35,42-43`, commit `64f92e2`
- What happened: Check 1 crashed in lint.
- Root cause: The check ran lint and build concurrently, and they collide on `vite.config.ts.timestamp-*.mjs`.
- Detectability: BASE-RUN
- Evidence: "Lint crashed: `ENOENT` on `vite.config.ts.timestamp-*.mjs`."

### F-038
- Date and source: 2026-12-19 (UTC), run 2, `run-log.md:38,44-46`, commit `64f92e2`
- What happened: The browser step failed after 111 s. The "Your estimate is ready." toast covered **Start over** for the full 30 s click timeout.
- Root cause: `estimator-browser.mjs:199` clicks without closing the toast, which exists on the base commit. The script was only tested against a fixture page. Why the toast stayed for 30 s: cause unknown.
- Detectability: REAL-TARGET
- Evidence: "The script was only tested against a fixture page."

### F-039
- Date and source: 2026-12-18 to 12-19, `run-log.md:39,47`; commits `e46e1d5`, `eb99c59`, `da78f6e`, `3d18ee5`; plan `docs/plans/2026-12-18-spec-to-preview.md:45`; `.handoffs/006-*.md:19`
- What happened: The browser failure after the one repair stopped run 2 at `assess` (`spec-to-preview.workflow.ts:252`). A browser timeout, a failed review and a failed repair also stopped runs until later commits routed them to the landing step.
- Root cause: The graph stops on any check or browser failure after the one repair. The plan says to preserve the changes and report the remaining defect.
- Detectability: STATIC
- Evidence: "Any check or browser failure after the one repair stops the run."

### F-040
- Date and source: 2026-12-18, run 3 precheck, `run-log.md:67-69`, commit `64f92e2`
- What happened: The motion script reported reduced-motion defects that did not exist.
- Root cause: It counted hover transitions and the modal's finished fade-in as reduced-motion fades. Found only by running each step by hand against `refs/piw/run1-fable`.
- Detectability: REAL-TARGET
- Evidence: "the motion script counted hover transitions and the modal's finished fade-in as reduced-motion fades"

### F-041
- Date and source: 2026-12-19 (UTC), run 3 `20261219T032055733Z-estimator-from-change-125be514`, `run-log.md:75,80`, commit `58a9159`
- What happened: The push and the Vercel preview succeeded, but PIW rejected the preview node's output and marked the run failed at its last step.
- Root cause: `previewError` and `repairError` were `undefined`, and step output goes through a strict JSON round-trip.
- Detectability: DRY-RUN
- Evidence: "The preview node returned `undefined` fields, and PIW rejected its output."

## Extras that caused the failure

Entries where an added recovery, check, retry, limit or stop node caused or worsened a failure. Each X entry points to the F entries it explains. These entries are not counted in the class tally.

### X-001 (F-036, F-039)
- Source: `run-log.md:36,47`; `docs/plans/2026-12-18-spec-to-preview.md:45`; `.handoffs/006-*.md:19`
- Mechanism: A single repair with no no-op guard, plus stop edges after it. The repair changed nothing in both runs and the stop edges ended run 2. The plan says "Preserve the changes and report the remaining defect" and the graph stopped instead.
- Evidence: "Remaining defects stop before push."

### X-002 (F-035)
- Source: `run-log.md:19-21`
- Mechanism: The gate was a full-suite check that fails on the base, so it could only stop the run.
- Evidence: "so the gate could never pass"

### X-003 (F-037)
- Source: `run-log.md:35,42`
- Mechanism: The check ran lint and build concurrently, and the check crashed itself.
- Evidence: "The check runs lint and build concurrently, and they collide on a temporary file."

### X-004 (F-038, F-040)
- Source: `run-log.md:44-46,67-69`
- Mechanism: The browser and motion scripts are checks added to the run. Both reported failures that were script faults (click under a toast, hover transitions counted as fades).
- Evidence: "Agents piled on recovery logic, injected failures and motion passes, and nobody checked the one basic thing." (`AGENTS.md:12-13`)

### X-005 (F-030, F-034, F-023)
- Source: `.handoffs/005-*.md` (cause 1); `claude-step-budget/README.md:32-34`; `docs/AGY_HARNESS.md:108`
- Mechanism: A tool-call limit or gate refused the call that submits the result (`call_mcp_tool`, `ToolSearch`), and an ACP denial ended the turn, so the step ended with no submission.
- Evidence: "The gate refused that call twice"

### X-006 (F-025, F-031)
- Source: `.../agy-hook-probe/README.md:53-55`; `.handoffs/005-*.md`
- Mechanism: The Stop hook push-back (a retry) ran three times instead of once, and in a shared folder it spent the step's two push-backs on another chat while the step's own `agy` got none.
- Evidence: "So both push-backs went to the chat."

### X-007 (F-015, F-016)
- Source: `skills/parallel-slices/references/runs.md:32,33`
- Mechanism: The review step added to catch problems was told not to look at context size, and a reviewed redesign skipped its second review.
- Evidence: "The review brief said "Do not suggest trimming context" and asked nothing about cost"

### X-008 (F-033)
- Source: `docs/WORKFLOW_PRECEDENTS.md:84,92`
- Mechanism: A limit on what a scout may submit discarded what it had found.
- Evidence: "My hardcoded roots prevented them from submitting those excerpts."

### X-009 (F-008)
- Source: commit `3c55da0`
- Mechanism: The parameter-coercion fix parsed every string and rejected genuine string values.
- Evidence: "the strict parse rejected those literals and broke both the extension"

### X-010 (new, no F entry)
- Date and source: 2026-11-30, commits `ed6cde6`, `16d3fb8`
- Mechanism: The loop workflow gained a changeset, a land step and overlap detection to make its own commit safe. Sab then decided no workflow-managed commits, and the same day the commit that removed all of it landed. Time and effort wasted; run-level failure not recorded.
- Detectability: NONE
- Evidence: "which all existed only to make the workflow's own commit safe"

### X-011 (F-003)
- Source: `AGENTS.md:77-81`
- Mechanism: The inverse case. Removing or narrowing the post-workflow turn and the reminders is called an unapproved aborting mechanism. `AGENTS.md` orders it rooted out.
- Evidence: "Do not remove, disable, or narrow either behavior without explicit user approval for that specific change."

## Documented hazards with no dated incident (not counted)

These appear as rules in `docs/WORKFLOW_ESSENTIALS.md` with no run recorded.

- Allow rules in loaded Claude settings can widen a step's tool list (`:38`): "auto-approve _before_ `acpx` is ever asked and can widen the list".
- `agy` refuses to start if `<cwd>/.agents/hooks.json` exists (`:39`).
- Headless `pi --mode rpc` rejects restricted steps (`:37`).
- `WorkflowActionContext` has no `cwd` (`:67`).
- Explicit `undefined` in `validate` or `action()` output fails the JSON round-trip (`:68`); this one has an incident: F-041.
- The default step limit is 15 minutes; a long loose coding stage aborts mid-stream unless `timeoutMs: null` (`:42`).
- Load-time rejections: `agent: "pi"`, `agent` without `allowedTools`, `agy` without `maxToolCalls`, `model` without `agent` (`:41`).
- A timed-out slice request may still be billed (`skills/parallel-slices/SKILL.md:95`).

## Tally

| Class | Count | Entries |
|---|---|---|
| ENGINE | 13 | F-001 to F-010, F-027, F-031, F-032 |
| STATIC | 9 | F-013, F-014, F-015, F-020, F-021, F-029, F-033, F-036, F-039 |
| BASE-RUN | 8 | F-022, F-023, F-024, F-025, F-030, F-034, F-035, F-037 |
| REAL-TARGET | 4 | F-011, F-018, F-038, F-040 |
| DRY-RUN | 4 | F-012, F-026, F-028, F-041 |
| NONE | 3 | F-016, F-017, F-019 |
| Total | 41 | |
