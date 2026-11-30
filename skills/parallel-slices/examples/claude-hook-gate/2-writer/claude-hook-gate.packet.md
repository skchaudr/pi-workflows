SLICE_ID: claude-hook-gate

SOURCE_RANGES:
piw:src/workflows/schema.ts#L24-130
piw:src/server/acpx-executor.ts#L39-49
piw:src/server/acpx-executor.ts#L117-133
piw:src/server/acpx-executor.ts#L173-213
piw:src/server/acpx-executor.ts#L215-400
piw:src/server/acpx-executor.ts#L534-569
piw:src/server/acpx-executor.ts#L642-672
piw:src/server/acpx-agy-hook.ts#L1-61
piw:src/server/agy-step-gate.ts#L1-285
piw:test/acpx-executor.test.ts#L183-269
piw:test/acpx-executor.test.ts#L731-919
piw:test/agy-step-gate.test.ts#L1-106
piw:test/agent-routing.test.ts#L66-95
piw:docs/WORKFLOWS.md#L312-340

SPEC:
Ownership:
- `src/workflows/schema.ts`: `TOOL_CALL_COUNTING_AGENTS` constant and its doc comment.
- `src/server/acpx-executor.ts`: `CLAUDE_HOOK_SCRIPT_PATH` constant, `HARNESS` entry for `claude`, `AcpxStepExecutor.runAgentStep`, `AcpxStep.drive`, `AcpxStep.runTurn`, `AcpxStep.hookCall`, and new helper `installClaudeHook`.
- `src/server/acpx-claude-hook.ts`: new standalone command hook script for Claude steps.
- `test/acpx-executor.test.ts`: `makeRequest` helper fixture, existing `claude` routing tests, replacement of `gives claude no gate and writes no hook` and the negative `maxToolCalls` test, and new tests in `describe("AcpxStepExecutor on claude")`.
- `src/server/agy-step-gate.ts`: one gate class still serves both harnesses (coordinator pick 3), but it takes a tool vocabulary per harness (see "The gate's tool vocabulary"). agy's behavior and wording stay exactly as they are.
- `test/agy-step-gate.test.ts`: the existing tests stay and must pass unchanged; add Claude-vocabulary tests.
- `test/agent-routing.test.ts`: lines 77-86 assert that `claude` with `maxToolCalls` is refused; change them to accept it and to require it.
- `docs/WORKFLOWS.md`: the agent-step paragraph (lines 312-340) says `maxToolCalls` is "refused on claude, whose allowed tools run without asking", and the rejected-at-load list says `maxToolCalls` on any other step; rewrite both for `claude` and describe the settings-file hook.
- Do NOT edit `src/server/acpx-agy-hook.ts`.
- Do NOT edit `src/server/acpx-submission-channel.ts` or `src/server/acpx-submit-mcp.ts`.
- Bypass-permissions behavior is out of scope (coordinator pick 5).

Goal:
A pi-workflows agent step on `claude` today puts its `allowedTools` into the session and lets Claude run them without asking. A call outside the list fails with an unhelpful "User refused permission" carrying no count or reason, the step cannot cap calls (`maxToolCalls` is refused for `claude`), and Claude can stop without submitting. Make a `claude` step use the hook gate through Claude's own command hooks: decide calls before execution with reasons and call counts, enforce `maxToolCalls`, push back on stops without submissions up to twice, and restore local settings cleanly.

Acceptance: a `claude` step whose model calls a tool outside its list gets the refusal with its reason and the calls left as the tool result and keeps working; the call after `maxToolCalls` is refused with that reason; a stop without a submission gets at most two push-backs; after the step `.claude/settings.local.json` is byte-for-byte what it was before (or absent if it was absent).

The Claude Hook Contract:
1. Settings Entry:
   - Written to `<step cwd>/.claude/settings.local.json`.
   - Command handler object: `{ type: "command", command: argv.map(shellQuote).join(" "), timeout: 10 }`.
   - Hook event structure:
     - `PreToolUse`: `[{ matcher: "*", hooks: [handler] }]`
     - `Stop`: `[{ hooks: [handler] }]`
   - Settings JSON payload: `{ hooks: { PreToolUse: [...], Stop: [...] } }`, merged with any pre-existing keys.

2. Stdin Payload:
   - Stdin is JSON containing `hook_event_name` (snake_case, unlike agy's camelCase `hookEventName`).
   - For `PreToolUse`: payload has `tool_name` (string), `tool_input` (Record<string, unknown>), and `tool_use_id`.
   - For `Stop`: payload has `stop_hook_active`, `last_assistant_message`, `background_tasks`, `session_crons`.

3. Stdout Output (side by side with agy):
   - PreToolUse allow:
     - agy: `{"decision": "allow"}`
     - claude: `{}` (empty object allows call through to Claude's own check and session allowlist)
   - PreToolUse refuse with reason:
     - agy: `{"decision": "deny", "reason": "<reason>"}`
     - claude: `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "<reason>"}}`
   - Stop push-back (keep working):
     - agy: `{"decision": "continue", "reason": "<reason>"}`
     - claude: `{"decision": "block", "reason": "<reason>"}`
   - Stop let-stop (submission accepted or push-backs exhausted):
     - agy: `{}`
     - claude: `{}`
   - Channel socket unreachable fallback:
     - agy: `{"decision": "deny", "reason": "Refused: the workflow step that decides tool calls could not be reached. Submit what you have with the workflow tool."}` if PreToolUse, else `{}`
     - claude: `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "Refused: the workflow step that decides tool calls could not be reached. Submit what you have with the workflow tool."}}` if PreToolUse, else `{}`

The Settings-File Lifecycle (`.claude/settings.local.json`):
- Path: `<cwd>/.claude/settings.local.json`. Directory: `<cwd>/.claude`.
- When absent:
  - `createdDir = !fs.existsSync(dir)`. Ensure directory exists with `mkdir(dir, { recursive: true })`.
  - Write formatted settings with `{ hooks: ... }`.
  - On teardown: remove `<cwd>/.claude/settings.local.json`. If `createdDir` is true, remove `<cwd>/.claude` directory (`rmdir`).
- When present and valid JSON:
  - Read existing contents as utf8 string: `originalContent = await fs.promises.readFile(file, "utf8")`.
  - Parse `existing = JSON.parse(originalContent)`.
  - Merge: preserve all existing top-level keys. If `existing.hooks` exists, merge `PreToolUse` and `Stop` arrays (appending the step hook handler or matcher).
  - Write updated JSON.
  - On teardown: restore file byte-for-byte by writing `originalContent` back: `await fs.promises.writeFile(file, originalContent)`.
- When present but invalid JSON:
  - Throw an error immediately during setup. Do not overwrite or corrupt the user's file.
- When already holds hooks:
  - Merged alongside user's existing hooks; `originalContent` restoration guarantees byte-for-byte rollback on teardown.

The gate's tool vocabulary (agy and Claude name tools differently; today the gate knows only agy's, so a `Bash` call would be refused as "not available in this step" and the read-only command list could never apply to Claude):

| | agy | claude |
| :--- | :--- | :--- |
| command tool | `run_command` | `Bash` |
| command argument | `CommandLine` | `command` |
| working-directory argument | `Cwd` | none; Bash runs in the step's folder |
| allowlist entry for a command prefix | `run_command(<prefix>)` | `Bash(<prefix>)` |
| path-bearing arguments | `Path`, `AbsolutePath`, `SearchPath`, `Cwd` | `file_path`, `path`, `notebook_path` (the existing key pattern `(path|file|dir|directory|cwd)$` already matches them) |

- Add a vocabulary parameter to the `AgyStepGate` constructor, defaulting to agy's, holding the command tool name, the command argument, the working-directory argument and the entry pattern. `problemWith`, `available`, `describeCall` and the entry parsing in the constructor use it; the literals `run_command` and `CommandLine` appear nowhere else in the gate. Refusal and push-back wording is unchanged except that it names the harness's own command tool.
- Session rule translation, `claude` only: the session still gets `allowedTools` (pick 4). Claude reads the rule `Bash(rg)` as exactly the command `rg`, so the step passes each `Bash(<prefix>)` entry to the session as `Bash(<prefix>:*)`; otherwise Claude's own check refuses `rg -n foo` after the hook allowed it. Make this a small pure function with unit tests. It rests on how Claude matches rules and needs one live check before it is trusted: a Haiku step with `Bash(rg)` allowed runs `rg -n x <file>`. Say in the packet's acceptance that this check is required.

Representation Guidance:
- In `src/workflows/schema.ts`:
  - Add `"claude"` to `TOOL_CALL_COUNTING_AGENTS`: `export const TOOL_CALL_COUNTING_AGENTS: readonly HarnessControlledAgent[] = ["claude", "agy"];`.
  - Update comment above `TOOL_CALL_COUNTING_AGENTS` to document that Claude enforces call limits through command hooks.
- In `src/server/acpx-executor.ts`:
  - Add `const CLAUDE_HOOK_SCRIPT_PATH = scriptPath("acpx-claude-hook");`.
  - In `HARNESS.claude`: change `decidesEachCall: false` to `decidesEachCall: true`.
  - In `AcpxStep.drive`:
    - When `this.harness.calls !== undefined`: branch on `this.options.agent`. If `"claude"`, verify `CLAUDE_HOOK_SCRIPT_PATH !== undefined` and call `installClaudeHook(this.options.cwd, [process.execPath, CLAUDE_HOOK_SCRIPT_PATH, channel.socketPath])`. If `"agy"`, call `installAgyHook`.
    - In `ensureSession`: Coordinator pick 4 requires keeping the allowlist in the session for `claude`:
      `sessionOptions: this.options.agent === "claude" || this.harness.calls === undefined ? { allowedTools: this.harness.tools } : undefined`.
  - In `AcpxStep.runTurn`:
    - `onPermissionRequest`: only agy uses the ACP permission handler backstop. Pass `onPermissionRequest: this.decideCall` only when `this.options.agent === "agy" && this.harness.calls !== undefined`.
  - In `AcpxStep.hookCall`:
    - Detect Claude payloads (`hook.hook_event_name !== undefined` or `this.options.agent === "claude"`).
    - For Claude `PreToolUse`: extract `tool_name` and `tool_input`. Call `gate.preToolUse(tool_name, tool_input)`. If allow, return `{ ok: true, text: "{}" }`. If refuse, return `{ ok: true, text: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: decision.reason } }) }`.
    - For Claude `Stop`: call `gate.stop(this.accepted !== undefined, this.request.contract.requestId)`. If `continueTurn`, return `{ ok: true, text: JSON.stringify({ decision: "block", reason: decision.reason }) }`. If not, return `{ ok: true, text: "{}" }`.
  - In `src/server/acpx-executor.ts` `runAgentStep`: construct the gate with Claude's vocabulary for `claude` and agy's for `agy`.
  - Implement `installClaudeHook(cwd: string, argv: string[])`:
    - Implements the lifecycle detailed above, returning an async cleanup function.
- In `src/server/acpx-claude-hook.ts`:
  - Follow `acpx-agy-hook.ts`: read stdin, read token from socket dir, send payload over socket to `ask()`, write answer.
  - Implement the fallback when `ask()` returns `undefined`: if `payload.hook_event_name === "PreToolUse"`, write `hookSpecificOutput` deny JSON; otherwise write `"{}\n"`.

Tests:
- In `test/agy-step-gate.test.ts`, a Claude-vocabulary group: `Bash` with `command: "rg -n x src"` is allowed under `Bash(rg)`; `git push` is refused with a reason naming the allowed prefixes; `rg x | head` is refused when `head` is not listed; a redirect and a command substitution are refused; `Bash` is refused when only `Read` is listed, and the reason names `Bash`, not `run_command`; `Read` with a `file_path` outside the folder is refused; `Grep` with a `path` inside is allowed; the call limit counts `Bash` and `Read` calls together. The existing agy tests are not edited.
- The session-rule translation: `Bash(rg)` becomes `Bash(rg:*)`, `Read` and `mcp__workflow__workflow` pass through unchanged, and an entry already ending in `:*` is not doubled.
- In `test/acpx-executor.test.ts`:
  - In `makeRequest()` helper: add `maxToolCalls: 10` to `contract` so default tests for `claude` satisfy schema validation.
  - Update existing test `refuses agy without maxToolCalls and claude with it, starting nothing`:
    Rename and update to assert that both `agy` and `claude` steps throw `sets agent ... without maxToolCalls` when `maxToolCalls` is omitted.
  - Remove/replace `it("gives claude no gate and writes no hook")`.
  - Add test block `describe("AcpxStepExecutor on claude")`:
    - Decides each call through Claude hook: allows listed tools (`{}`), refuses unlisted tools or commands outside allowed prefixes with `hookSpecificOutput` (`permissionDecision: "deny"` and reason), refuses calls exceeding `maxToolCalls`, pushes back stops without submission with `{"decision": "block", "reason": ...}`, and lets stop through after submission.
    - Verifies `runtime().sessions[0]?.sessionOptions` retains `allowedTools` including `mcp__workflow__workflow`.
    - Lifecycle clean: absent `.claude/settings.local.json` and created `.claude` folder are completely removed after the step.
    - Lifecycle restore: existing `.claude/settings.local.json` with user settings (e.g. custom permissions or other hooks) is restored byte-for-byte to its original text.
    - Preserves user hooks: existing user hooks in settings run alongside the step's hook during execution.
    - Refuses to run if `.claude/settings.local.json` contains malformed JSON without modifying the file.

RANGE_NOTES:
piw:src/workflows/schema.ts#L24-130: covers TOOL_CALL_COUNTING_AGENTS and assertValidAgentRouting to require maxToolCalls for claude.
piw:src/server/acpx-executor.ts#L39-49: covers scriptPath and script constants as anchor for CLAUDE_HOOK_SCRIPT_PATH.
piw:src/server/acpx-executor.ts#L117-133: covers HARNESS and Harness type to set decidesEachCall: true for claude.
piw:src/server/acpx-executor.ts#L173-213: covers AcpxStepExecutor.runAgentStep to route maxToolCalls and instantiate gate for claude.
piw:src/server/acpx-executor.ts#L215-400: covers AcpxStep methods drive, runTurn, and hookCall to install hook, preserve sessionOptions, and format Claude hook output.
piw:src/server/acpx-executor.ts#L534-569: covers AcpxStep teardown (`close`, where `removeHook` runs).
piw:src/server/acpx-executor.ts#L642-672: covers installAgyHook and shellQuote as anchor and implementation reference for installClaudeHook.
piw:src/server/acpx-agy-hook.ts#L1-61: complete standalone hook script as structural template for src/server/acpx-claude-hook.ts.
piw:src/server/agy-step-gate.ts#L1-285: the whole gate: constructor, preToolUse, stop, problemWith, commandProblem, available, describeCall and callPaths, which hold the agy-only tool names to generalise.
piw:test/agy-step-gate.test.ts#L1-106: the existing gate tests, which stay unchanged, as the pattern for the Claude-vocabulary group.
piw:test/agent-routing.test.ts#L66-95: the routing tests that assert claude refuses maxToolCalls.
piw:docs/WORKFLOWS.md#L312-340: the agent-step documentation that says claude refuses maxToolCalls.
piw:test/acpx-executor.test.ts#L183-269: covers makeRequest helper and base Claude executor tests that require maxToolCalls.
piw:test/acpx-executor.test.ts#L731-919: covers existing agy hook test patterns and the negative claude gate assertions to update.

QUESTIONS:
none

REMAINING_SLICES:
claude-bypass-permissions: owns bypassPermissions mode handling in src/server/acpx-executor.ts and mode assertion tests; depends on claude-hook-gate.
