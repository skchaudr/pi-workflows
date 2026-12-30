# From a skill to a repeatable workflow

**Make the skill the invocation interface and the workflow the execution definition.** Sab described the goal on November 30, 2026, in `.handoffs/004-claude-hook-gate-packet-and-workflow-as-execution-interface-2026-11-30.md` in the Pi Workflows checkout.

> the workflow has to become the execution interface.

Agree on the task in conversation. Once it has a name and a proven procedure, the next caller should supply only what varies. Put the sequence, permissions, checks, retry limits and decisions in executable steps. Keep the prior runs here so a new agent can choose a pattern without reconstructing the project.

## Choose the smallest proven pattern

| Need                                              | Start here                                                                                                                    | What to reuse                                                                           |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Look up a note or compute a value                 | A local function                                                                                                              | Return the source and date directly.                                                    |
| One bounded judgment                              | [Echo](../examples/workflows/echo.workflow.ts) shows the input and output shape                                               | Pass a short excerpt and require a specific result. A single call can be enough.        |
| Several independent outputs with known interfaces | [Parallel slices](../skills/parallel-slices/SKILL.md) and the [GDAD case](#independent-implementation-and-tests)              | One owner per output, shared contract, pilot, staged returns, one integrator.           |
| A choice before an effect                         | [Human decision example](../examples/workflows/human-decision.workflow.ts) and [mixed-talk](#a-human-decision-between-agents) | Show the actual proposal. Accept a decision for that run and subject before continuing. |
| Repairs, review or resumption                     | [Traces and base-slice](#repair-review-and-landing)                                                                           | Route on verified results. Keep accepted work. Show what still needs a decision.        |

**Who owns what?** The skill resolves the user's intent, checks inputs and invokes the selected operation once. Pi Workflows (PIW) owns durable runs, attempts, decisions and recovery. ACPX connects agent harnesses. The standalone `slices acp` runner also uses ACPX directly. Its batch can succeed without any PIW run. AgentOS can present all of these through one skill catalog.

### Invocation rules

- **Direct operation** — Call the registered function with validated inputs. For one judgment, call the selected model with the bounded input and validate its reply. Neither needs a PIW start.
- **Standalone generation** — From the task directory, render with `slices acp TASKS.py --dry-run`. Review the packet. With dispatch authority, pilot via `slices acp TASKS.py --only <id> --rex`. Check the receipt and output, then send only remaining IDs using `--only a,b`. One invocation can coordinate many workers.
- **Durable operation** — Use the [workflow tool](../skills/piw-run/SKILL.md) to list available definitions when needed. Match the current input contract and authority, then issue one `start`. Save the returned run ID. Read `status` before recovering uncertain delivery. For protected decisions use the authorized human channel. Inside an active step, follow its request and submit the expected output using its exact identifiers. Never restart the outer workflow to complete a step.

Historical run IDs below are evidence for design. Discover the current definition before invoking a new run.

## How the method earned its place

Evidence checked December 13, 2026. Dates below use the run ledger or UTC run IDs. Repository names refer to checkouts under `~/repos`. Test counts are historical reports. Receipts, commits and database rows were inspected separately.

### First prove the work can be divided

On November 17 the PIW keyboard viewer in `pi-workflows` used Argon through OpenRouter. The coordinator gave each writer just the declarations and behavior it needed. For graph navigation that meant coordinates and `NodeBounds`. Eleven generated modules were saved (`1b55c91`), added (`6037db8`), wired (`5de31d9`) and followed by a popup and corrections (`a67b1ca`, `d9e1f75`). Merge `03e1df8` is the integrated viewer. Hands-on use caught reverse focus and Space competing with playback. **Check the interaction where the outputs meet.** See [viewer lessons](../skills/parallel-slices/references/piw-lessons.md).

On November 19–20 the same method produced the Grok ACPX UI, mode and repairs. ACPX was the software being built. OpenRouter carried these requests. See `grok-build` merge `316701f2` and the [run ledger](../skills/parallel-slices/references/runs.md).

### The failure that changed the runner

The [November 21 postmortem](../skills/parallel-slices/references/run-failures.md#2026-11-21) records how a copied runner lost the 32 KB per-file cap. A 216 KB file appeared in five prompts. Thinking consumed part of the output allowance. Three of six returns hit the output cap and the bill was $8.83 against $4.37 estimated. The code still shipped: 13,122 of 13,206 returned lines landed the same day in `grok-build@a4e03ca9` and pi-workflows. **Keep one engine, excerpt the inputs, compare a similar run and pilot the riskiest interface.** Use the [current runner instructions](../skills/parallel-slices/SKILL.md#dispatch) for live commands.

### Then change the transport

On November 25 the Mini sent seven concurrent Neon requests through `slices acp → acpx → agy acp --sandbox`. All seven usage records show success, zero tool calls and normal termination in 87–174 seconds each. Subtracting reported durations from event file modification times suggests near-simultaneous starts. The six Grok modules landed in `grok-build@f52a8905`. The seventh, pane zoom, landed in `pi-workflows@9250527`. See the [runbook](../skills/parallel-slices/references/acp-neon-runbook.md) and the Mini's `grok-build/task-scripts/acpx-piw-slices_out/_returns/*.usage.json`.

On November 27 all four disclosure usage files in `run2/_returns` recorded success and zero tools. Three supplied 10, 5 and 15 exact-match edits for the picker, digest and ledger. The integration report records three fix rounds, 87 and 118 passing filtered tests and matching install checksums. The screen check still found a clipped failure explanation. **Count returns, accepted changes, test results and observed behavior separately.** See `grok-build/task-scripts/acpx-disclosure-review/run2/{integration-report,screen-check}.md` and commits `2d1887f9`, `9090cabc`, `1f7fe9b1`.

### Independent implementation and tests

On December 2 GDAD gave implementation and test writers the same contracts without showing them each other's output. The ledger records one pilot plus 20 requests because the pilot was accidentally resent. The 20 retained receipts all show success and zero tools, 31.88–128.72 seconds each. Commit `GDAD@1d826e0` reports 166 passing tests. Recover the original definitions and receipts with `git -C ~/repos/GDAD ls-tree -r --name-only 1d826e0 -- slices`. **Exclude accepted pilots from the next send.**

For planning, the [session comparison](../skills/parallel-slices/references/session-findings.md) timed one nine-slice batch at 3.7 minutes generating and 24.6 wiring. Preparation and independent review were outside that measurement. Budget for integration and record the full elapsed time before promising a speedup.

## What actually ran under PIW

### A human decision between agents

On sab-mini five completed `mixed-talk` runs have human decisions recorded as accepted via Pi. Suffixes are `396f5c78`, `54570c23`, `04ccee52`, `aa8010ad`, `7d5ea99a`. They share definition digest prefix `8340574642F7`. Run `20261122T102042989Z-mixed-talk-7d5ea99a` stores Grok output, a continue choice, Claude output, Pi output and a combined result. These small probes demonstrate the handoff. They leave simultaneous UI synchronization across three clients unverified.

### Repair, review and landing

- **Mini** · `20261210T091208195Z-traces-views-full-f8090c44` (definition digest prefix `CE7603509EDF`) completed 34 steps. Stage 3 routed fix → fix → pass. Review routed fix, final checks passed, and the second review returned `done_with_notes`. Read `grok-build-traces-wf/.pi/workflows/traces-views-full.workflow.ts`. Stored commits are `a249ba76`, `5f741526`, `0a4317f9` and `2f3e23e2`. The corresponding stage and review changes appear as `7117cad9`, `7330aa7d`, `2cf79e00`, `fdbc32b3` in Grok history.
- **Air** · `aa-cli/workflows/base-slice.workflow.ts` ran as `20261210T092556216Z-base-slice-292760ab` and `20261212T152424581Z-base-slice-2abf63ff`. Their definition digest prefixes are `FEECE6C1A857` and `9F3F950C98D8`, respectively. Both checked context, built, integrated, verified, reviewed, presented a diff and recorded a land choice. The landed commits are `e865072` and `6562dfc`. The latter's install step explicitly skipped rebuilding because no hub source or manifest changed.

### Ten slices from scout to live review

On December 15–16 (UTC run IDs `20261216T02…`–`T03…`) on sab-air, Astra (Codex GPT-6.3) coordinated ten `grok-build` pager slices under PIW. Sonnet scouts chose their own excerpts with Read, Grep, Glob and a Gortex lookup command. Fable builders submitted code with zero project tool calls. Sonnet integrators wired the modules. The Mini built them and ran targeted tests. A Claude live review drove the installed UI.

- **Scouts:** first pilot `20261216T021528502Z-scouts-8ec795e6`. Per-slice runs `scout-slice-*` from `20261216T022756…` to `20261216T023022…`. Runs `21c7ffc5` and `9779e812` failed only because the definition file changed while they were queued; they were restarted. Slice 9 submitted a bad path, received the validation error, corrected it and finished.
- **Builders:** `build-slice-*` runs, ten returns. Each receipt shows one workflow-tool lookup and one submission.
- **Integrators:** `integrate-slices-1d69b257`, `-8d2c3781`, `-bb7cec45`. The coordinator caught one wiring bug that tests missed: Pi workflows were launched through native ACPX.
- **Live review:** `20261216T030658544Z-live-review-f159c861` revised the `plan-review` demo with multiline notes and approved version 2. It found a dead `d` key and overlapping hint rows, fixed in `grok-build@8005f527`.
- **Landing:** `grok-build` commits `473c155f`–`b09691a9`. The release build was installed on both machines.

**What survived integration.** All 10 Fable files landed at their predetermined paths. At `grok-build@8005f527`, **5,108 of 5,167 generated lines (98.9%)** survived in order and **4/10 files** matched byte for byte (slices 1, 5, 6 and 10). All ten were still in use at `7ad3cd36` on December 16. Three additional files for the workbench, decisions and launch totaled **3,138 lines including tests**.

Budget for integration separately and check the operator's full task. Slice 9 retained 318 of 325 lines, yet the design form collected just a name and intent before handing a prompt to the composer. The [run ledger](../skills/parallel-slices/references/runs.md) records the batch. For the per-file counts, run IDs and comparison method, see the [Grok Build handoff](https://github.com/skchaudr/grok-build/blob/a3d4b57d34e921cc292b01bbb395f997d5cb5d1d/.handoffs/005-piw-fable-slices-2026-12-16.md#what-survived-integration).

Astra's own assessment of the scout gaps, verbatim:

> I overstated the problem. The scouts were more capable than I gave them credit for.
>
> - **Slices 2, 3, 9:** Scouts actually found and read the missing files. My hardcoded roots prevented them from submitting those excerpts.
> - **Slice 5:** Needed to follow Rust re-exports into neighboring crates.
> - **Slice 6:** Correctly identified a missing data contract that required integration work.
> - **Slices 7, 10:** Identified interfaces that hadn't been invented yet. Reasonable builder decisions.
> - **Slice 8:** My additions duplicated information the scout already supplied.
>
> **My recommendation:** Give scouts repository-level source access, Gortex, grep, and the ability to follow dependencies across crates. Let them select excerpts themselves.
>
> The biggest mistake was restricting what scouts could submit after they had already successfully discovered it.

**Let a scout submit what it can read. Treat its gaps as findings to route, not failures.** The stage guidance lives in the `piw-build` skill.

For an audit, use the relevant machine's `~/.pi/agent/workflows/state.sqlite` read-only. Join `runs` to `node_attempts` by `run_id`, inspect outputs via `output_hash = blobs.blob_hash`, and join `human_decisions` to `human_decision_resolutions` by `decision_id`. Native ACPX flow manifests live separately under `~/.acpx/flows/runs/`. Use the PIW server for live controls.

### The review that crashed itself

December 28, 2026, `grok-build`, `.pi/workflows/fork-round-3.workflow.ts`, run `20261229T005337686Z-fork-round-3-12d1a5e0`.

Rounds 1 and 2 of the Grok TUI upgrade were installed on both Macs without the main requests being finished or checked on screen, and when Sab asked for the leftovers, the agent mixed in `grok acpx` workflow features Sab had never asked for and made them part of round 3. Claude (Opus 5.6) then rewrote the round 3 workflow without checking its scope against Sab's own words, marked those features as must-pass, and told the reviewer to message a running step while forbidding it to start a workflow, so the reviewer messaged its own step and the review crashed. Claude had written no recovery for a crashed review and treated stopping as the safe outcome, so the run went to a gate that falsely said nobody had used the build, and after days of work a finished build with most of what Sab asked for still had not shipped.

## Proposed pilot

[Spec to preview](plans/2026-12-18-spec-to-preview.md) uses an approved HTML mockup as a browser test for a React implementation. Only the reference page has been exercised so far.

## Package the next capability

1. Name the skill and the outcome. Check existing skills and workflow discovery first. Choose the smallest row above. Read [Workflow Essentials](WORKFLOW_ESSENTIALS.md) for current runtime constraints.
2. Put required inputs, defaults, allowed sources, authority and the exact invocation in the skill. For a PIW skill, give one complete start example following [the operator guide](../skills/piw-run/SKILL.md). A step already inside a run fulfills its current request.
3. Encode each step's inputs, permitted tools, output check and failure branch. Use deterministic steps for lookup and routing. Bound retries. Stop on missing authority or uncertain effects. Bind human decisions to the proposed action.
4. Load the definition with the real loader. Exercise a realistic success, missing input, refusal and failed check as applicable. Verify the result in the user's client. Record any untested path.
5. Save a short precedent when the run changes what the next operator should do. Append slice metrics to the [ledger](../skills/parallel-slices/references/runs.md). Keep private payloads in their original store.

```text
Date / host / skill / definition revision / run ID
Closest precedent and what changed
Input scope / tools / limits / decision points
Returned / accepted / integrated / observed
Evidence path or commit / elapsed time / cost or quota
Failure or unresolved check / what to reuse next time
```
