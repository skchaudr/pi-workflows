#!/usr/bin/env python3
"""Prints a run's step activity (thoughts, tool calls, gate decisions) live, read-only.

The run viewer does not show step activity yet; this reads the server's state database in
read-only mode and prints each new row until the run ends.

    python3 scripts/watch-activity.py <runId> [--state <state.sqlite>] [--once]
"""
import argparse, os, sqlite3, time

p = argparse.ArgumentParser()
p.add_argument("run_id")
p.add_argument("--state", default=os.path.expanduser("~/.pi/agent/workflows/state.sqlite"))
p.add_argument("--once", action="store_true")
a = p.parse_args()
db = sqlite3.connect(f"file:{a.state}?mode=ro", uri=True)
last = 0
KIND = {"tool": "TOOL ", "status": "GATE ", "thought": "think", "text": "TEXT "}
while True:
    rows = db.execute(
        "select seq, node_id, at, kind, text from step_activities where run_id=? and seq>? order by seq",
        (a.run_id, last),
    ).fetchall()
    for seq, node, at, kind, text in rows:
        last = seq
        line = " ".join(str(text).split())
        if kind == "thought":
            line = line[:140]
        print(f"{at[11:19]} {node:<8} {KIND.get(kind, kind):<5} {line[:400]}", flush=True)
    status = db.execute("select status from runs where run_id=?", (a.run_id,)).fetchone()
    if a.once or (status and status[0] in ("completed", "failed", "cancelled")):
        print(f"run {status[0] if status else '?'}", flush=True)
        break
    time.sleep(1)
