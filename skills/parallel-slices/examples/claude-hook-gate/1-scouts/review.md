# Lead review of the scout answers (run 20261130T014858764Z)

Every quoted line matches the source (74 of 74, `run-summary.md`). Claims beyond the quotes, checked by reading the source:

| Claim | Verdict |
| :--- | :--- |
| A Claude session loads settings from `user`, `project` and `local` (`acp-agent.js:6033`) | Confirmed. So the operator's own `~/.claude` hooks run inside every Claude workflow step today. |
| A client can pass settings per session as `_meta.claudeCode.options.settings`, a path or an inline object (`sdk.d.ts:2026`, `settings?: string \| Settings`) | Confirmed; `...userProvidedOptions` is spread after `settingSources` (`acp-agent.js:6035`), so the client can also replace `settingSources`. Inline settings with command hooks need no file written in the checkout. |
| A client can pass hooks as `_meta.claudeCode.options.hooks` | Wrong over ACP: the SDK's `hooks` option takes JavaScript callbacks (`HookCallbackMatcher.hooks: HookCallback[]`, `sdk.d.ts:866`), which JSON cannot carry. |
| PreToolUse `deny` with `permissionDecisionReason` refuses a call with a reason; `ask` asks, and a headless session refuses instead | Confirmed from the typings (`sdk.d.ts:2540`, `:2553`). |
| A PreToolUse deny still applies in `bypassPermissions` mode | Inference, not stated: the typings say hook denies "resolve before canUseTool runs" (`sdk.d.ts:4771`). Whether `ask` forces a prompt under bypass is not answered (the scout listed it as unfinished). Needs one live test for the browser hook. |
| Stop: `{"decision": "block", "reason": ...}` keeps the model going with the reason | Confirmed from the typings (`SyncHookJSONOutput`). |

What the debriefs show:
- Both scouts used the full 12 calls and hit the cap once; neither needed a push-back.
- routes spent calls 6, 8 and 9 on lookups it says it would cut; shapes spent six calls reading `sdk.d.ts` in pieces after finding the line numbers with `rg`, and one on `rg --files`.
- routes found, unasked, that claude-agent-acp adds its own PreToolUse and Stop hooks when the client supports file-change reports.
- routes nested its objects as JSON text inside strings; the step accepted that because `expectedOutput` is a description, not a schema.
