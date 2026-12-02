#!/usr/bin/env python3
"""Rep 7 hook: PreToolUse returns ask for Write and Bash, nothing for the rest; logs every payload."""
import json, os, sys
state = sys.argv[1]; p = json.load(sys.stdin); os.makedirs(state, exist_ok=True)
open(os.path.join(state, "hook-calls.jsonl"), "a").write(json.dumps(p) + "\n")
if p.get("hook_event_name") == "PreToolUse" and p.get("tool_name") in ("Write", "Bash"):
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask",
        "permissionDecisionReason": "Rep 7 hook asks before this call."}}))
else:
    print("{}")
