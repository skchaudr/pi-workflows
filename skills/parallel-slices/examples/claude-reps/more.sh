#!/bin/sh
cd "$(dirname "$0")"
./run.sh r5-scout-cap3 scout on Read,Grep,Glob 3
./run.sh r6-scout-nohook scout none
echo "== more reps done"
