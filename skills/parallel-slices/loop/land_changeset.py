#!/usr/bin/env python3
"""Commit exactly one approved changeset, then push it.

    python3 -I land_changeset.py <changeset.json> <message.txt>      (run from the repository root)

The changeset is {id, head, entries: [{path, mode, blob}]}, captured by loop.workflow.ts. The
commit is built in a temporary index from HEAD plus exactly those blobs, so the operator's index
and working files are never read into it. Refuses when the id does not match its contents, when
the changeset is empty, when a blob is missing, or when HEAD moved since the changeset was
captured. After committing, checks that the commit's tree differs from HEAD in exactly the
changeset's paths with exactly its blobs. Prints one JSON line.
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile

ZERO = "0" * 40


def git(*args, env=None, input=None):
    r = subprocess.run(["git", *args], capture_output=True, text=True, env=env, input=input)
    if r.returncode != 0:
        fail(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r.stdout.strip()


def fail(msg, **extra):
    print(json.dumps({"landed": False, "reason": msg, **extra}))
    sys.exit(1)


def changeset_id(head, entries):
    text = "\n".join([head, *(f"{e['mode']} {e['blob']} {e['path']}" for e in entries)])
    return hashlib.sha256(text.encode()).hexdigest()


def tree_entry(commit, path):
    line = git("ls-tree", "-z", commit, "--", path).split("\0")[0]
    if not line:
        return ("000000", ZERO)
    mode, _, blob = line.split("\t")[0].split(" ")
    return (mode, blob)


def main():
    cs = json.load(open(sys.argv[1]))
    message = sys.argv[2]
    entries = cs["entries"]
    if changeset_id(cs["head"], entries) != cs["id"]:
        fail("the changeset's contents do not match its id")
    if not entries:
        fail("the changeset is empty; nothing to land")
    head = git("rev-parse", "HEAD")
    if head != cs["head"]:
        fail(f"HEAD moved since the changeset was captured ({cs['head'][:12]} -> {head[:12]})")
    branch = subprocess.run(["git", "symbolic-ref", "-q", "HEAD"], capture_output=True, text=True).stdout.strip()
    if not branch:
        fail("HEAD is detached; land needs a branch")
    for e in entries:
        if e["blob"] != ZERO:
            git("cat-file", "-e", f"{e['blob']}^{{blob}}")

    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, "GIT_INDEX_FILE": os.path.join(tmp, "index")}
        git("read-tree", head, env=env)
        info = "".join(
            f"0 {ZERO}\t{e['path']}\n" if e["blob"] == ZERO else f"{e['mode']} {e['blob']}\t{e['path']}\n"
            for e in entries
        )
        git("update-index", "--index-info", env=env, input=info)
        tree = git("write-tree", env=env)
    commit = git("commit-tree", tree, "-p", head, "-F", message)

    # The commit must differ from HEAD in exactly the changeset's paths, with exactly its blobs.
    changed = set(filter(None, git("diff-tree", "-r", "-z", "--no-renames", "--name-only", head, commit).split("\0")))
    if changed != {e["path"] for e in entries}:
        fail("the built commit does not match the changeset", commit=commit)
    for e in entries:
        if tree_entry(commit, e["path"]) != (e["mode"] if e["blob"] != ZERO else "000000", e["blob"]):
            fail(f"{e['path']}: the built commit does not hold the approved blob", commit=commit)

    git("update-ref", branch, commit, head)  # refuses if the branch moved meanwhile
    # Align only the landed paths in the operator's index with the new HEAD; other staged work stays.
    git("reset", "-q", commit, "--", *[e["path"] for e in entries])

    drift = []
    for e in entries:
        p = e["path"]
        if e["blob"] == ZERO:
            now = ZERO if not os.path.lexists(p) else "present"
        elif os.path.islink(p):
            now = git("hash-object", "--stdin", input=os.readlink(p))
        elif os.path.isfile(p):
            now = git("hash-object", "--", p)
        else:
            now = ZERO
        if now != e["blob"]:
            drift.append(p)

    push = subprocess.run(["git", "push", "-q"], capture_output=True, text=True)
    out = {
        "landed": True,
        "commit": commit,
        "branch": branch,
        "changeset": cs["id"],
        "paths": sorted(changed),
        "changedAfterReview": drift,
        "pushed": push.returncode == 0,
    }
    if push.returncode != 0:
        out["pushError"] = push.stderr.strip()
    print(json.dumps(out))
    sys.exit(0 if push.returncode == 0 else 1)


main()
