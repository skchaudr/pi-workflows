# Review of packet 1 (`claude-hook-gate.packet.md`) against the source and the objective

Checked on 2026-11-30 against `main` after `d69d818`, by reading the files the packet names. Nothing was compiled or run.

## Line ranges (fixed in the packet)

The writer was shown `src/server/acpx-executor.ts` as a complete file with no line numbers, so its executor ranges are its own count.

| Range in the packet | What it should cover | Result |
| :--- | :--- | :--- |
| `acpx-executor.ts#L39-49` | script path constants | right (41-44) |
| `#L117-133` | `HARNESS` | right (123-133) |
| `#L173-213` | `runAgentStep` | right |
| `#L215-400` | `AcpxStep`: `drive`, `runTurn`, `decideCall`, `hookCall` | right (`hookCall` ends 400) |
| `#L534-569` | said: `installAgyHook`, `shellQuote` | wrong: those are at 642-672. 534-569 is the teardown, where `removeHook` runs. Kept for that, and `#L642-672` added |
| `test/acpx-executor.test.ts#L208-269` | said: `makeRequest` | wrong start: `makeRequest` begins at 183. Now `#L183-269` |
| `schema.ts#L24-130`, `acpx-agy-hook.ts#L1-61` (of 72), `agy-step-gate.ts#L1-105` (of 285), tests `#L731-919` | | in bounds, and the named items sit inside them |

## Gaps against the objective (all three now written into the packet; the operator ruled the gate must learn Claude's tools)

1. **The gate does not handle Claude's tools, and the packet says it needs no change.** Coordinator pick 3 and the packet say `AgyStepGate` serves both harnesses unmodified. In `src/server/agy-step-gate.ts` the read-only command list works only for the tool `run_command` with argument `CommandLine`, and entries written `run_command(...)`. Claude's tool is `Bash` with argument `command`, and entries like `Bash(...)`. A `Bash` call would be refused as "not available in this step", and the objective's "read-only command list" cannot hold for Claude. Paths work for `Read` and `Grep` (`file_path`, `path`). Fixing it means changing the gate, which the packet forbids, and its `L1-105` range would need to become the whole file. This is a design call about pick 3.
2. **`docs/WORKFLOWS.md` is not in the packet.** Lines 332 and 337 say `maxToolCalls` is "required on agy and refused on claude". `AGENTS.md` requires a doc section for new engine features.
3. **A second test file will break and is not owned.** `test/agent-routing.test.ts` lines 77-86 assert that `claude` with `maxToolCalls` is refused.

## Covered as asked

Settings entry in `.claude/settings.local.json` with `PreToolUse` and `Stop`; Claude's own output formats; push-backs at most twice; `maxToolCalls` accepted for `claude`; merge with existing keys; byte-for-byte restore, and removal of the file and folder when the step created them; invalid JSON refused without touching the file; allowlist kept in the session; permission backstop only for agy.

## Resolution

The packet now owns `agy-step-gate.ts` (whole file in context), gives the gate a per-harness tool vocabulary (`Bash`/`command` for Claude), translates `Bash(<prefix>)` entries to `Bash(<prefix>:*)` for the session, and owns `docs/WORKFLOWS.md` and `test/agent-routing.test.ts`. `objective.md` pick 3 says the same. Not yet verified: that Claude reads `Bash(rg)` as the exact command `rg`; the packet requires one live Haiku check. The rendered `writer-tasks_out/_prompts` still hold the old objective; re-render before the next writer run.
