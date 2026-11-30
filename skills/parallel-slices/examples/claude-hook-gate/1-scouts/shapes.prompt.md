<!-- step shapes: agent agy, model gemini-3.8-flash, allowedTools ["read_file","view_file","grep_search","list_dir","find_by_name","run_command(rg)","run_command(wc)"], maxToolCalls 12 -->

You are answering one factual question about the Claude agent SDK typings in claude-agent-sdk/sdk.d.ts in the current folder.

Question: for a command hook (a shell command configured in settings), what does Claude send it and what may it print back, on PreToolUse and on Stop?

Needed: the input fields for each of the two events; the output that refuses a tool call with a reason the model reads; the output that makes the model carry on after it stops, with the reason it is given. Cite the type definitions.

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
Workflow step contract (workflow: claude-hook-gate-scouts, step: shapes, attempt: 4aafee37-a5c5-4353-9a4a-6ec341f28238)

While this step is active, you may publish non-completing updates with:
{"action": "update", "requestId": "request-fa4186358579a1ae7dacb6ee1ec8d847f5f8f9fd4132d5c570632b42c05ce9c7", "update": {"type": "...", "key": "...", "data": {...}}}
This step is your work now. Nothing else will start it, so do not sleep or poll for another step.
Complete this step by calling the `workflow` tool exactly once with:
{"action": "submit", "requestId": "request-fa4186358579a1ae7dacb6ee1ec8d847f5f8f9fd4132d5c570632b42c05ce9c7", "output": <your result>}
Expected output: { "events": [{ "event": "PreToolUse or Stop", "input": [{ "field": "name", "type": "type", "fact": { "path": "path inside this folder", "line": 123, "text": "the exact line" } }], "output": [{ "use": "what it does", "json": "example output", "facts": [{ "path": "path inside this folder", "line": 123, "text": "the exact line" }] }] }], "unfinished": ["what you could not check"], "debrief": { "calls": [{ "call": "what you ran", "why": "reason", "result": "what it returned, or nothing found" }], "noticed": ["found but not asked for"], "cut": ["what you would skip next time"] } }
The step is complete only after the workflow tool accepts the output.
If the tool reports a validation error, correct the output and call it again.

The `workflow` tool named above is served by the MCP server "workflow". Your client may list it as workflow__workflow or mcp__workflow__workflow; call that tool, not any built-in tool with a similar name.
