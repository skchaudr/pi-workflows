# Task-generating slices

A task-generating slice returns a task packet, not code: the prompt a later code-generating slice receives. A writer model produces it from an objective, the coordinator's picks and source excerpts. Scouts are tool-using agents that answer narrow questions about the repository so the writer gets facts it could not see in its excerpts. The worked example is [`examples/agent-turn-colour/`](../examples/agent-turn-colour/README.md).

## Start zero-tool

Write the packet first with a zero-tool writer: instructions, examples of good packets, and excerpts. A zero-tool Sonnet writer once produced a task close to the one finally used, and the zero-tool Flash writer in the worked example got everything right except two facts that were not in its prompt. Review that packet and write down each gap as a fact the writer could not see. Those gaps, and nothing else, are the scouts' questions.

The failure this replaces: on 2026-11-29 four scouts were sent at the whole problem with wide questions and no limit, and made 313 tool calls to rediscover what the zero-tool writer already had. The price was acceptable; the engineering was not.

## Scout questions

- One question per scout, answerable from the repository: "which pairs of these fields have the same colour within one shipped theme", not "how does theming work".
- Name where to look (file, struct, function) when you know it.
- Do not paste the operator's whole request. It pulls every scout toward the whole problem.
- Do not tell the scout its citations will be checked or ask it to verify its own work; it spends calls re-reading. Check citations afterwards with a script.
- Ask for a fixed answer shape with exact quoted lines and their line numbers, so a script can check each one against the checkout.
- Allow a partial answer: when the scout runs out of calls it submits what it has and lists what is unfinished.
- Ask for a debrief in the output: each call made and why, what it skipped, anything it found that was not asked for, and what it would cut next time. The debrief is where redundancy, scope creep and unexpected capabilities show up.

## Running scouts

Scouts run as pi-workflows agent steps, never from a raw `acpx` command or shell script. Before launching, check all three; do not launch if one fails:

1. **It is a workflow step** with `allowedTools`, `timeoutMs` and a validated `expectedOutput`, so the run has a record.
2. **Something enforces a tool-call limit.** On `agy` the step's hook decides every call before it runs and counts it (`maxToolCalls`); refusals tell the model why and how many calls are left. See [the agent step docs](../../../docs/WORKFLOWS.md) and [`AGY_HARNESS.md`](../../../docs/AGY_HARNESS.md).
3. **The run is visible live** in a tab the operator can watch, with every allowed and refused call shown as it happens. Never redirect agent output to a file or pipe it through `tail`.

Prefer commands to many reads: `run_command(rg)` lets one search answer what dozens of file reads would. List only read-only commands; a prefix allows any arguments.

## After the scouts

1. Check every quoted line against the checkout with a script; drop mismatches.
2. Give the writer its earlier input plus the checked answers. Show the operator the dry-rendered prompt before the send.
3. Compare the new packet with the zero-tool one on the gaps the scouts were for.
4. Record the run in [the ledger](runs.md): calls per scout, time, quota share, and what the debriefs showed.
