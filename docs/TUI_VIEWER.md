# Rust TUI viewer (piw)

`tui/` contains `piw`, a Rust terminal viewer for workflow runs. It renders
the same graph as the bundled TypeScript viewer, pinned by the golden fixtures
under `fixtures/layout/`, and adds live following, replay, detailed inspection,
a recorded Pi conversation, themes, and remote viewing.

## Incremental projection

The viewer uses the [incremental and virtualized viewer design](archive/2026-08-28-piw-incremental-viewer-plan.md).

The run list subscribes to small server-owned metadata views. Each row carries the server's step shape for that run (counts, the last step, and each step's status). It does not load trace, step contents, session, settings, or follow-up payloads. The server publishes a new bounded view only when its content changes.

Each live view keeps the server's `display` value separate from the durable workflow `state`. The run list, current-run status, timeline, and latest graph use `display` directly. During an origin-session model turn, the latest graph presents the durable `waitingOn` node as running. Replay continues to use durable state and recorded history. `piw` does not calculate another live status.

The selected run contains bounded pages. Step, trace, session-entry, session-event, settings, follow-up, and update pages have both a row limit and a byte budget. Replay can jump to any position. The viewer loads the page that contains that position and keeps only the current windows. A session-event page includes the replay checkpoint immediately before its first event. A compact graph projection keeps the latest attempt for each node and the taken transitions up to the replay point.

Large values use server content references. `piw` fetches workflow definitions, graph history, and complete server display reasons before it publishes the related live view. It fetches other large details when the user opens them. It verifies the byte count and SHA-256 digest before it shows the complete text or JSON value. Page and content requests run outside input and drawing through the shared client protocol. A newer page selection replaces the previous request, including when the user returns to an earlier page. A failed first read leaves the run list usable. A failed refresh keeps the last good view and marks it stale.

## Snapshot decoding

The Workflow Server owns the advisory `display.controls` strings. The current values are `pause`, `resume`, `cancel`, `answer`, `human-answer`, `update`, `submit`, and `review`. The Rust run document accepts other string values so a future display-only control cannot stop the whole run from loading. `piw` never executes a control string itself; it reads `pause`, `resume`, and `cancel` only to decide whether `p` or `x` may send the matching closed `run.pause`, `run.resume`, or `run.cancel` request, which the server validates. Executable protocol operations remain closed and strictly validated.

The Rust client gives each selected run one decode state:

- ready when the complete required view is valid;
- pending while the first snapshot or requested referenced content is incomplete; or
- invalid when a required document or field cannot be decoded.

Only the pending state shows `Loading run…`. The invalid state shows a safe error that names the failed section without including the run payload, session text, or artifact content. A newer snapshot or completed content request replaces the cached result, so a valid update clears an old error. Local sockets and WebSockets use the same decoder.

The JSON wire shape and all version-1 schema identifiers remain unchanged. This behavior needs no state migration or compatibility path. See [Fix piw snapshot decoding](archive/2026-09-11-piw-snapshot-decoding-plan.md).

## Install

The crates.io package uses the project name and installs the shorter `piw`
command:

```bash
cargo install pi-workflows
```

## Client resolution

A viewer pane never looks up `piw` on its own `PATH`. The client is resolved once
and passed in, so a pane always runs the client that belongs to the package that
opened it. See [the client resolution plan](archive/2026-09-21-piw-client-resolution-plan.md).

The resolution order is:

1. `PIW_BIN`, when it is set and points at an executable file;
2. the package-local platform binary when one is installed, at `node_modules/@osolmaz/piw-<os>-<arch>/bin/piw` or `bin/piw.exe`, which is a forward hook because no platform package ships today; and
3. the first `piw` on `PATH`, which keeps the behavior of a machine with no package-local binary.

When all three fail, the error names every location that was tried. The resolved
client version must equal the running package version; the parser tolerates a
`piw ` prefix and a leading `v`, and a mismatch reports both versions together
with the command that fixes it, `cargo install pi-workflows --version <expected>`.

The Herdr viewer passes three values to its pane: `PIW_BIN` with the resolved
absolute path, `PIW_SOCKET` with the socket path of the session that owns the
state, and `PIW_NO_AUTOSTART=1`. A pane that cannot run keeps its message on
screen instead of exiting, and its label states the failure.

The npm package ships JavaScript only and contains no compiled client, so the
release automation is unchanged. The client binary belongs to crates.io:
`cargo install pi-workflows --version <x>`. The Pi session resolves the client
once, passes its absolute path to the pane, and the strict version check keeps the
client and the package from drifting apart. A prebuilt client distribution is a
planned follow-up and is not shipped today.

## Modes

- `piw` opens the run list. It connects to the local package-owned workflow server. If the socket is absent, it runs the installed `pi-workflows server start` command, unless `PIW_NO_AUTOSTART` is set, which reports the missing server instead of starting one.
- `piw <runId>` opens that run's screen. Esc goes to the run list with that run selected.
- `piw <runId> --once` waits for that run, renders one complete 120 × 40 plain-text frame of the run screen, and exits. It returns a nonzero status for server, protocol, missing-run, or snapshot-timeout failures.
- `piw serve [--bind 127.0.0.1:9377]` relays each WebSocket connection to one server socket over the [live client protocol](LIVE_REPLAY_PROTOCOL.md). Only loopback addresses are accepted; use an SSH tunnel for remote viewing.
- `piw --connect ws://…` reads from another `piw serve` process.
- `piw --theme <name>` selects a theme for this invocation.
- `piw --list-themes` prints the built-in theme names.

Local and remote modes use the same semantic run view and the same protocol. `piw` has no SQLite mode or database schema copy.

## Herdr

The npm package contains a native Herdr plugin. Link the installed package with
`pi-workflows herdr setup`. A workflow running in Pi inside Herdr then shows
`Ctrl+Shift+R piw` in its widget. When rows are hidden, the call to action shares
the scroll-controls line, which names the scroll keys in effect, such as
`shift+↑/↓ scroll` by default. The shortcut and `/piw` command open
the current run directly in a managed Herdr pane. The placement menu supports
right, below, left, above, a new tab, and a new workspace.

The integration resolves the calling pane at invocation time and uses returned
Herdr IDs for every layout change. Existing viewers are found from their exact
run title and focused after Pi reload. Normal Pi sessions do not probe Herdr or
show the shortcut.

## Layout

Boxed graph cards use only their own content. Their outer width is 24 through 32 cells. Their height is 7 through 10 rows. A switch with more than three branches shows its first two branch names and a `+N branches` row. Edge labels and the details column keep the complete branch information.

Ranks use the tallest card in that rank. Cards are top-aligned. Edge ports, clipping, centering, keyboard movement, and mouse hits use each card's exact bounds. The server sends one retained language-neutral graph scene per watched run. The TUI reuses that scene across status changes and turns only viewport rows and columns into Ratatui spans.

piw has two screens and shows one at a time.

- **Run list** (`piw`): every run, newest first, full width, with status,
  workflow, title, start time, elapsed time, and a `?` marker for a possibly
  interrupted run. Each row also shows the run's shape: `steps` (workflow
  steps that ran, of the steps in its definition, such as `6/8`), `reruns`
  (runs of a step after its first), `failed` (runs of a step that failed or
  timed out), `last step` (the step that ran last or runs now), and one
  glyph per run of a step, in order, with the step list's glyphs and colours.
  A longer history ends with `+N`. Narrow terminals drop the history first,
  then the run id, "ago", the last step, reruns and failures, and the start
  time. Enter opens the selected run.
- **Run screen**: only the open run. The title line names the run, its status,
  elapsed time and start time, and `Esc: all runs`. No other run is on screen.
  - **Stages (left):** every stage of the workflow, one row each (see
    Interaction). The column takes two fifths of the width, from 40 to 66
    columns. The list keeps its rows and its length during replay.
  - **Graph (right):** the whole workflow, drawn with the same layered layout
    as the TypeScript renderer. The panel has the full height and never
    changes size or place when the details open or close.
  - **Details:** Enter opens the selected stage under the stage list; Esc
    closes it. The details never cover the graph. The panel has Details,
    Trace, Conversation, and Info tabs. Each tab is a bracketed symbol button
    with a full-label mouse target; the selected tab uses the accent surface.
    Details shows the selected stage at the replay position: status and lead
    fields (attempt, duration, routing, command, exit code), then the output
    as a readable field list, free text such as an error or prompt as
    formatted markdown, the remaining fields, and the definition last. A
    human-decision request shows its readable presentation and choices; the
    machine subject stays hidden. Trace can show the selected attempt, the
    replay-visible prefix, or the full run, with expandable JSON payloads.
    Conversation shows live text, thinking, tool-call construction, and tool
    execution, then switches settled messages to the verbatim Pi entry. Info
    shows run metadata, final output, settings scopes and change numbers,
    queued follow-up states, capture status, counts, and integrity
    diagnostics.
  - The stage list, the graph and the details always show the same selected
    stage.
  - Below 100 columns the screen is one column: the stages with the details
    below them, or the graph alone while it has focus (Tab).
- **Graph boxes** have three sizes. A run opens on the biggest bordered size
  that shows the whole graph in its panel, and keeps that size during replay.
  When no bordered size fits, it uses small boxes and the view moves only
  when the selected box would leave the panel, as far as needed.
  - _Cards_ carry the exact step id in a header above a divider, then a type
    badge with status (`●` agent, `ƒ` compute, `!` notification, `$` shell
    action, `*` function action, `◆` checkpoint), attempts (`↻`) with elapsed
    time (`◷`), branch labels (`◇`), and a short detail. Every card in one
    graph has the same width and height, fixed before layout.
  - _Small boxes_ have three rows: status, name, and the repeat count when a
    stage ran more than once. The arrowhead sits on the box's top border and
    branch labels sit beside their line where they fit, so a whole workflow
    takes far fewer rows. A box keeps its size while the run or replay moves.
    This size exists only in the Rust client and has no golden fixture;
    `tui/tests/small_boxes.rs` checks it against every layout fixture.
  - _Lines_ show one text row per node.

  Start `▶` and terminal `■` markers sit outside the box. Branch labels stay
  on edges and loops use a right-hand gutter.

- **Timeline** (run screen; the run list shows key hints): run status, elapsed time, replay track, playhead, position,
  playback controls, and speed. Every playback action uses the same bracketed
  symbol-button style as the details tabs and theme actions. The controls accept
  full-label mouse clicks; the track supports click and drag seeking.

## State presentation

The graph distinguishes these states:

- queued;
- running;
- replay focus;
- completed;
- failed;
- timed out;
- waiting; and
- cancelled.

A live running node uses a blue heavy border and `◐`. A selected historical
step uses a mauve heavy border and `◆`, so replay never looks live. Timed-out
nodes use `×` and a separate color. Type color is independent of state: agent
is green, compute is blue, action is yellow, and checkpoint is mauve. The graph
title distinguishes `(live)`,
`(latest)`, and `(replay)` and also reports paused, reconnecting, disconnected,
and failed or invalid capture states.

## Themes

Catppuccin Mocha is the default. The whole frame uses the theme: application,
panels, graph canvas, node surfaces, selected rows, borders, states,
conversation roles, and timeline. Boxed nodes use a surface color different
from the graph canvas.

Press `,` to open the theme picker. Moving through the list previews a theme
immediately. Enter applies and saves it; Escape restores the exact original
palette. Mouse selection is supported.

Built-in themes are:

- Catppuccin Mocha and Latte;
- terminal palette;
- Tokyo Night and Day;
- Dracula;
- Nord;
- Gruvbox Dark and Light;
- One Dark and Light;
- Solarized Dark and Light;
- Kanagawa and Lotus;
- Rosé Pine and Dawn; and
- Vesper.

Theme configuration is loaded from `PIW_CONFIG_PATH`, then
`$XDG_CONFIG_HOME/piw/config.toml`, then `~/.config/piw/config.toml`:

```toml
[theme]
name = "catppuccin"
auto_switch = false
dark_name = "catppuccin"
light_name = "catppuccin-latte"

[theme.custom]
# canvas_bg = "#1e1e2e"
# node_bg = "#313244"
# accent = "#89b4fa"
```

`PIW_THEME` overrides the config file and `--theme` overrides both. Custom
colors accept `#rrggbb`, `#rgb`, `rgb(r,g,b)`, named terminal colors, and
`reset`. Invalid fields are reported without discarding valid fields.

When `auto_switch` is enabled, `PIW_THEME_APPEARANCE=dark|light` or the server's
`COLORFGBG` value selects `dark_name` or `light_name` at startup. A manual
selection in the picker disables automatic switching.

## Replay semantics

A session-bound run uses the temporal session event journal as its replay
track. `-1` means before capture and `None` means latest/live. Each event cursor
folds text, thinking, tool calls, and tool execution through that event's
sequence. PIW keeps a workflow-step selection beside the temporal cursor so
the graph, trace, and attempt inspectors stay aligned. Runs without session
events retain step-based replay.

Playback uses event timestamps at 1x, 2x, 5x, or 10x and breaks timestamp ties
by event sequence. Step-only runs use the 700 ms base interval. Seeking
backward detaches from live. Active runs show a Live button that rejoins the
latest event and enables graph follow. Finished runs omit that button; End
jumps to their latest event. A viewer already at latest follows newly appended
events. A detached viewer stays at its chosen position. Rewinding
never changes graph geometry because card size and layout depend only on the
persisted definition snapshot.

Follow is on when a live run opens and shows as `follow` in the graph title.
It keeps the selection on the running node, the waiting checkpoint, or the
selected replay step. `f` toggles it. Selecting a stage or panning turns it
off; `f`, `[`, `]`, or returning to the latest position turns it back on. A
finished run opens on its first step with follow off.

The conversation folds `session_events` rows through the temporal cursor.
Unsealed messages stay visible as partial output. A settled `message_finished`
with `entryId` switches that message to the matching verbatim `session_entries`
row. Capture failures, sequence gaps, count mismatches,
and reconciliation diagnostics remain visible. Conversation auto-follow stays
at the bottom until the user moves to an older message and returns with End.

## Remote behavior

The client reconnects automatically with bounded backoff. It restores the run
listing and selected-run subscription after the server returns. Cached content
stays visible but is labeled reconnecting or disconnected, never current.
Revision gaps force a bounded snapshot.

`piw serve` is a frame relay. It keeps no run projection or client activity after either side closes. Clients keep separate revision and page cursors, so one client's replay jump does not move another client. A lagged client gets a bounded snapshot instead of an unbounded patch backlog.

The server resolves expanded prompt and output fields from durable content. Local and remote snapshots carry the same bounded semantic view and do not expose a database path.

## Interaction

- Replay: `[`/`]` move one workflow step back/forward and land where that
  step finished; `(`/`)` move one recorded session event back/forward. Space
  plays/pauses, Home or `g` moves to the start, End moves to latest, and
  `{`/`}` change speed. Active runs also show Live; `G` and `L` are its
  keyboard shortcuts. The timeline always names the step (`step 4/18`), and
  adds the event (`· event 41/210`) when replay stands on a recorded event.
- Screens: Esc goes back one level: a maximized panel, then the details, then
  the run screen. The run list keeps the run selected. Esc on the run list
  does nothing; `q` quits.
- Run list: Up/Down or `j`/`k` selects a run, PageUp/PageDown move 10 runs,
  Home/`g` and End/`G` go to the first and last run, and Enter, Right or `l`
  opens it. A click selects a run; a click on the selected run opens it. `/`
  filters runs by id, workflow, title, or status (space-separated terms must
  all match; Enter keeps the filter, Escape clears it) and `a` toggles
  active-only. The title shows `shown/total` while a filter is on.
- Panels: Tab and Shift+Tab move focus. `M` maximizes the focused panel or
  restores it, and Tab then shows the next panel maximized. Ctrl+1, Ctrl+2
  and Ctrl+3 maximize or restore the stages, the graph and the details; `z`
  does the same for the graph. piw asks the terminal for distinct control
  keys (the Kitty keyboard protocol). A terminal without it does not send
  Ctrl+number keys: it sends plain `1`, NUL, and Esc.
- Walking the run: `n`/`N` in every panel, and Left/Right (or `h`/`l`) in the
  stages and the details, go to the next or previous stage in the order the
  run took them. A stage that ran twice is visited twice, and the details
  title says `step 6 of 9`. Walking and selecting never move the replay
  position.
- Stages: one row per stage in topological order (layout rank, then the order
  inside the rank). A row shows a fan-out connector for stages that share a
  rank, the status glyph, the id, the type, the attempt count when the stage
  ran more than once, and the duration. Switch branches, fan-out, and loop
  edges (`↺`) show as `[label] → target` on the row or as indented rows when
  the column is too narrow. A taken edge has a `✓` mark. Stages that never
  ran in a finished run show `⊘`. The row order depends only on the
  definition, so replay and live updates never reorder rows. `j`/`k` move
  down/up the list and PageUp/PageDown move 10 rows. `/` opens a prompt on
  the footer line: typing selects the first stage whose id contains the text
  (an exact id wins), Enter keeps the selection, and Escape closes the
  prompt. `r` moves replay to the moment the selected stage's shown attempt
  finished and turns follow on.
- Graph: arrows or `hjkl` select the nearest box that way. `+`/`-` change the
  box size and `0` goes back to the size that fits. Shift+arrows or dragging
  pan a graph that is bigger than its panel, until the selection moves.
  Clicking a box selects it.
- Details: `j`/`k` scroll Details and Info and move the selection in Trace and
  Conversation. Ctrl-d/Ctrl-u scroll half a page and PageUp/PageDown 10
  lines. `t` or `1`–`4`, or a click on a `[symbol Tab]` button, change the
  tab, and open the details when they are closed. Enter closes Details and
  Info, and expands the selected trace payload or conversation entry. In
  Trace, `v` changes scope. In Info, `<` and `>` load the previous or next
  settings, follow-up, and current-update pages.
- Run control: `p` pauses or resumes the selected run and `x` cancels it after
  a y/N prompt, when the server offers that control. The outcome appears in the
  footer.
- Traces and source: `o` opens the run's agent traces with `traces` (a picker
  appears when several match its Pi session), `e` opens a file workflow source
  in `$VISUAL`/`$EDITOR`, and `y` copies the run id to the clipboard (OSC 52).
- `?` shows every key binding.
- Theme: `,` opens the picker; arrows or `j`/`k` preview. Click `[✓ Apply]` or
  `[× Cancel]`; Enter and Escape remain the keyboard equivalents.
- `q` or Ctrl-C quits.

## TypeScript renderer parity

The Rust and TypeScript renderers must reproduce the same plain graph and
layout fixtures under `fixtures/layout/`. Theme backgrounds and ratatui styles
are Rust-only and do not change plain fixture output. Any node text or geometry
change must be made in both renderers and committed with regenerated fixtures:

```bash
npm run fixtures
```
