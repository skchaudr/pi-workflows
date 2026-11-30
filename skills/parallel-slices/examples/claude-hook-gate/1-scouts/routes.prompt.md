<!-- step routes: agent agy, model gemini-3.8-flash, allowedTools ["read_file","view_file","grep_search","list_dir","find_by_name","run_command(rg)","run_command(wc)"], maxToolCalls 12 -->

You are answering one factual question about the code in the current folder: claude-agent-acp 0.76.0 (claude-agent-acp/dist/, compiled JavaScript) and the Claude agent SDK typings it uses (claude-agent-sdk/sdk.d.ts).

Question: how can an ACP client make the Claude session that claude-agent-acp opens run a command hook on PreToolUse and on Stop, without changing anything in the user's home folder?

List every route the code supports, for example settings files in the session's working folder, options the client passes when it creates the session, or anything else you find. For each route give the cited lines that show it, and say which settings sources the session loads.

How to work:
- Prefer one `rg -n` search over many file reads; the .js and .d.ts files are large.
- Quote each cited line exactly as it appears in the file, with its line number.
- When you have the answer, or the calls run out, submit what you have and list what you could not finish in `unfinished`.
- Fill in `debrief`: each tool call you made, why, and what it returned (including searches that found nothing), anything you found that was not asked for, and what you would cut next time. A later scout reads this to avoid repeating your dead ends.

Workflow context for this run:
- This workflow scope has no editable settings.
This step permits only these tools: ["read_file","view_file","grep_search","list_dir","find_by_name","run_command(rg)","run_command(wc)"]. Matching workflow submit/update calls remain allowed. Other tool calls are blocked before execution.
This step allows at most 12 tool calls, the workflow tool not counted. A call past that number, to a tool not listed, or on a path outside the working folder is rejected before it runs. A rejected call comes back with the reason and the number of calls left: read it, carry on with what is allowed, and submit what you have when the calls run out.

---
Workflow step contract (workflow: claude-hook-gate-scouts, step: routes, attempt: b4b23bbe-2e55-4a7c-9cb7-4964ea53c76a)

While this step is active, you may publish non-completing updates with:
{"action": "update", "requestId": "request-9712feea595c884c7ce120a8318a3e24294aac03b759f3399ae8cc128ef63c95", "update": {"type": "...", "key": "...", "data": {...}}}
This step is your work now. Nothing else will start it, so do not sleep or poll for another step.
Complete this step by calling the `workflow` tool exactly once with:
{"action": "submit", "requestId": "request-9712feea595c884c7ce120a8318a3e24294aac03b759f3399ae8cc128ef63c95", "output": <your result>}
Expected output: { "routes": [{ "route": "short name", "how": "what the client does", "facts": [{ "path": "path inside this folder", "line": 123, "text": "the exact line" }] }], "settingSources": { "value": "what the session loads", "facts": [{ "path": "path inside this folder", "line": 123, "text": "the exact line" }] }, "unfinished": ["what you could not check"], "debrief": { "calls": [{ "call": "what you ran", "why": "reason", "result": "what it returned, or nothing found" }], "noticed": ["found but not asked for"], "cut": ["what you would skip next time"] } }
The step is complete only after the workflow tool accepts the output.
If the tool reports a validation error, correct the output and call it again.

The `workflow` tool named above is served by the MCP server "workflow". Your client may list it as workflow__workflow or mcp__workflow__workflow; call that tool, not any built-in tool with a similar name.
