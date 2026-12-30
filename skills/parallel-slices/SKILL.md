---
name: parallel-slices
description: Plan, dispatch, integrate, and refine parallel text-only code generation with focused context and explicit file interfaces. Use when the user wants a batch of independent code-generation slices, or to repeat or improve a previous slice-generation run. Also propose it yourself, before writing the code or dispatching tool-using agents, when the work ahead is new files of a few hundred lines or more whose interfaces you can already state. Workers return text, not autonomous tool-using agents.
compatibility: Requires an authorized model endpoint and a task-local dispatch script for generation; no particular model or Pi extension is required.
---

# Parallel slices

You coordinate: prepare contracts, send independent text-only requests, then review and integrate the returned files. The generation model does not browse, run commands, or edit the repository. This is a working method, not a built-in executable workflow. Do not invent a `workflow start` call for it. Loaded inside an active workflow step, complete that step within its contract; do not start a nested workflow or acquire additional authority.

For a new design, compare the [viewer, ACPX, GDAD and gated workflow runs](../../docs/WORKFLOW_PRECEDENTS.md) before choosing a runner. Use the ledger below for sizing. **Proven routes (do not re-test):** Neon slices run concurrently through `slices acp`; Claude slices run concurrently over ACPX as separate parallel PIW runs (`build-slice`, 10 runs; `build-hub-slice`, 9 runs, 4 at a time).

## When to reach for it

Propose slices before you start writing, or before you brief a subagent, when the work is mostly new files whose public names, inputs and outputs you can write down now. The user should not have to ask; in past sessions the most repeated complaint about this workflow is that nobody proposed it and the work went to the lead's own edits or to tool-using subagents.

| Who writes the code                | Code lines per hour |              Cost per code line |
| :--------------------------------- | ------------------: | ------------------------------: |
| The lead session, in its own edits |                 162 |                           $0.07 |
| Tool-using subagents               |               1,634 |                           $0.01 |
| One slice batch, wiring included   |        about 20,700 | under $0.001 for the generation |

Measured on eight long Claude Code sessions and one nine-slice batch; [what the sessions show](references/session-findings.md) has the sources and the limits of these numbers. The lead pays for its whole conversation on every call, so its own edits are the dearest way to produce a new file.

Stay with hand edits for wiring, registration and fixes of some tens of lines, and for work already nearly done. Where the line falls between the two is a judgement; say which you chose and why in one line.

## Small and large slices

A slice comes in one of two sizes. Name which one each slice is when you propose the batch; they cost differently and fail differently.

|            | Small slice: edit list                                                                                        | Large slice: code generation                                                                                                                                                                                                        |
| :--------- | :------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Returns    | old/new pairs against existing files; each old block copied verbatim from current source                      | one whole new file, from a few hundred lines to about 3,000                                                                                                                                                                         |
| Use it for | a change spread over many sites in existing code that one contract can describe                               | a new module, component or test file whose public surface you can write down now                                                                                                                                                    |
| Input      | large next to the output: every region it edits goes in verbatim                                              | small: the interfaces it calls, not the code around them                                                                                                                                                                            |
| Ledger     | 2026-11-27: 6 edits, then 30, every old block matched once; 30k–47k tokens in; 3 fix rounds while integrating | 2026-11-19: files of up to 2,421 lines, integrated; 2026-12-24 (Fable): up to 2,016 new lines in one call; 2026-12-02 (GDAD): 20 small files, 166/166 tests passed, removed the next day because the user had not accepted the work |
| Main risk  | an old block that no longer matches, or matches twice, because the source moved after the excerpt was cut     | the output cap: on 2026-11-21 thinking shared the 64k cap with the file and 3 of 6 returns hit it                                                                                                                                   |

- Cut a small slice's excerpts from the source as it is at send time, and send it after any slice whose edits it overlaps has been applied.
- One call can own a file of 1,000 to 3,000 lines: 34 of the 152 slices measured through 2026-12-28 did ([lines per call](references/runs.md#lines-per-call)). Do not split a file only because it is long. Thinking shares the output cap with the file, so check the cap. Pilot anything past about 3,100 new lines, the largest on record.
- One batch can mix both: large slices write the new files, small slices adapt the existing call sites to them, and the coordinator does the few-line wiring.

## Keep it light

- You and the user design the slices. Do not hand the design to another agent that has to read the context again.
- Review the prompts before dispatch. Re-review only prompts changed beyond wording. Do not add extra rounds or reviewers without approval.
- A return is a draft; no batch has ever come back perfect. A defect in a return is integration work or a follow-up slice, not a reason to hold the batch.
- A prompt carries only what the user's code and setup need. An edge case you know from elsewhere is a guess (one prompt handled tmux, which the user does not run); leave it out or ask.
- When the reading is enough to write the contracts, stop reading and write them.

## Cost rules

Every cheap run followed these. Breaking one is the user's decision, raised before any send with the cost beside the baseline's.

1. **Baseline first.** Read [the run ledger](references/runs.md) before writing prompts. The most recent successful run with a comparable task is the baseline: its runner, input and output per slice, and cost.
2. **One engine per route.** Send with `scripts/slices.py` in this skill's folder: `slices acp` through acpx and agy, or `slices send` to OpenRouter (see [Dispatch](#dispatch)). Write a tasks file that holds only `REPOS`, `TASKS` and optionally `SYSTEM`. Do not copy, patch or replace the engine. If it lacks something, change the engine itself in the pi-workflows repository, in its own commit, and tell the user. Claude slices do not use it to send: see [Claude slices in parallel](#claude-slices-in-parallel-piw-over-acpx).
3. **Excerpts, not whole files.** The engine refuses any context entry over 32 KB. Cut a large file to the lines the slice calls with `path#Lstart-end` and summarize the rest in the prompt. Past input was 4k–17k tokens per slice. Above twice the baseline's largest slice, get the user's OK.
4. **Set thinking explicitly.** `--effort` is required. Use `low` for a model that bills reasoning as output unless the user chose otherwise; thinking shares `--max-tokens` with the returned file.
5. **Estimate from real returns.** `--expect-out` is the ledger's returned size for comparable slices plus a thinking allowance. Rates come live from OpenRouter's model list and the engine prints them with the time; pass `--rates IN,OUT` only to override them or for another endpoint.
6. **Compare before sending.** `--baseline` is the ledger's cost per slice. Show the user the dry run's per-slice multiples and batch total, and name the causes of any multiple above 2x: price, input, thinking, output size. The engine refuses to send above 2x; pass `--accept-multiple` only with the number the user approved.
7. **Pilot when the setup changes.** If the model, runner, context policy or thinking level differs from the baseline, send one slice first. Read its usage (tokens in, out, reasoning, cost, finish reason) before sending the rest.
8. **Record the bill.** Save each return's provider usage as `<id>.usage.json`. After review, add the run to the first table in the ledger, and its sizes and cost to the second, with three times in the Outcome cell: minutes preparing (first read to send), generating (send to last return) and wiring (last return to seen working). Preparation has never been measured, and it is the part of the cost the ledger cannot show yet. A run on a subscription (`slices acp` through `agy`) has no dollar bill: its cost is the share of the weekly and five-hour limits it used. `slices acp` reads both limits before each slice and after it and saves them in the usage file; `slices quota --run <output dir>` gives the whole run's share, which goes in the Cost column. What went wrong goes in [run failures](references/run-failures.md), never in the ledger. Slices sent together share one window, so a single slice's figure includes its neighbours' use. For agy work outside the runner, save `slices quota --json` before it and run `slices quota --since <that file>` after.

A risk you list stays in your recommendation until it is refuted on its own merits. When the user challenges one reason, answer that one; the others stand unless you show they are wrong.

## Start the task

1. Read the goal, repository instructions, existing code, the ledger, and the baseline run's returns. When the repository and task are clear, derive a narrow scope; do not ask the user to restate it.
2. Establish the absolute repository path, base branch, allowed edits and checks, and any commit, push, pull-request, merge, release, or deployment authority. Absent authority means no permission. A generation request alone does not authorize integration or publication.
3. Keep the user's exact provider, endpoint, and model choice. If none is given, prepare the slices and ask once before paid dispatch. Do not change the model to save money; show the cost and let the user choose. Reuse authorization already given for the same work; do not ask once per slice.
4. State the sequence: prepare → review → dry run → pilot if the setup changed → dispatch → integrate and validate. Say which stages the user authorized. Preparing this skill or a plan is not permission to launch a batch.

## Design the slices

- Split by ownership boundaries, not a target count. A slice returns a whole new file or an edit list against existing files (see [Small and large slices](#small-and-large-slices)).
- Several slices may edit the same file as long as their old blocks do not overlap. Two slices that need to change the same lines become one slice. The coordinator applies every edit list in one pass and checks that each old block matches exactly once before applying it.
- The coordinator keeps the few-line wiring: registering a module, adding one action to a list, one call site. Sending a slice for a three-line change costs more in prompt than the change itself.
- Write each assignment with [the slice template](references/slice-template.md): exact public names, signatures, imports, shared types, behavior, edge cases, tests and return format.
- Define each shared interface once and paste the same text into every dependent prompt. A slice written against an interface not yet built or wired (for example a wire format the server does not emit yet) waits until that interface exists.
- Check every excerpt against current source: derives, visibility, module paths, optional fields, available packages.
- Resolve cross-slice changes before sending, such as new keys in both help and the keyboard audit.

## Review before dispatch

Before dispatch, have an independent reviewer check the prompts in a tab the user can watch using [the review brief](references/review-brief.md) as written. Add facts and paths to it. Keep every required check. Fix the must-fix findings. When the reviewer recommends dropping, merging or redesigning a slice, bring that to the user. Re-review any prompt you change beyond a wording fix.

## Dispatch

```bash
slices send TASKS.py --model <id> --effort low --expect-out <tokens> --baseline <usd> --dry-run
```

`slices` is `python3 <skill>/scripts/slices.py`; use that path on a machine without the shim. Read-only, never send or write: `slices show TASKS.py <same flags>` (cost screen), `slices runs`, `slices status <run>` (per slice, from a tasks file, its `_out` dir or an index from `runs`), `slices ledger`, `slices quota` (agy's limits left; opens agy's usage panel, sends no prompt).

Drop `--dry-run` to send. The engine prints the cost screen (each context entry's bytes, tokens in, estimate, multiple of the baseline) and counts down 30 s before the first request; read it and stop it with Ctrl-C if the numbers are off. Add `--only <ids>` for a pilot, retry or follow-up slice. The engine sends each slice as one completion request with no tools (Omit tools and tool execution entirely), prints the endpoint and model but never the key, retries transient errors a bounded number of times, stages returns in `<tasks>_out/` with the raw text and `<id>.usage.json`, prints one line per return with its cost and running total, plus a waiting line every 20 seconds, treats empty, cut-off and incomplete returns as failures, and exits nonzero if any slice failed. It never executes generated output. Send only context permitted for that service and no secrets. Match `SYSTEM` to the return format. A timed-out request may still be billed.

### Through acpx (`slices acp`)

The user prefers acpx where it is available: it runs on the agy subscription, so there is no per-token bill and no OpenRouter key. Use `slices acp` unless the user names another route or the model must be an OpenRouter one. It uses the same tasks file as `slices send`.

```bash
slices acp TASKS.py --dry-run                      # render packets under <tasks>_out/_packets, send nothing
slices acp TASKS.py --only <id>                    # pilot one slice
slices acp TASKS.py [--only a,b] [--rex]           # send; --rex gives each slice its own named Rex pane
```

- Defaults: `--model gemini-4-neon`, `--thought-level medium`, `--agent 'agy acp --sandbox'`, `--timeout 360`. `--model` and `--thought-level` are verified against what the agent reports; a mismatch exits 1 instead of running on another model.
- Each slice is one `acpx exec` from its own empty scratch directory, with one prompt and no retries.
- Any tool call, `fs/*` or `terminal/*` event rejects the slice and exits 1. A slice that used a tool is not a return.
- Returns land in `<tasks>_out/_returns/<id>.{md,events.jsonl,usage.json}`, and the parsed files in `<tasks>_out/<repo label>/`. Nothing is written into the repository.
- It has no cost screen, baseline multiple or countdown. Its cost is a share of agy's limits: `slices quota --run <output dir>`. It writes no line to `slices runs`; read a run with `slices status <output dir>`.
- [The ACP runbook](references/acp-neon-runbook.md) shows a full run end to end. Its task file and paths are one past run's (the seven `acpx-piw-slices`), not a template.

**Smoke run.** When the user asks for a smoke test of acpx, they mean exercising the path, not testing against it: send a few tiny slices whose only job is to prove the route works. [`examples/acpx-smoke/tasks.py`](examples/acpx-smoke/tasks.py) has three: no context, one excerpt, one shared interface pasted in the prompt. Dry-run it, send it (a smoke run is a pilot, so it needs the same authorization as any send), then read each `_returns/<id>.usage.json` and confirm the return parsed, the model and thought level matched, and no tool call was rejected. Do not integrate its files; they are throwaways. Adapt the example's slices to the thing the user wants exercised, and keep them to one tiny file each.

### Claude slices in parallel (PIW over ACPX)

Already proven—do not re-test or debate whether parallel Claude ACPX slices work. Launch separate concurrent PIW runs of a single-slice workflow (precedents: `build-slice`, 10 runs on 2026-12-15 in [precedents](../../docs/WORKFLOW_PRECEDENTS.md#ten-slices-from-scout-to-live-review); `build-hub-slice`, 9 runs, 4 at a time on 2026-12-22 in [workflow-hub](examples/workflow-hub/README.md)).

- Never shell out to `claude -p` in an `action()` node for concurrency; launch independent PIW child runs instead.
- For large or multi-file Claude slices, use `expectedOutput: assistantMessage()` so ACPX streams plain text and continues past `max_tokens`, and validate/save the `=== FILE: ... ===` blocks in a follow-up `action` step using `slices.py`'s parser (since `assistantMessage()` cannot combine with `validate`).
- Pin exact model IDs (e.g., `claude-opus-5-6`) rather than floating aliases like `opus`. If `acpx`'s adapter embeds an older Claude CLI that rejects a newer model ID, point `CLAUDE_CODE_EXECUTABLE` at the installed Claude binary instead of switching to a floating alias.

Read every dry-run prompt in `<tasks>_out/_prompts/`, not just the sizes. Run the engine in a named tab the user can watch (for example a Rex tab), tell them its name, and leave it open. Do not pipe its output through anything that holds it until exit.

## Review and integrate

1. Account for every slice: returned, failed, cut off, or skipped. "Returned" means text arrived, not that it compiles.
2. Check public interfaces, reuse of existing types, dependency rules and requested tests. Repair small mechanical problems yourself; send a focused correction only when it helps. Do not regenerate accepted files because another slice failed.
3. Integrate through one coordinator: register modules, connect state and events, adapt real call sites. This is where the time goes: in the one timed batch, 3.7 minutes generated 9,767 lines and 24.6 minutes wired them, and half of the commits that wired slice code hit a failed check first. When a hand repair would cost about what a better slice costs, send the better slice.
4. Run the repository's real format, compile, lint and test commands, with the new modules registered so their tests compile.
5. Validate behavior in the running product. For a keyboard UI check Tab **and Shift+Tab**, focus-specific keys, both directions, wrap or clamp, empty states, Enter and Esc, modifiers, modal priority and global shortcuts. Report what was not exercised.
6. Turn a real gap into a narrow follow-up slice with updated contracts and dispatch only that slice within existing authorization; ask if it changes model, spending or scope.

[The piw run lessons](references/piw-lessons.md) show why compile success and interaction success are separate.

## Task-generating slices

A slice can return a task packet for a later code slice instead of code. Start with a zero-tool writer, and add tool-using scouts only for the facts its packet measurably lacked, run as workflow steps with an enforced call limit: [task-generating slices](references/task-slices.md).

## Finish

Report what was generated and integrated, checks actually run, blockers, artifact paths, and the actual cost from the usage files with its multiple against the baseline. Add the run to the ledger. Do not claim live verification from compilation, or integration from staged files. On cancellation stop further dispatch, keep what was received, and name any requests still in flight.
