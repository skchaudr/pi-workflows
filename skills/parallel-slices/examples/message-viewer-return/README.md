# message-viewer-return

The workflow file is grok-build's `.pi/workflows/message-viewer-return.workflow.ts`; this folder holds its run records. In `grok acpx`: `/flow message-viewer-return`.

One change to grok-build's pager, written, checked, reviewed and pushed by one workflow. Not run yet.

The change: Tab from the prompt editor back to the conversation reopens the message viewer at the exact spot
(message and cursor position) it was left. Today it lands on block selection and Enter must be pressed again.
Inline reply fields and a full vim cursor on the main screen are not part of it.

One Claude session (`session: "work"`, all steps `sonnet`) carries scout, build, integrate, decide and the
repairs; only the review is fresh.

| Step | Kind | Tools | Budget | Next |
| :--- | :--- | :--- | ---: | :--- |
| scout | work | Read, `Bash(ssh sab-air gortex:*)` | 15 | build. Submits file:line facts, line ranges (the workflow reads them from disk and rejects bad ones back to the scout), plan, test filters. Needs the Gortex daemon on sab-air tracking `~/repos/grok-build` at the run's commit |
| build | work | none | | apply. Unified diff against HEAD, only under `crates/codegen/xai-grok-pager/` |
| apply | action | `git apply --recount --intent-to-add` | | integrate if ok; else apply_failed |
| apply_failed | compute | | | back to the step that wrote the diff (build or repair_generate); 3 failed applies in the run end it |
| integrate | work | Read, Edit, `Bash(cargo check:*)`, `Bash(cargo test:*)` | 25 | verify. `cargo check -p xai-grok-pager`, then `cargo test --release -p xai-grok-pager --lib <filter>`; must submit passing runs with output tails, at least one in exactly that test form |
| verify | action | runs `cargo check -p xai-grok-pager` and the integrator's test commands itself (scout's filters if none match the form), no shell | | review if all pass, with the real output tail; else verify_failed |
| verify_failed | compute | | | back to integrate with the failing command and tail in its prompt; the 3rd failed verify in the run ends it |
| review | fresh | Read, Grep, `Bash(git diff:*)` | 20 | decide. pass/fail with findings, against the change statement; gets verify's record, not the integrator's claim |
| decide | work | none | | route_decision. `land` only on a pass; `generate` or `edit` only on a fail (checked in `validate`) |
| route_decision | compute | | | land / reset (generate) / repair_edit (edit); a third repair round ends the run |
| reset | action | `git restore --source=HEAD --staged --worktree` on the files the last applied diff touched; files it created are unstaged and deleted | | repair_generate. Nothing else in the checkout is touched |
| repair_generate | work | none | | apply. A full replacement diff against HEAD |
| repair_edit | work | Read, Edit | 25 | integrate |
| land | action | git add/commit/push | | end. Stages every file in `git diff --name-only HEAD` (the checkout is clean at launch, so all of it is the run's), commits with `Co-authored-by: claude-code sonnet-5.5`, `git push origin main` |

Caps: 3 failed applies, 3 failed verifies (2 retries), 2 repair rounds, `maxSteps: 80`. repair_edit goes to integrate, which always precedes verify. A cap is a thrown error, so the run fails with the
reason and leaves the working tree as it is; nothing is committed.

## Start

From a checkout whose `dist` is built, on a workflow server started from it:

```sh
node dist/viewer/cli.js start message-viewer-return --cwd /Volumes/Mini-SSD/offload/repos/grok-build
```

Check without running (loads the file, lists nodes, tools and every path):

```sh
node dist/viewer/cli.js check message-viewer-return --cwd /Volumes/Mini-SSD/offload/repos/grok-build --strict --max-loops 4 --paths
```

The run starts at scout. `reset` and `land` touch only the files the run's diffs and edits touched, so other
work in the checkout is left alone.

## After it lands

The run stops after the push. Nothing is built in release or installed. By hand:

```sh
cd /Volumes/Mini-SSD/offload/repos/grok-build && scripts/install-fork.sh
```

Then look at the real screen: open the message viewer, Enter to reply, Tab back, and confirm the viewer is
back on the same message and cursor position; check Tab/Enter/Esc elsewhere behave as before.

## Not seen live

- That `state.steps` already holds the finished `apply` / `decide` step when `apply_failed` / `route_decision`
  count it (the caps rely on it; the router logic was exercised with synthetic state).
- In a shared session the step-budget mod refuses by tool name; the `Bash(...)` patterns are fixed for the session
  at creation as the union of the steps' lists. Only integrate lists Bash, and only cargo check/test.
- In the fresh review session, default permission mode does not stop other read-only shell commands
  (see claude-reps), so `Bash(git diff:*)` is the stated intent, not a hard wall.
