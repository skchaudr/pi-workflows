# Run failures

What went wrong in slice runs, and why. The runs themselves are in the [ledger](runs.md).

## 2026-11-21

The code shipped: 13,122 of 13,206 lines landed the same day. The send cost far more than it needed to.

At least 8x the per-slice ceiling in the [ledger](runs.md). Each cause broke a rule in the skill:

- **New runner, no context cap.** A new copy of the engine replaced the working one and attached whole files; the 216 KB `server.ts` went into five of six prompts. Input was 933k tokens against at most 105k for any earlier batch.
- **Thinking left at the default.** Neon billed 24k–46k thinking tokens per slice as output, inside the same 64k `max_tokens` as the file, so three returns hit the cap. A resend at `reasoning.effort: "low"` used 8k thinking and came back whole for $1.06 instead of $1.56.
- **Estimate guessed, never compared.** The dry run assumed 20k out per slice with no thinking and showed $4.37 without the earlier runs beside it. Actual output averaged 56k per slice.
- **Reviewer told not to look.** The review brief said "Do not suggest trimming context" and asked nothing about cost, so a 37-finding review said nothing about the largest problem.
- **Reviewed redesign skipped.** The reviewer said one slice should be dropped or its seam designed first; it was redesigned and sent without a second review.
- **Pilot dropped.** A one-slice pilot was recommended for three reasons. When the user challenged one, all three were dropped, and the two left standing (an unwired wire format, the 64k output cap) were the ones that failed.

## 2026-12-22

The builders' code held up; the steps around it did not. Details and line counts are in the [workflow hub run](../examples/workflow-hub/README.md).

- **Unreviewed design step.** The lead merged the scouts' answers and wrote the signatures by hand, between two workflows. Gaps there reached the builders.
- **Known gaps passed downstream.** Builders said what they could not see. The integrator was told to fix it instead of the builders getting it.
- **No limit on rebuilds.** 13 rebuilds of nearly 3 minutes each, for about 560 changed lines.
- **Reviewer without the program.** It could only read, passed the change in 67 seconds, and no step acted on its five notes.

## By stage

In process order, not ranked. Do not judge a stage by elapsed time: the run databases hold start and stop times, but not whether the user was doing something else or chose that pace.

| Stage                | Holds up                                                                                     | Leaks                                                                                                                                 | Not recorded                          |
| -------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Agree                |                                                                                              | 20 GDAD slices came off `main` because the user had not accepted the work. The 2026-11-17 contracts left out reverse focus and Space. | what was agreed before each batch     |
| Scout                | 15 of 15 right about existing files on 2026-12-17                                            | Nothing acted on it: 14 builds ran anyway, 5 merged                                                                                   | how often a scout was wrong           |
| Contract and context | every batch measured under 50k tokens a slice came back whole                                | at 110k–206k with default thinking, 3 of 6 files were cut off                                                                         | which context each builder needed     |
| Build                | 52 of 52 receipts whole, 0 tool calls (2026-11-25 to 2026-12-04)                             | 12 of 16 builds on 2026-12-24 were repairs                                                                                            | why each repair was needed            |
| Join                 | 98.9% of builder lines kept on 2026-12-15, about 97% on 2026-12-22                           | 7 of 11 integrations also did another stage's job; the workflow hub took 13 rebuilds                                                  | joining in most November batches      |
| Automated checks     | 166 of 166 first time on 2026-12-02                                                          | two 2026-12-24 rounds blocked by 5 outdated tests and 1 flaky one, with no real catch                                                 | how often a check caught a real bug   |
| Review and use       | found the bugs the checks missed                                                             | the workflow hub landed, then did not open at startup                                                                                 | problems noticed but not written down |
| Land and last        | 86% of lines landed 2026-11-17 to 2026-12-22 still on `main` on 2026-12-28, leaving out GDAD | GDAD: 7,968 lines removed                                                                                                             | whether the user liked what stayed    |

Of 137 runs since 2026-11-30, trials included, 26 failed, none because of code a builder wrote. A model name the agent rejected caused 15: `claude-opus-5-6` failed in a trial on 2026-12-24 and again on 2026-12-28.
