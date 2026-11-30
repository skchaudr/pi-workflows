#!/bin/sh
# One paid Flash call: installs the probe hook in two candidate locations, runs the agy probe
# with this prompt, shows which locations agy loaded, then removes both installs.
#   sh run.sh <checkout>
set -eu
here=$(cd "$(dirname "$0")" && pwd)
checkout=$1
app_plugin="$HOME/.gemini/pi-workflows-agy/builtin/plugins/piw-gate"
workspace_hooks="$checkout/.agents/hooks.json"
[ -e "$workspace_hooks" ] && { echo "refusing: $workspace_hooks already exists"; exit 1; }
rm -f "$here/hook-calls.jsonl"
cp -R "$here/piw-gate" "$app_plugin"
mkdir -p "$checkout/.agents" && cp "$here/workspace-hooks.json" "$workspace_hooks"
echo "installed: $app_plugin"
echo "installed: $workspace_hooks"
PROBE_OUT="$here" python3 -I "$here/../agy-probe/probe.py" "$checkout" "$here/prompt.md" || true
echo "--- app plugin still present after the run: $([ -d "$app_plugin" ] && echo yes || echo no)"
echo "--- hook calls (hook-calls.jsonl):"
cat "$here/hook-calls.jsonl" 2>/dev/null || echo "(none: no hook ran)"
rm -rf "$app_plugin" "$workspace_hooks"
rmdir "$checkout/.agents" 2>/dev/null || true
echo "removed both installs"
