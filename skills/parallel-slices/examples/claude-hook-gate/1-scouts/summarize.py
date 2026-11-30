#!/usr/bin/env python3
"""Writes run-summary.md for a scouts run: per scout time, tool calls allowed and refused,
push-backs, every quoted line checked against the source folder, the agy quota share, and the
debriefs. Read-only on the workflow state database.

    python3 -I summarize.py <runId> <source folder> [--state <state.sqlite>]
"""
import argparse, json, os, sqlite3, subprocess, sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
SCOUTS = ["routes", "shapes"]

p = argparse.ArgumentParser()
p.add_argument("run_id")
p.add_argument("source")
p.add_argument("--state", default=os.path.expanduser("~/.pi/agent/workflows/state.sqlite"))
a = p.parse_args()

db = sqlite3.connect(f"file:{a.state}?mode=ro", uri=True)
rows = db.execute(
    "select seq, node_id, at, kind, text from step_activities where run_id=? order by seq",
    (a.run_id,),
).fetchall()


def ts(at):
    return datetime.fromisoformat(at.replace("Z", "+00:00"))


def unwrap(value):
    """Answers sometimes hold nested objects as JSON text; decode those strings in place."""
    if isinstance(value, str) and value.strip()[:1] in ("{", "["):
        try:
            return unwrap(json.loads(value))
        except ValueError:
            return value
    if isinstance(value, dict):
        return {k: unwrap(v) for k, v in value.items()}
    if isinstance(value, list):
        return [unwrap(v) for v in value]
    return value


def facts_in(value):
    """Every {path, line, text} object anywhere in an answer."""
    if isinstance(value, dict):
        if {"path", "line", "text"} <= value.keys():
            yield value
        for v in value.values():
            yield from facts_in(v)
    elif isinstance(value, list):
        for v in value:
            yield from facts_in(v)


def check(fact):
    path = os.path.normpath(os.path.join(a.source, fact["path"]))
    if not path.startswith(os.path.abspath(a.source)) or not os.path.isfile(path):
        return "no such file"
    with open(path, encoding="utf-8", errors="replace") as f:
        lines = f.read().split("\n")
    n = int(fact["line"])
    if not 1 <= n <= len(lines):
        return "line out of range"
    if lines[n - 1].strip() == str(fact["text"]).strip():
        return "ok"
    return f"mismatch (line {n} is: {lines[n - 1].strip()[:120]})"


out = [f"# Scouts run `{a.run_id}`", ""]
out += ["| Scout | Time | Calls allowed | Refused | Push-backs | Quoted lines that match |", "| :--- | ---: | ---: | ---: | ---: | ---: |"]
details = []
for scout in SCOUTS:
    mine = [r for r in rows if r[1] == scout]
    if not mine:
        out.append(f"| {scout} | did not run | | | | |")
        continue
    secs = (ts(mine[-1][2]) - ts(mine[0][2])).total_seconds()
    status = [r[4] for r in mine if r[3] == "status"]
    allowed = sum(1 for s in status if s.startswith("tool call "))
    refused = [s for s in status if s.startswith("rejected")]
    pushed = [s for s in status if "push" in s.lower() or "sent back" in s.lower()]
    answer_path = os.path.join(HERE, f"{scout}.answer.json")
    answer = unwrap(json.load(open(answer_path))) if os.path.exists(answer_path) else None
    checks = [(f, check(f)) for f in facts_in(answer)] if answer else []
    ok = sum(1 for _, c in checks if c == "ok")
    out.append(f"| {scout} | {secs:.0f} s | {allowed} | {len(refused)} | {len(pushed)} | {ok} of {len(checks)} |")
    details += [f"## {scout}", ""]
    details += ["Calls, in order:", ""]
    details += [f"- {s}" for s in status if s.startswith(("tool call ", "rejected"))] or ["- none"]
    if pushed:
        details += ["", "Push-backs:", ""] + [f"- {s}" for s in pushed]
    bad = [(f, c) for f, c in checks if c != "ok"]
    if bad:
        details += ["", "Quoted lines that do not match:", ""]
        details += [f"- `{f['path']}:{f['line']}`: {c}" for f, c in bad]
    if answer:
        if answer.get("unfinished"):
            details += ["", "Unfinished, in the scout's words:", ""] + [f"- {u}" for u in answer["unfinished"]]
        d = answer.get("debrief") or {}
        details += ["", "Debrief, in the scout's words:", ""]
        for c in d.get("calls", []):
            details.append(f"- `{c.get('call')}`: {c.get('why')} → {c.get('result')}")
        for label, key in (("Noticed, not asked for", "noticed"), ("Would cut next time", "cut")):
            if d.get(key):
                details += ["", f"{label}:", ""] + [f"- {x}" for x in d[key]]
    else:
        details += ["", "No accepted answer."]
    details.append("")

before, after = (os.path.join(HERE, f"quota-{w}.json") for w in ("before", "after"))
if os.path.exists(before) and os.path.exists(after):
    b, f = (json.load(open(x))["groups"]["GEMINI MODELS"] for x in (before, after))
    out += ["", f"Agy Gemini limit used, {json.load(open(before))['readAt']} to {json.load(open(after))['readAt']}: "
            f"weekly {b['weekly'] - f['weekly']:.2f} points, five-hour {b['fiveHour'] - f['fiveHour']:.2f} points "
            "(account-wide: includes any other agy use in that window)."]

open(os.path.join(HERE, "run-summary.md"), "w").write("\n".join(out + [""] + details))
print("\n".join(out))
