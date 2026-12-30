# Slice run ledger

The baseline for every new run. Read it before writing prompts; append a row after every run.

See [workflow precedents](../../../docs/WORKFLOW_PRECEDENTS.md) for the November 25 seven-slice ACPX run, integration commits, later PIW runs and guidance on choosing a pattern.

For the PIW run, packet bytes measure the context sent to the builder and returned bytes measure the submitted UTF-8 source.

For standalone runs, sizes are in tokens unless otherwise marked. "In per slice" is the runner's dry-run count before 2026-11-21 and the billed count after. "Returned" is the text that came back, measured from the saved raw returns (bytes / 4); it does not include billed thinking. Before 2026-11-21 no run recorded its bill: those costs are the runner's dry-run estimates, which assumed 6k tokens out per slice and undercounted. The exact ceiling for all of them together is the OpenRouter key's November spend before 2026-11-22 UTC, **$6.95 across about 40 requests, so at most about $0.17 per slice**.

| Date (PST) | Repo · runner                                                                                              | Model                                    | Requests                                                   | In per slice              | Returned per slice                                        | Estimate        | Cost                                      | Outcome                                                                                                                                                                                                        |
| ---------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------- | ------------------------- | --------------------------------------------------------- | --------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-17 | pi-workflows · `task-scripts/piw-tui.py`                                                                   | `google/gemini-4-argon`                  | 12 + 1 follow-up                                           | about 4k                  | 0.7k–5.6k, median 2.7k; 96–720 lines, 4,220 total | $0.74           | not recorded                              | all whole; merged as the keyboard viewer                                                                                                                                                                       |
| 2026-11-19 | grok-build-acpx · `task-scripts/acpx-tui.py`                                                               | `google/gemini-4-argon`                  | 13 over three sends                                        | about 7k                  | 3.8k–20k, median 8.7k; 418–2,368 lines, 16,164 total | $0.67 and $0.15 | not recorded                              | all whole; integrated                                                                                                                                                                                          |
| 2026-11-19 | grok-build-acpx · `task-scripts/acpx-mode.py`                                                              | `google/gemini-4-argon`                  | 4                                                          | 11k–15k                   | 7.5k–22k, median 14.6k; 901–2,421 lines, 6,413 total | $0.33           | not recorded                              | all whole; integrated                                                                                                                                                                                          |
| 2026-11-20 | grok-build-acpx · `task-scripts/acpx-repair.py`                                                            | `google/gemini-4-argon`                  | 1 + 5 + 3 refire                                           | about 17k                 | 0.4k–9.7k, median 3.4k; 19–732 new lines as diffs, 2,478 total | $0.39 and $0.30 | not recorded                              | all whole; integrated                                                                                                                                                                                          |
| 2026-11-21 | grok-build-acpx · `task-scripts/piw-in-grok.py`                                                            | `google/gemini-4-neon`                   | 6 + 1 resend                                               | 110k–206k                 | 6.6k–26.5k, median 23.5k; 803–3,009 lines, 13,202 total, 3 files incomplete | $4.37           | **actual $8.83** ($1.47 per slice)        | 3 of 6 cut off at the 64k output cap; not integrated                                                                                                                                                           |
| 2026-11-25 | grok-build · `task-scripts/acpx-piw-slices` · `slices acp` | `gemini-4-neon` (ACP) | 7 | 17.9k–27.5k | 386–1,494 lines, 6,983 total; 87–174 s | none (quota) | Antigravity quota | all whole, 0 tool calls, seven at once; merged |
| 2026-11-27 | grok-build · `task-scripts/acpx-disclosure-slices.py` · `slices acp`                                       | `gemini-4-neon` medium (ACP)             | 1 pilot (first try killed by the lead at 163 s, mid-write) | 36.0k                     | 33.5k out incl. 21.9k thinking; 427 new lines | none (quota)    | Antigravity Google AI Pro quota           | old/new edit list, 6 edits all matched once; first patch-shaped return                                                                                                                                         |
| 2026-11-27 | grok-build · same tasks file, `run2`                                                                       | `gemini-4-neon` medium; gate packet high | 4 (timeouts 1000 s, 1500 s high)                           | 29.9k–47.4k               | 29.8k–70.9k out; 229–494 s; 648–1,080 new lines in the 3 edit lists, 2,383 total | none (quota)    | Antigravity Google AI Pro quota           | all whole, 0 tool calls; 30 edits matched once; 3 packets integrated by a Sonnet 5.5 tab after 3 fix rounds (8 missing test-literal fields, 2 test updates); installed                                         |
| 2026-12-02 | GDAD · `slices/v0-foundation.py` · `slices acp`                                                            | `gemini-4-neon` medium (ACP)             | 1 pilot + 20 (pilot resent by mistake)                     | 2.7k–6.4k                 | 1.6–25.3 KB returns (64–731 lines, 7,968 total); 31–128 s | none (quota)    | 5h quota about 12% used per batch reading | all whole, 0 tool calls; one file per slice, blind impl/test pairs; 166/166 tests passed on first integration, no fixes; integrated by the lead                                                                |. Removed from GDAD `main` the next day: the user had not accepted the work 
| 2026-12-04 | zed-delta · `slices/split-threads.py` · `slices acp` | `gemini-4-neon` (ACP) | 7 | 18.1k–23.2k | 11–186 new lines, 812 total; 30–132 s | none (quota) | Antigravity quota | all whole, 0 tool calls; merged |
| 2026-12-10 | verify screen wiring · PIW `base-slice` | `gemini-4-neon` | 1 | not measured | not measured; 170 s | none (quota) | not measured | 31 edits placed with no compile in between, then one build; merged |
| 2026-12-15 | [Grok ACPX](../../../docs/WORKFLOW_PRECEDENTS.md#ten-slices-from-scout-to-live-review) · PIW `build-slice` | `claude-fable-5-2`                       | 1 pilot + 9 more (2 smokes excluded)                       | 3,528–24,332 packet bytes | 4,910–37,616 bytes (155–1,227 lines)                      | subscription    | Claude Max usage unmeasured               | 0 project tool calls. 10/10 at planned paths, all in use at `7ad3cd36`. 5,108/5,167 lines (98.9%) retained, 4/10 files byte-identical. Three additional integration files totaled 3,138 lines including tests. |
| 2026-12-17 | grok-build · PIW `run-slices`, 4 runs | `claude-fable-5-2` | 14 | not measured | 158–1,755 lines, 9,553 total; 26–417 s | subscription | not measured | all 15 scouts said the files already existed and the workflow built anyway; 5 merged |
| 2026-12-22 | [Workflow hub](../examples/workflow-hub/README.md) · PIW `build-hub-slice` | `sonnet` | 9 | not measured | 10–1,237 new lines, 3,603 total | subscription | not measured | All 9 placed without a conflict; 97 lines (about 3%) replaced and 465 added at integration, which took 42 min and 13 rebuilds. Landed as grok-build `cdfa84be`, then two rounds of fixes. |
| 2026-12-24 | grok-build · PIW `hub-tui` | `claude-fable-5-2` | 4 + 12 repairs | not measured | 89–2,016 new lines, 11,079 total; 48–1,071 s | subscription | not measured | builders had no tools and ran one at a time; merged after live review found the real problems |
| 2026-12-28 | grok-build · PIW `fork-round-3` | `opus` 6, `gemini-4-neon` 7 | 13 (12 failed first on a rejected model name) | not measured | 10–3,121 new lines, 5,423 total | subscription and quota | not measured | the review step failed after 16 min, the gate waited 164 min and the run stopped there |

Those four working runners (`acpx-repair.py` imports `acpx-mode.py`) each carried a copy of one engine, from `~/.config/nvim/templates/parallel-slices-with-context.py`, with a 32 KB per-file context cap, `max_tokens` 32k–64k and no thinking setting. Because each copy could be edited, the 2026-11-21 runner dropped the cap. From 2026-11-21 the only engine is this skill's `scripts/slices.py`, and tasks files hold data only.

## Lines per call

New code in each saved return, measured 2026-12-29. For edit lists, only lines that differ from the text they replace count. A raw edit-list return is often several times longer, because it quotes the old code.

- 34 of 152 slices wrote 1,000 to 3,121 new lines in one call with no tools, in 10 of 14 batches. They wrote 56% of all the code.
- Largest by model: `gemini-4-argon` 2,421, `gemini-4-neon` 1,773 (3,009 in the 2026-11-21 batch, where 3 of 6 files were cut off), `claude-fable-5-2` 2,016, `sonnet` 1,237, `opus` 3,121.
- Record new lines per slice in every new row. Token counts alone hid the 2026-11-19 sizes, and 731 lines, the largest file in one batch of small files, was then taken for the limit.

## Where the time goes

Clock minutes per stage, from the run databases. When two stages ran at once, the time is split between them. Compiling inside a joining step counts as compiling where it could be measured; for 2026-12-15 and 2026-12-28 it could not.

| Batch | Scout and plan | Write | Join | Compile, test, land | Review and repair | Waiting for a person |
| :-- | --: | --: | --: | --: | --: | --: |
| 2026-12-08 go-to-room | 4.1 | 8.0 | 1.4 | 0.1 | 0 | 0 |
| 2026-12-10 verify wiring | 1.2 | 2.8 | 2.8 | 1.6 | 0.3 | 6.7 |
| 2026-12-12 verify workdir | 0.4 | 1.3 | 0.4 | 1.0 | 0.2 | 2.9 |
| 2026-12-15 Grok ACPX | 9.5 | 7.0 | 15.0 | not split | 0.9 | 0 |
| 2026-12-17 run-slices | 11.1 | 26.9 | 2.8 | 10.7 | 0 | 0 |
| 2026-12-22 workflow hub | 2.8 | 7.7 | 6.1 | 40.5 | 1.1 | 0 |
| 2026-12-22 message viewer | 0.8 | 0.7 | 1.1 | 15.3 | 1.5 | 0 |
| 2026-12-24 hub-tui, without a test step that hung for 588 min | 65.2 | 123.3 | 17.2 | 34.4 | 21.6 | 0 |
| 2026-12-28 fork-round-3 | not timed | 20.7 | 25.8 | 18.8 | 16.3 | 164.4 |

What cost the most:

- **Slices run one at a time.** On 2026-12-24, 16 scouts and 16 builds in series took 161 min; on 2026-12-17, 15 scouts and 14 builds took 44 min. On 2026-12-15 and 2026-12-22, building several at once halved the building time.
- **Compiling and testing** was 36 of the 42 joining minutes on the workflow hub.
- **Gates nobody saw.** One waited 164 min. Another waited 9 hours and was cancelled.
- **Runs that failed.** 26 of 137 since 2026-11-30, trials included, none because of code a builder wrote. A model name the agent rejected caused 15: `claude-opus-5-6` failed in a trial on 2026-12-24 and again on 2026-12-28.
- **Preparation is not logged.** Time spent designing slices and writing contracts appears nowhere, so its share is unknown.

## What went wrong on 2026-11-21

At least 8x the per-slice ceiling above. Each cause broke a rule in the skill:

- **New runner, no context cap.** A new copy of the engine replaced the working one and attached whole files; the 216 KB `server.ts` went into five of six prompts. Input was 933k tokens against at most 105k for any earlier batch.
- **Thinking left at the default.** Neon billed 24k–46k thinking tokens per slice as output, inside the same 64k `max_tokens` as the file, so three slices were cut off. A resend at `reasoning.effort: "low"` used 8k thinking and came back whole for $1.06 instead of $1.56.
- **Estimate guessed, never compared.** The dry run assumed 20k out per slice with no thinking and showed $4.37 without the earlier runs beside it. Actual output averaged 56k per slice.
- **Reviewer told not to look.** The review brief said "Do not suggest trimming context" and asked nothing about cost, so a 37-finding review said nothing about the largest problem.
- **Reviewed redesign skipped.** The reviewer said one slice should be dropped or its seam designed first; it was redesigned and sent without a second review.
- **Pilot dropped.** A one-slice pilot was recommended for three reasons. When the user challenged one, all three were dropped, and the two left standing (an unwired wire format, the 64k output cap) were the ones that failed.

## What went wrong on 2026-12-22

The builders' code held up; the steps around it did not. Details and line counts are in the [workflow hub run](../examples/workflow-hub/README.md).

- **Unreviewed design step.** The lead merged the scouts' answers and wrote the signatures by hand, between two workflows. Gaps there reached the builders.
- **Known gaps passed downstream.** Builders said what they could not see. The integrator was told to fix it instead of the builders getting it.
- **No limit on rebuilds.** 13 rebuilds of nearly 3 minutes each, for about 560 changed lines.
- **Reviewer without the program.** It could only read, passed the change in 67 seconds, and no step acted on its five notes.
