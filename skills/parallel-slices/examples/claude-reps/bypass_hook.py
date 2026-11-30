#!/usr/bin/env python3
"""Rep 4 hook: does a PreToolUse deny or ask hold in bypassPermissions mode?
Bash -> deny with a reason; Write -> ask; anything else -> no decision. Logs to <state>/hook-calls.jsonl."""
import json, os, sys
state = sys.argv[1]; payload = json.load(sys.stdin); os.makedirs(state, exist_ok=True)
open(os.path.join(state, "hook-calls.jsonl"), "a").write(json.dumps(payload) + "\n")
tool = payload.get("tool_name", "")
out = lambda d, r: print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": d, "permissionDecisionReason": r}}))
if payload.get("hook_event_name") != "PreToolUse": print("{}")
elif tool == "Bash": out("deny", "Refused by the bypass probe hook: shell commands are blocked here.")
elif tool == "Write": out("ask", "The bypass probe hook asks before any file write.")
else: print("{}")
