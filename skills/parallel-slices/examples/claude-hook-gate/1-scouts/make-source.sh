#!/bin/sh
# Builds the scouts' read-only source folder: the installed claude-agent-acp's dist/ and the
# Claude agent SDK typings it depends on. The files are copied, not committed (the SDK's licence
# does not allow redistribution). Usage: sh make-source.sh <dest>
set -eu
dest=$1
src=$HOME/.local/share/claude-agent-acp/0.76.0
sdk=$src/node_modules/@anthropic-ai/claude-agent-sdk
[ -e "$dest" ] && { echo "refusing: $dest exists" >&2; exit 1; }
mkdir -p "$dest/claude-agent-acp" "$dest/claude-agent-sdk"
cp -R "$src/dist" "$src/package.json" "$dest/claude-agent-acp/"
cp "$sdk/sdk.d.ts" "$sdk/sdk-tools.d.ts" "$sdk/package.json" "$dest/claude-agent-sdk/"
du -sh "$dest"
