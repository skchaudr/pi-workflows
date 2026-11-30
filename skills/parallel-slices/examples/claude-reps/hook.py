#!/usr/bin/env python3
"""Probe hook for Claude steps: PreToolUse and Stop, configured in <checkout>/.claude/settings.local.json.

    hook.py <state dir> <allowed tools, comma-separated> <max calls>

Logs every payload to <state dir>/hook-calls.jsonl. PreToolUse: refuses a tool outside the list, or
any call past <max calls>, with a reason the model reads; lets the rest through. Stop: sends the
model back once with a reason, then lets it stop.
"""
import json, os, sys

state, allowed, cap = sys.argv[1], set(sys.argv[2].split(",")), int(sys.argv[3])
payload = json.load(sys.stdin)
os.makedirs(state, exist_ok=True)
with open(os.path.join(state, "hook-calls.jsonl"), "a") as f:
    f.write(json.dumps(payload) + "\n")

count_file = os.path.join(state, "count")
count = int(open(count_file).read()) if os.path.exists(count_file) else 0
event = payload.get("hook_event_name")

if event == "PreToolUse":
    tool = payload.get("tool_name", "")
    if tool.startswith("mcp__workflow__") or (tool == "ToolSearch" and "workflow" in json.dumps(payload.get("tool_input"))):
        print("{}")
    elif tool not in allowed:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
              "permissionDecisionReason": f"Refused by the workflow step: {tool} is not available here. "
              f"Available: {', '.join(sorted(allowed))}. {cap - count} tool calls left."}}))
    elif count >= cap:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
              "permissionDecisionReason": f"Refused by the workflow step: the limit of {cap} tool calls is reached. "
              "Submit your result now with the workflow tool and say what is unfinished."}}))
    else:
        open(count_file, "w").write(str(count + 1))
        print("{}")
elif event == "Stop":
    pushed = os.path.join(state, "pushed")
    if os.path.exists(pushed):
        print("{}")
    else:
        open(pushed, "w").write("1")
        print(json.dumps({"decision": "block", "reason": "Not finished: before you stop, say in one line how many tool calls you made."}))
else:
    print("{}")
