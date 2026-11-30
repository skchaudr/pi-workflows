"""One-prompt probe of agy's tool permissions over ACP, before agy runs as a workflow step.

Starts `agy acp --sandbox --app-data-dir pi-workflows-agy` (settings in ~/.gemini/pi-workflows-agy/),
sends one prompt, prints every event as it arrives, denies every permission request and counts it
(with PROBE_ALLOW_READS=1 it allows reads inside the checkout),
and cancels the turn after MAX_TOOL_CALLS tool calls or TIMEOUT_S seconds. Writes the full event
log to probe.events.jsonl and a summary to probe.summary.json beside this file.

Usage: python3 -I probe.py <cwd> <prompt file>
       python3 -I probe.py <cwd> --no-prompt   (opens the session and sets the model only; free)
"""

import json
import os
import select
import subprocess
import sys
import time

MAX_TOOL_CALLS = 6
TIMEOUT_S = 180
# PROBE_OUT puts the event log and summary in another folder (the hook probe uses its own).
HERE = os.environ.get("PROBE_OUT") or os.path.dirname(os.path.abspath(__file__))

cwd, prompt_path = sys.argv[1], sys.argv[2]
prompt = None if prompt_path == "--no-prompt" else open(prompt_path).read()
log = open(os.path.join(HERE, "probe.events.jsonl"), "w")
agent = subprocess.Popen(
    ["agy", "acp", "--sandbox", "--app-data-dir", "pi-workflows-agy"],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
)
summary = {"tool_calls": [], "permission_requests": [], "stop": None, "cancelled": None}
next_id = 0


def send(msg):
    agent.stdin.write(json.dumps(msg) + "\n")
    agent.stdin.flush()


def request(method, params):
    global next_id
    next_id += 1
    send({"jsonrpc": "2.0", "id": next_id, "method": method, "params": params})
    return next_id


def show(tag, text):
    print(f"{time.strftime('%H:%M:%S')} {tag:<10} {text}", flush=True)


def handle(msg):
    """Print one incoming message; deny permission requests; count tool calls."""
    log.write(json.dumps(msg) + "\n")
    log.flush()
    method = msg.get("method")
    if method == "session/request_permission":
        call = msg["params"].get("toolCall", {})
        summary["permission_requests"].append(call.get("title"))
        # PROBE_ALLOW_READS=1: allow a read whose every location is inside the checkout; deny the rest.
        paths = [loc.get("path", "") for loc in call.get("locations") or []]
        inside = paths and all(os.path.realpath(p).startswith(os.path.realpath(cwd) + os.sep) for p in paths)
        allow = os.environ.get("PROBE_ALLOW_READS") == "1" and call.get("kind") == "read" and inside
        show("PERMISSION", f"{'allowed' if allow else 'denied'}: {call.get('title')}")
        wanted = "allow_once" if allow else "reject"
        choice = next((o for o in msg["params"].get("options", []) if o.get("kind", "").startswith(wanted)), None)
        outcome = {"outcome": "selected", "optionId": choice["optionId"]} if choice else {"outcome": "cancelled"}
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {"outcome": outcome}})
    elif method == "session/update":
        update = msg["params"]["update"]
        kind = update.get("sessionUpdate")
        if kind == "tool_call":
            summary["tool_calls"].append(update.get("title"))
            show("TOOL", f"#{len(summary['tool_calls'])} {update.get('title')}")
        elif kind == "tool_call_update" and update.get("status") in ("completed", "failed"):
            show("RESULT", f"{update.get('status')} {update.get('title') or ''}")
        elif kind == "agent_message_chunk":
            show("TEXT", update.get("content", {}).get("text", "").replace("\n", " ")[:200])
    elif "id" in msg and "method" in msg:
        send({"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": "not supported"}})


def wait_for(id_, deadline):
    while time.time() < deadline:
        ready, _, _ = select.select([agent.stdout], [], [], 1)
        if not ready:
            continue
        line = agent.stdout.readline()
        if not line:
            raise SystemExit("agy exited")
        msg = json.loads(line)
        if msg.get("id") == id_ and "method" not in msg:
            return msg
        handle(msg)
        if id_ is not None and len(summary["tool_calls"]) >= MAX_TOOL_CALLS and summary["cancelled"] is None:
            summary["cancelled"] = f"tool-call cap {MAX_TOOL_CALLS}"
            show("CAP", "cancelling the turn")
            send({"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": session}})
    return None


wait_for(request("initialize", {"protocolVersion": 1, "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False}}), time.time() + 30)
session = wait_for(request("session/new", {"cwd": cwd, "mcpServers": []}), time.time() + 60)["result"]["sessionId"]
for option, value in (("model", "gemini-3.8-flash"), ("thought_level", "low")):
    reply = wait_for(request("session/set_config_option", {"sessionId": session, "configId": option, "value": value}), time.time() + 30)
    show("CONFIG", f"{option}={value}: {'error ' + json.dumps(reply['error']) if 'error' in reply else 'ok'}")
if prompt is None:
    show("READY", f"session {session} set to gemini-3.8-flash, thought_level low; no prompt sent")
    agent.terminate()
    raise SystemExit(0)
show("PROMPT", prompt_path)
done = wait_for(request("session/prompt", {"sessionId": session, "prompt": [{"type": "text", "text": prompt}]}), time.time() + TIMEOUT_S)
if done is None:
    summary["cancelled"] = summary["cancelled"] or f"timeout {TIMEOUT_S} s"
    send({"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": session}})
else:
    summary["stop"] = done.get("result", {}).get("stopReason") or done.get("error")
agent.terminate()
agent.wait(5)
json.dump(summary, open(os.path.join(HERE, "probe.summary.json"), "w"), indent=1)
show("DONE", json.dumps(summary))
