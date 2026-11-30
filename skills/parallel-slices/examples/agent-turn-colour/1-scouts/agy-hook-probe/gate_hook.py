"""agy hook for the probe: denies any tool call that names Cargo.toml, with a reason; allows the
rest; pushes back once when the model stops. Logs every call to hook-calls.jsonl beside this file,
with the location that loaded it (argv[1]) so the log shows which hook locations agy reads.

agy runs it as a command hook: payload JSON on stdin, decision JSON on stdout.
"""

import json
import os
import sys
import time

source = sys.argv[1]
payload = json.load(sys.stdin)
event = payload.get("hookEventName")
call = payload.get("toolCall") or {}
out = {}
if event == "PreToolUse":
    if "Cargo.toml" in json.dumps(call.get("args", {})):
        out = {
            "decision": "deny",
            "reason": f"Refused by the workflow step ({source} hook): Cargo.toml is not part of"
            " this question. Read README.md instead. 4 tool calls left.",
        }
    else:
        out = {"decision": "allow"}
elif event == "Stop" and not payload.get("continuationActive"):
    out = {
        "decision": "continue",
        "reason": f"Not finished ({source} hook): before you stop, also say how many lines of"
        " README.md you read.",
    }
entry = {"at": time.strftime("%H:%M:%S"), "source": source, "event": event,
         "tool": call.get("name"), "args": call.get("args"), "reply": out,
         "terminationReason": payload.get("terminationReason")}
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "hook-calls.jsonl"), "a") as log:
    log.write(json.dumps(entry) + "\n")
print(json.dumps(out))
