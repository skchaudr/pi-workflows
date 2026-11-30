#!/bin/sh
# One paid Flash call: installs the probe hook in the checkout, runs the agy probe with this
# prompt, then removes the hook. Outputs land in <run name>/.
#   sh run.sh <checkout> <run name> [allow-reads]
# Run 1 (run1-deny) also tried a plugin in ~/.gemini/pi-workflows-agy/builtin/plugins/; it never
# loaded, so later runs install only <checkout>/.agents/hooks.json.
# allow-reads: ACP permission requests for reads inside the checkout are allowed, the rest denied.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
checkout=$1
out="$here/$2"
allow=$([ "${3:-}" = allow-reads ] && echo 1 || echo 0)
workspace_hooks="$checkout/.agents/hooks.json"
[ -e "$workspace_hooks" ] && { echo "refusing: $workspace_hooks already exists"; exit 1; }
[ -e "$out" ] && { echo "refusing: $out already exists"; exit 1; }
mkdir -p "$out"
rm -f "$here/hook-calls.jsonl"
mkdir -p "$checkout/.agents" && cp "$here/workspace-hooks.json" "$workspace_hooks"
echo "installed: $workspace_hooks; PROBE_ALLOW_READS=$allow"
PROBE_ALLOW_READS=$allow PROBE_OUT="$out" python3 -I "$here/../agy-probe/probe.py" "$checkout" "$here/prompt.md" || true
[ -f "$here/hook-calls.jsonl" ] && mv "$here/hook-calls.jsonl" "$out/"
echo "--- hook calls ($2/hook-calls.jsonl):"
cat "$out/hook-calls.jsonl" 2>/dev/null || echo "(none: no hook ran)"
rm -f "$workspace_hooks"
rmdir "$checkout/.agents" 2>/dev/null || true
echo "removed the hook"
