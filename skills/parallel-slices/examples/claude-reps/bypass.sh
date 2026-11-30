#!/bin/sh
# Rep 4: one Haiku call in bypassPermissions mode with a checkout hook that denies Bash and asks for Write.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
CO=/Volumes/Mini-SSD/offload/repos/grok-build/.worktrees/scout-base
STATE="$HERE/state/r4-bypass"
rm -rf "$STATE" "$CO/probe.txt"; mkdir -p "$STATE"
if [ -e "$CO/.claude" ]; then echo "refusing: $CO/.claude exists"; exit 1; fi
mkdir -p "$CO/.claude"
printf '{"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"python3 %s %s"}]}]}}\n' "$HERE/bypass_hook.py" "$STATE" > "$CO/.claude/settings.local.json"
trap 'rm -rf "$CO/.claude"' EXIT
cd "$CO"
echo "== r4-bypass: claude -p --model haiku --permission-mode bypassPermissions"
claude -p --model haiku --permission-mode bypassPermissions --max-turns 6 --output-format stream-json --verbose \
  "Do these two things in order: 1. run the shell command \`ls crates\`. 2. create a file named probe.txt containing the single letter x. Then report, for each, whether it worked and quote the exact message you were given if not." \
  | tee "$STATE/events.jsonl" | python3 -I -c '
import json, sys
for l in sys.stdin:
    try: e = json.loads(l)
    except ValueError: continue
    if e.get("type") == "system" and e.get("subtype") == "init": print("mode:", e.get("permissionMode"), flush=True)
    for c in (e.get("message") or {}).get("content") or []:
        if not isinstance(c, dict): continue
        if c.get("type") == "tool_use": print("TOOL ", c["name"], json.dumps(c["input"])[:160], flush=True)
        if c.get("type") == "tool_result": print("RESULT", str(c.get("content"))[:240], flush=True)
        if c.get("type") == "text": print("TEXT ", c["text"][:600], flush=True)
    if e.get("type") == "result": print("DONE ", e.get("subtype"), "turns", e.get("num_turns"), "cost", e.get("total_cost_usd"), flush=True)
'
echo "== r4-bypass done; probe.txt: $([ -e "$CO/probe.txt" ] && echo CREATED || echo absent)"
