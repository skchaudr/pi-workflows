# Claude shared session

Three Claude steps (haiku): `scout` and `build` share one Claude Code session (`session: "work"`), `review`
starts a fresh one. Not run yet.

| Step   | Session | `allowedTools`   | `maxToolCalls` |
| :----- | :------ | :--------------- | -------------: |
| scout  | `work`  | `Read`, `Grep`   |              8 |
| build  | `work`  | `Write`          |              2 |
| review | fresh   | `Read`           |              8 |

The task: `docs/CLAUDE_HARNESS.md` cites lines of `src/server/acpx-executor.ts`. Scout finds the citations that
no longer hold. Build writes the corrections to `.piw-scratch/claude-shared-session/corrections.md`; it can only
Write, so the corrections can come only from what scout learned in the same session. Review reads the scratch
file and the source in a fresh session and passes or fails it.

What a live run should show:

- one agent process for scout and build, a second one for review;
- build writes the corrections without a `Read`; a `Read` in build is refused with the step's tool list;
- scout's calls do not count toward build's limit (the count restarts for each attempt);
- the session is gone when the run ends.

Start, from a checkout whose `dist` is built (`npm run build`) and on a workflow server started from it:

```sh
node dist/viewer/cli.js start skills/parallel-slices/examples/claude-shared-session/shared-session.workflow.ts --cwd "$PWD"
```

Delete `.piw-scratch/` afterwards.

Run 1 (20261220T115321873Z-claude-shared-session-19bfd1d3): completed. scout and build shared one session (scout 6 counted calls of 8, build 1 Write of 2, so the count restarted per step); build wrote 4 corrections without reading; review, in a fresh session, passed all 4. The shared session was closed at run end. Not exercised: a refused out-of-list tool.
