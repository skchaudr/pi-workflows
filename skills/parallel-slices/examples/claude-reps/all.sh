#!/bin/sh
# The Claude reps, one after another.
cd "$(dirname "$0")"
./run.sh r1-probe-nohook probe none
./run.sh r2-probe-hook probe on Read 10
./run.sh r3-scout-hook scout on Read,Grep,Glob 10
echo "== all reps done"
