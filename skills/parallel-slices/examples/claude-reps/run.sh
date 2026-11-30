#!/bin/sh
# One Claude rep through pi-workflows, with every step activity printed live.
#   run.sh <tag> <probe|scout> <hook: none|on> [allowed tools for the hook] [max calls]
set -eu
TAG=$1 REP=$2 HOOK=$3 TOOLS=${4:-Read} CAP=${5:-10}
HERE=$(cd "$(dirname "$0")" && pwd)
PIW=$(cd "$HERE/../../../.." && pwd)
CO=/Volumes/Mini-SSD/offload/repos/grok-build/.worktrees/scout-base
STATE="$HERE/state/$TAG"
rm -rf "$STATE" "$CO/probe.txt"; mkdir -p "$STATE"
if [ -e "$CO/.claude" ]; then echo "refusing: $CO/.claude exists"; exit 1; fi
if [ "$HOOK" = on ]; then
  mkdir -p "$CO/.claude"
  CMD="python3 $HERE/hook.py $STATE $TOOLS $CAP"
  printf '{"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"%s"}]}],"Stop":[{"hooks":[{"type":"command","command":"%s"}]}]}}\n' "$CMD" "$CMD" > "$CO/.claude/settings.local.json"
fi
cleanup() { rm -rf "$CO/.claude"; }
trap cleanup EXIT
cd "$PIW"
RUN=$(node dist/viewer/cli.js start "$HERE/reps.workflow.ts" --cwd "$CO" --input "{\"rep\":\"$REP\",\"outDir\":\"$HERE\",\"tag\":\"$TAG\"}" --json | python3 -I -c 'import json,sys;print(json.load(sys.stdin)["runId"])')
echo "$RUN" > "$STATE/run-id"
echo "== $TAG: run $RUN (rep=$REP hook=$HOOK)"
python3 -I scripts/watch-activity.py "$RUN"
echo "== $TAG done; probe.txt: $([ -e "$CO/probe.txt" ] && echo CREATED || echo absent)"
