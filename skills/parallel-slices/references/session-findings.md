# What the sessions show

Measured 2026-11-28 from the user's stored agent sessions.

## The three ways code got written

Eight long Claude Code sessions (the ones with the most commits), their 188 subagents, and one slice batch inside one of
them. Costs are at API list prices, not what was paid.

|                                              |        Lead session writes it | Tool-using subagents |                One slice batch (9 slices) |
| :------------------------------------------- | ----------------------------: | -------------------: | ----------------------------------------: |
| Code lines                                   |                         6,574 |               15,747 |                                     9,767 |
| Time                                         |             40.5 active hours |   9.6 subagent-hours | 28.3 minutes: 3.7 generating, 24.6 wiring |
| Code lines per hour                          |                           162 |                1,634 |                              about 20,700 |
| Cost                                         |                          $460 |                 $158 |          at most $1.53 for the generation |
| Cost per code line                           |                         $0.07 |                $0.01 |                              under $0.001 |
| Tool calls per 100 code lines                |                            66 |                   30 |                         0 for the writing |
| Context the writer carries                   | about 172,000 tokens (median) | built during its run |       4,000 to 17,000 tokens in per slice |
| Code commits with a failed check             |                      15 of 76 |              5 of 22 |                                   6 of 12 |
| Code commits followed by the user's pushback |                      28 of 76 |              4 of 22 |                                   1 of 12 |

- Of the lead sessions' $460, $357 is writing the conversation to the cache and reading it back; $103 is output.
- The same three steps in each: look, write, check. The lead looks again before every commit and carries everything into
  every call; a subagent looks once per job; the slices loop looks once per batch.
- Slices are cheap at the writing and dear at the join: 8 tool calls from first change to commit, against 1 for the
  lead's own edits.

## Limits

- The slice column is one timed batch and 12 commits, 9 of them in one session.
- What the lead spent preparing the batch (reading, contracts, review) is not in the 28.3 minutes or the $1.53. The whole
  session that held the batch cost $89.
- Lines are lines added in edits and writes, not lines that survived.
- The checks were run by whoever wrote or wired the code; no separate reviewer was counted.

## What the user asked for again and again

From the user's messages about slices across sessions, most of them since 2026-11-12, when this workflow started:

- **Propose it.** Work that could have been sliced was written by the lead or sent to tool-using subagents, and the user
  had to point at the option.
- **Review before sending.** Batches were sent without a review or a design pass with the user.
- **No extra process.** The user and the lead are enough to design and send; returns were never perfect and were not
  meant to be; once the reading is enough, write.
- **No guesses in prompts.** A prompt handled a terminal multiplexer the user does not run.
- **The model is the user's choice.** Do not swap it or argue it down on price.
- **The whole sequence:** research, review, create slices, provide context, send, land with review and integration
  tests, test the final outcome.
