# Workflow Essentials

The concise do/don't playbook for designing, reviewing, and running `pi-workflows` (and `acpx`) pipelines. Consolidated from [WORKFLOWS.md](WORKFLOWS.md), [DESIGN_PHILOSOPHY.md](DESIGN_PHILOSOPHY.md), [AGY_HARNESS.md](AGY_HARNESS.md), and live run lessons.

For a worked precedent, see [From a skill to a repeatable workflow](WORKFLOW_PRECEDENTS.md). Choose the closest verified case before designing a new graph.

---

## 1. Choose the Right Shape Before Writing a Line

- **Keep simple work out of workflows.** Use workflows for durable multi-step work that needs enforced boundaries, retries, human gates, or cross-agent handoffs.
- **Separate "using a workflow" from "using slices."**
  - **Slices (`scout → zero-tool build → integrate → verify`)** fit greenfield modules or repeatable features with clean file boundaries and fast deterministic checks.
  - **Constrained bookends + loose middle (`scout → loose edit → deterministic check → fresh review`)** fit multi-item refactors and bug sweeps across existing files.
- **One branch, sequential handoffs over parallel writers.** Prefer one writer on one branch (zero worktree overhead, zero Cargo lock fights, zero merge collisions) paired with a fresh read-only reviewer at the end.
- **Do structural splits and view merges first.** Once the target shape is decided, split giant files and merge duplicate views up front so subsequent work lands once.
- **Use models only for judgment.** Keep routing, calculations, waits, builds, and diff captures in `compute` or `shell` nodes (0 LLM tokens).

---

## 2. How Multi-Agent Execution Works

Both `pi-workflows` and `acpx` flow graphs are **single-token sequential state machines** (at most one outgoing edge per node: plain `{ from, to }` or `switch`).

- **Same agent, same transcript:** An `agent()` node without `agent:` runs in the conversation that started the workflow (keeps full shared context).
- **Sequential multi-agent handoffs:** Setting `agent: "claude"` or `agent: "agy"` spawns a separate agent session via `acpx` under the server's `acpx/<runId>` state folder. Use this for cross-family bookends (e.g., Neon scouting/reviewing, Sonnet implementing).
- **True concurrent fan-out:** Because graph edges don't fork/join, N-way concurrency lives inside a single `action` node (`Promise.all(...)` over child sessions or workers, as in built-in `sanity-check`) or across independent Resource Manager child runs.

---

## 3. Tool Scoping & Harness Contracts

Never strip shell access from a coding stage unilaterally—it breaks observe–react compile loops and mechanical file slicing. **Scope commands instead of removing the shell.**

| Harness                 | Setting in `agent()`                                      | How enforcement works                                                                                                                                 | Key gotchas & hard rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Pi**                  | omit `agent`                                              | Extension blocks non-listed tools via `tool_call` hook before execution.                                                                              | Omit `allowedTools` for full Pi tools; `[]` allows only `workflow`. Headless `pi --mode rpc` rejects restricted steps.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Claude**              | `agent: "claude"`, optional `model`                       | `allowedTools` (required) is forwarded verbatim to `sessionOptions.allowedTools`; forces `default` permission mode; `acpx` denies permission prompts. | Supports scoped Bash patterns (e.g. `Bash(cargo check:*)`, `Bash(python3:*)`). Optional `maxToolCalls` is enforced by the `claude-mods/step-budget` mod (local steps only; refused with `remote`). Optional `session: "<name>"` makes Claude steps of one run share one Claude session ([CLAUDE_HARNESS.md](CLAUDE_HARNESS.md#shared-sessions)). **Gotcha:** Allow rules in loaded Claude settings files (project `.claude/settings*.json`, and watch global `Bash(*)`) auto-approve _before_ `acpx` is ever asked and can widen the list. |
| **Antigravity (`agy`)** | `agent: "agy"`, optional `model`, required `maxToolCalls` | Launches `agy acp --sandbox --app-data-dir pi-workflows-agy` (`toolPermission: "strict"`) and injects `<cwd>/.agents/hooks.json` (PreToolUse + Stop). | Fully isolated from personal `agy` settings. Supports `run_command(<prefix>)` (paths inside step cwd; no redirects/substitutions). Refuses to start if `<cwd>/.agents/hooks.json` already exists. Use **base model IDs** without thinking-level suffixes (e.g. `gemini-4-neon`, not `gemini-4-neon-high`).                                                                                                                                                                                                                                 |

- **Rejections at load time:** `agent: "pi"`, unsupported agents without a controlled harness (e.g. `grok-build`), `agent` without `allowedTools`, `agy` without `maxToolCalls`, `maxToolCalls` on any agent but `agy` or `claude` (or on `claude` with `remote`), `model` without `agent`, or `agy` combined with `assistantMessage()` (`claude` supports it: its reply streams live and becomes the output).
- **Deadlines:** Default active-time limit is 15 minutes (`timeoutMs`). Set `timeoutMs: null` on loose coding middles so long refactors don't abort mid-stream; keep explicit timeouts on bounded scouts, reviews, and `shell` nodes.

---

## 4. Mandatory Authoring & Execution Guardrails

### Do

- **Review before launch:** Have an independent read-only agent review every newly authored workflow (tool scope, empty-output guards, retry caps, disk/branch isolation) and get explicit user approval before starting a run.
- **Load with the real loader before reporting ready:** Always run the real `pi-workflows` loader against every new or edited `.workflow.ts` file before calling it ready or fixed (never rely on reading TypeScript types alone — runtime checks catch `$.field` switch paths and `allowNonZeroExit: true` on shell steps that branch on failure).
- **Verify required edits before dependent checks.** Reject an empty change list in `validate` so the agent can correct it in the same step. For a shell check, use `git status --porcelain` to identify changed paths. Compare the expected files against their contents at stage start to distinguish new edits from existing work. If required edits are missing, route the work back to the stage responsible for those edits before continuing.
- **Bound every loop:** Cap retry and review loops explicitly (e.g. via `state.steps.filter(...)` in a `compute` router or `maxSteps`).
- **Declare side-effect contracts:** Every `action` / `shell` node must declare `idempotentEffect(type)` or `manualEffect(type)`.
- **Isolate disk and build caches:** Check free disk space and repo Cargo target setup (`CARGO_TARGET_DIR`) before cloning or running parallel builds; never overwrite installed binaries or push from an experimental run.
- **Use `humanDecision()` for real gates:** Ordinary `checkpoint` nodes can be answered by the model; protected `humanDecision()` gates require explicit human input.
- **Verify the kill switch before starting:** Know how to cancel the run before launching:
  - In Pi: `/workflow cancel`
  - In Grok Build: `Ctrl+c` → Stop running
  - From CLI/scripts: `WorkflowClient.request({ operation: "run.cancel", runId })`
- **Recover the affected work.** If a prerequisite fails or produces no required output, preserve accepted work. Follow the agreed route to the stage that owns the fix, retry only the affected work, verify it and continue. If no safe authorized route remains, report the blocker. See [recovery and limits](WORKFLOW_OPERATIONS.md#recover-a-failed-stage).

### Don't

- **A changed definition file parks a queued or running run.** The runner checks the source before it loads the workflow and parks a mismatch as `workflowSourceChanged`. The operator restores the source and resumes, or cancels. A new definition applies to a new run. Editing the file does not authorize cancellation or a restart.
- **Don't rely on prompting for hard boundaries:** Put build caps, tool restrictions, and approval pauses in graph nodes and harness allowlists, not polite instructions.
- **Don't read `cwd` from `action()` context:** `WorkflowActionContext` has no `cwd` field; the runner process spawns in `--cwd`, so use `process.cwd()` inside `action({ run })`.
- **Don't return explicit `undefined` properties from `validate` or `action()`:** Every step output is checked with a strict JSON round-trip (`canonicalJson`). Omit optional keys instead of setting `key: undefined`.
- **Don't skip live smoke tests on a new harness/model pairing:** A 1-node read-only smoke test (~15–30s) catches wrong ACP model IDs, hook conflicts, or auth issues before a multi-stage run.
- **Don't shell out to `claude -p` (or another agent CLI) inside an `action()` node, don't stage workflows only in scratch/untracked folders, and don't set an explicit output token cap without verifying the model's real default:** Native `agent()` steps stream through ACPX and continue past `max_tokens`, whereas plain-text CLI mode drops every message before the last; setting 64k on a 128k-default model cuts the cap in half and triggers multi-message truncation.
- **Don't strip recovery contracts:** Preserve post-workflow recovery turns and missing-submission reminders (see [DESIGN_PHILOSOPHY.md](DESIGN_PHILOSOPHY.md#required-recovery-behavior)).

---

## 5. Available Enforcement & Structural Mechanisms (Use vs. Skip)

Never bolt on hypothetical checks. Propose an additional check only for a concrete risk. The options below leave the required pre-launch and pre-dispatch reviews in place.

| Mechanism                                                                     | What it gives you                                                                                                                             | When to use                                                                                  | When skipping is appropriate                                                                                                          |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Protected `humanDecision()` gates**                                         | Hard pause for operator approval with structured `DecisionPresentation` blocks; can sit after _any_ step (scout, build, integrate, pre-land). | High-impact design forks, destructive edits, or before landing/pushing onto a shared branch. | Small isolated worktree runs where reviewing the local commit afterward is faster.                                                    |
| **Fresh read-only review step**                                               | Independent agent inspects a stage's output or diff against the contract; can sit after scout, build, or integrate.                           | Large multi-file changes or work with tricky invariants.                                     | Small focused slices where a human review or verify step is enough.                                                                   |
| **Verification depth (compile vs. tests/lint)**                               | `shell()` step choosing between fast compile checks, targeted functional tests, or non-blocking reports.                                                        | Only block on tests you can explicitly justify as non-negotiable functional invariants (run fast/debug in inner loops; `--release` only for final build/review/install). | Skip blocking test gates for broad or AI-generated unit suites that pin implementation details, or when live review is the real verifier.                               |
| **Disk/diff scope check**                                                     | Shell check in `verify` comparing `git status --porcelain` against allowed paths or forbidden directories.                                    | Runs that must not touch sensitive dirs or have had past scope-drift incidents.              | Isolated worktree runs with clear task instructions and no history of stray edits.                                                    |
| **Branch guard in `land`**                                                    | Shell guard refusing `git commit` on `main` (requiring a feature branch or detached HEAD).                                                    | Workflows likely to be invoked from the primary checkout.                                    | Runs strictly executed in a dedicated detached worktree.                                                                              |
| **Strict output schema validation**                                           | Deep element-level checks in `validate` (or cross-checking reported `touched` paths against `git status`).                                    | Downstream nodes parse nested fields and have hit malformed submissions.                     | Basic non-empty / fail-closed validation is enough until a real shape bug occurs.                                                     |
| **Shared sub-workflow composition (`includeWorkflow`)**                       | One canonical graph shared by thin per-task wrapper workflows.                                                                                | Three or more runs sharing the same multi-stage engine so fixes land once.                   | One-off or exploratory runs where copying a single file is faster.                                                                    |
| **Structured progress & bounded evidence (`publishUpdate`, `boundEvidence`)** | Live progress telemetry for viewers (Grok Build, `piw`) and capped prompt artifacts.                                                          | Long-running multi-step pipelines or large fan-out jobs.                                     | Short runs where standard node status is already clear.                                                                               |

---

## 6. Deep-Dive References

- Full node, routing, and harness reference: [WORKFLOWS.md](WORKFLOWS.md)
- Engine principles & recovery requirements: [DESIGN_PHILOSOPHY.md](DESIGN_PHILOSOPHY.md)
- Antigravity hook & strict-mode measurements: [AGY_HARNESS.md](AGY_HARNESS.md)
- Running & inspecting workflows from Grok Build (`/flow`, `/acpx`, `piw`): [GROK_BUILD.md](GROK_BUILD.md)
- Composition & nested workflows: [WORKFLOW_COMPOSITION.md](WORKFLOW_COMPOSITION.md)
- Protected gates & channels: [HUMAN_DECISIONS.md](HUMAN_DECISIONS.md)
