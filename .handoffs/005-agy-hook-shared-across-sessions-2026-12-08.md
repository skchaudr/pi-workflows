# Handoff 005: an agy step's hook also rules other agy chats in the same folder; the lazy-submit fix is in, the shared hook is open

2026-12-08 05:07 PST · written by Claude Code (Sonnet 5.5) on sab-air · follows 004 in `.handoffs/`

## Purpose

Record the failed agy run of 2026-12-08 and its two causes. Cause 1 is fixed. Cause 2 is open and is the subject of this handoff. The fix below is a proposal. Sab has not agreed to a design.

Paths without a prefix are relative to `/Users/sab-mini/repos/pi-workflows`. Line numbers are as of `4043de7`.

## Current state

| What | Where | State |
|---|---|---|
| Repo | `/Users/sab-mini/repos/pi-workflows` on sab-air | `main` at `4043de7` before this handoff, level with `origin/main` |
| Mini repo | same path on sab-mini | `4043de7`, `git status` clean |
| Workflow server | sab-air, pid 24306, started 03:43:09 PST, runs `src/server/server-entry.ts` from this checkout | `src/server/agy-step-gate.ts` was last written at 03:42:48, before the start |
| Source changes | none | this handoff changes no source file |
| Watcher chat | agy conversation `bf6670d3-4f16-4c96-8adc-185116eb3dc8`; pid 4126 (cwd `~/repos`) holds it now | Sab's chat. It issued a kill for its 1-minute watcher at 11:12:26Z. Leave it alone. |

## The incident

- Run `20261208T110922659Z-g-room-z-view-sheets-444e127c`, workflow `/Users/sab-mini/repos/aa-cli/workflows/g-room-z-view-sheets.workflow.ts` as of aa-cli `cccb2cd`.
- Step `build` (agent `agy`, `allowedTools: []`, `maxToolCalls: 2`) ran 11:10:37Z to 11:12:11Z. `scout` completed first.
- Error: `Workflow step "build" (requestId request-91fed70545cdd4b72511d6e46d7782278f248fc2f90b850ca12d448682e3d4e0) ended without a submission from agent agy after 2 reminders`.
- The stored `build` output is `null`.

Evidence. Read a copy of the database, not the live file.

| Source | Holds |
|---|---|
| `~/.pi/agent/workflows/state.sqlite`, table `step_activities`, node `build`, seq 114–189 | both sessions' hook decisions, mixed; the rows do not name the session |
| `~/.gemini/antigravity-cli/brain/bf6670d3-4f16-4c96-8adc-185116eb3dc8/.system_generated/logs/transcript_full.jsonl`, steps 460–475 | the watcher chat's side |
| `~/.gemini/pi-workflows-agy/brain/bd3c5110-ac3a-48d0-b001-44e51f59d152/.system_generated/logs/transcript_full.jsonl` | the step's own agy |
| `~/.pi/agent/workflows/server/acpx/<run id>/sessions/workflow-step-c8b958ca-*.json` | the step's ACP session |

## Cause 1: lazy MCP submit refused (fixed in `4043de7`)

- agy exposed the workflow MCP tool lazily. It called `call_mcp_tool(ServerName="workflow", ToolName="workflow", ...)`.
- The gate refused that call twice: 11:11:22.6Z (seq 129) and 11:11:53.7Z (seq 173). Reason: `call_mcp_tool is not available in this step`.
- `4043de7` makes `isWorkflowTool` accept `call_mcp_tool` when `ServerName` is `workflow` and `ToolName` is the workflow tool (`src/server/agy-step-gate.ts:188-197`).
- Test: `test/agy-step-gate.test.ts:68-73`. It also refuses `ServerName: "other"`. `npx vitest run test/agy-step-gate.test.ts`: 7 passed on 2026-12-08.

## Cause 2: the step's hook rules every agy session in the folder (OPEN)

How it works in code:

- `installAgyHook` writes `<cwd>/.agents/hooks.json` (`src/server/acpx-executor.ts:642-668`). It registers PreToolUse (matcher `*`) and Stop.
- The relay sends the token and the hook payload to the step (`src/server/acpx-agy-hook.ts:23-33`). The token comes from the step's folder, not from the caller.
- `hookCall` reads only `hookEventName` and `toolCall` (`src/server/acpx-executor.ts:377-400`). It does not check who asks.
- agy loads workspace hooks for every agy session open in that folder.

What happened. Sab's watcher chat ran in `~/repos/aa-cli` and checked the run each minute (11:11:03Z, 11:12:03Z).

| Time (UTC) | Chat transcript | Step database |
|---|---|---|
| 11:11:09–10 | chat's `run_command` denied by the step's hook | seq 124 `rejected run_command ./bin/aa wf runs \| grep …` |
| 11:11:21 | chat receives `Stop hook blocked termination: You stopped without submitting…` | seq 127 `push-back 1/2` |
| 11:11:30 | chat receives the same message | seq 132 `push-back 2/2` |
| 11:12:11 | chat's `run_command` denied: `the workflow step that decides tool calls could not be reached` | step ends |

So both push-backs went to the chat. The step's own agy got none of them: its transcript has no `Stop hook blocked termination` message. `MAX_STOP_PUSHBACKS = 2` (`src/server/agy-step-gate.ts:6`) counts per step, not per session (`:73-91`).

Effects:

1. Any agy session that ends a turn in the step folder spends the step's push-backs.
2. That session also receives the step's `requestId` and an order to submit.
3. Its tool calls are judged by the step's rules. An allowed one spends the step's `maxToolCalls` and enters `approved` (`src/server/agy-step-gate.ts:68-69`). This is from code. It did not happen in this run, because `build` allows no tools.
4. If the step cannot be reached, the relay denies every PreToolUse call, whoever asks (`src/server/acpx-agy-hook.ts:66-68`).
5. Status rows from both sessions mix in `step_activities`.

Effect on the step: it loses its in-turn push-backs. It does **not** fail at its first turn without a submission. The executor still sends 2 reminder turns (`src/server/acpx-executor.ts:286-292`, `MAX_SUBMISSION_REMINDERS = 2` in `src/server/recovery.ts:6`). It fails when those turns also end without a submission.

Lost work: a step that fails this way stores `null` as output. The model's text stays in `step_activities` and in the step's agy transcript (table above). No workflow node can use it. A fresh restart starts from the original input and does not copy old steps (`docs/WORKFLOWS.md:375-376`, under "Terminal recovery and fresh restarts").

### Workaround until fixed

- Run agy workflow steps in a separate worktree (for example `~/repos/aa-cli-b2`), or keep agy chats out of the step folder.
- Do not run a watcher as agy turns in that folder. Use `piw` or a shell loop in a Rex tab.

## Probe (live, 2026-12-08 05:01 PST)

Files: `/private/tmp/claude-501/s/356716747128/scratchpad/agy-pid-probe/` (scratch; a reboot can clear it). This session read the files. It did not run the probe again.

- Setup: `ws/.agents/hooks.json` ran `hook.py` for PreToolUse (`*`) and Stop. The script logged its process chain, stdin payload and env, then printed `{}`. One `agy -p` turn asked agy to read `notes.txt`.
- The hook's parent process is agy itself: `Python:52047 <- agy:51691 <- zsh`. No shell sits between.
- The payload carries `conversationId`. The env has `ANTIGRAVITY_CONVERSATION_ID`.
  - PreToolUse keys: `artifactDirectoryPath, conversationId, cwd, hookEventName, lastUserInput, modelName, rootConversationId, stepIdx, toolCall, transcriptPath, workspacePaths`.
  - Stop keys: `artifactDirectoryPath, continuationActive, conversationId, cwd, error, executionNum, fullyIdle, hookEventName, lastUserInput, modelName, rootConversationId, terminationReason, transcriptPath, workspacePaths`.
- `{}` on PreToolUse is a **deny**. `run.out`: "the file-read tool call was denied by a pre-tool hook".
- Doc gap: `docs/AGY_HARNESS.md:58-75` lists the PreToolUse payload without `conversationId`, and still says "not run yet". Update it with the fix.

## Built but not seen working

- `4043de7`: unit test only. The database shows no workflow node started after 11:12:30Z on 2026-12-08, so no live agy step has submitted through `call_mcp_tool`.

## Proposed fix (not built)

The hook relays an identity with each `ask`. The gate rules only for the step's own agy. Two routes:

| Route | Identity | What is proven | What is not |
|---|---|---|---|
| pid | relay sends `process.ppid`; executor compares with `agentPids`, filled by `onSpawned` (`src/server/acpx-executor.ts:217, 314-322`) | probe: hook parent is agy | the probe ran `agy -p`, not `agy acp`. Not shown: that in ACP mode the hook's parent pid equals the `onSpawned` pid |
| conversation | relay payload's `conversationId`; executor compares with the ACP session id | the ACP session id `bd3c5110-…` equals the agy conversation id (session file, agy log `Created conversation bd3c5110-…`) | not shown: that the hook payload in ACP mode carries that id |

- agy starts a new process for each turn. This run had pids 43233, 52007 and 54962 (logs in `~/.gemini/pi-workflows-agy/log/`), all on one conversation. A pid check must use the current set.
- For any other session: answer `{"decision": "allow"}` to PreToolUse (not `{}`, which denies) and `{}` to Stop. Count no push-back and spend no tool call.
- Also decide what the relay does for another session when the step is unreachable (effect 4). The step cannot answer then, so the relay needs the identity itself.
- Files: `src/server/acpx-agy-hook.ts`, `src/server/agy-step-gate.ts`, `src/server/acpx-executor.ts`.

Open questions:

1. Does the hook payload's `conversationId` in ACP mode equal the ACP session id? Likely from the row above, not observed. A step's subagent would have another `conversationId`; `rootConversationId` may be the field to compare. Not tested.
2. In a normal (non-strict) agy chat, does a hook `allow` defer to the chat's own permission rules? The 2026-11-29 probe showed that a hook `allow` does not skip strict mode (`docs/AGY_HARNESS.md`, "Hook probe result"). A normal chat was not tested.

Idea, **not agreed with Sab**: when reminders run out, take the step's last text as a candidate output and run it through the step's `validate`, so finished work is not lost.

## Ahead

1. **Resume point:** run one real agy ACP step with a hook that logs `process.ppid`, `conversationId` and `rootConversationId`. Compare them with the `onSpawned` pid and the ACP session id. Start at `installAgyHook`, `src/server/acpx-executor.ts:642`. This spends a model call.
2. Agree the identity route and open question 2 with Sab.
3. Build the fix with tests. Add the `docs/WORKFLOWS.md` section that `AGENTS.md` requires for engine features. Update `docs/AGY_HARNESS.md`.
4. Run the checks in `AGENTS.md`, including one live low-cost model run. This also proves `4043de7` live.

Work from handoff 004 was not reviewed here.

## Related, outside this repo

- The piw viewer in Sab's fork pager panicked on this run (reported; panic log not seen). It is **not** an upstream grok bug: `crates/codegen/xai-grok-pager/src/piw/mirror.rs:1428` in `~/repos/grok-build` is fork code from `f52a8905`, and `upstream/main` has no such file. It slices `text[i..]` byte by byte, and the workflow file has `…` at bytes 2581–2584 (line 63). Grok on the Mini is handling the fix (Sab, 2026-12-08); do not duplicate it. It did not affect the run.
- The aa-cli build prompt at `cccb2cd` had a "submit blocked" exit plus "Do not invent APIs" (line 115), and agy took that exit. aa-cli `87b806c` removed the exit and `27fedb2` added a gortex context step. Commit subjects checked, diffs not read. Not a pi-workflows issue.

## Where the brief for this handoff differed from the evidence

- "If the step's agy then ends a turn without submitting, the step fails": it gets 2 reminder turns first.
- "The model's text survives only in `step_activities`": the step's agy transcript also holds the run (found by `requestId`).
- pid route "proven by the probe": proven for `agy -p` only.
- Probe machine "Mac mini": the probe files are on sab-air (a MacBook Air). The incident database, transcripts and server are there too.
- `installAgyHook` is at lines 642–668, not 638–665.
