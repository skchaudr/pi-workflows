//! The interactive TUI (see docs/TUI_VIEWER.md): a runs sidebar, the graph
//! pane, an inspector with steps/trace/conversation/info tabs, and a replay
//! transport. Works against a local runs directory, a single run, or a
//! `piw serve` WebSocket server; all three feed the same view model.

mod clipboard;
mod controls;
mod conversation;
mod external_launch;
mod graph;
mod graph_list;
mod graph_nav;
mod help;
mod node_walk;
mod notice;
mod rich_text;
mod run_command;
mod run_filter;
mod run_list;
mod step_details;
mod theme_picker;
mod timeline;
mod trace_picker;

use crate::client::RemoteRuns;
use crate::client_commands::CommandOutcome;
use crate::format::{format_duration, parse_timestamp_ms, sanitize_text};
use crate::layout::layout_graph;
use crate::layout::GraphLayout;
use crate::protocol::{ClientRequest, PageKind};
use crate::render::{
    graph_rows, render_graph, render_graph_with_layout, GraphNodeStyle, GraphRow, GraphView,
    NodeBounds, RenderedGraph,
};
use crate::session::{assess_capture, CaptureIntegrity};
use crate::state::types::{
    DefinitionSnapshot, EdgeDef, NodeOutcome, RunState, RunStatus, SessionCapture,
    SessionEntryRecord, SessionEventRecord, StepRecord, WorkflowDisplay, WorkflowSource,
    SESSION_BINDING_SCHEMA,
};
use crate::theme::{self, Palette, ThemeConfig};
use crate::trace_match;
use anyhow::Result;
use crossterm::event::{
    DisableMouseCapture, EnableMouseCapture, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers,
    MouseButton, MouseEvent, MouseEventKind,
};
use notice::Notice;
use ratatui::backend::TestBackend;
use ratatui::layout::{Constraint, Direction, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Clear, Paragraph};
use ratatui::{Frame, Terminal};
use run_command::RunOp;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

const PLAY_STEP_INTERVAL: Duration = Duration::from_millis(700);
/// Graph box sizes, biggest first. A run opens on the biggest one that
/// shows the whole graph; `+` and `-` pick another.
const GRAPH_STYLES: [GraphNodeStyle; 3] = [
    GraphNodeStyle::Box,
    GraphNodeStyle::Small,
    GraphNodeStyle::Line,
];
/// Narrower screens show one column: the stages with the details below them,
/// or the graph alone while it has focus.
const STACK_BELOW_WIDTH: u16 = 100;
/// Width of the left column, so the graph keeps the rest of the screen.
const STAGES_MIN_WIDTH: u16 = 40;
const STAGES_MAX_WIDTH: u16 = 66;
const ONCE_WIDTH: u16 = 120;
const ONCE_HEIGHT: u16 = 40;
const ONCE_TIMEOUT: Duration = Duration::from_secs(10);

pub struct RunSummary {
    pub run_id: String,
    pub workflow_name: String,
    pub run_title: Option<String>,
    pub display: WorkflowDisplay,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub live: bool,
    pub possibly_interrupted: bool,
    /// The run's shape, sent by the server with each run list page.
    pub steps: Option<RunSteps>,
}

/// The shape and size of one run: how many workflow steps ran, how often
/// they ran again, and how each run of a step ended, in order.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSteps {
    /// Every run of a step, a loop counting each time.
    pub total: u64,
    /// Distinct steps that ran at least once.
    pub nodes_run: u64,
    /// Steps in the workflow definition, when the server could read it.
    pub defined_nodes: Option<u64>,
    /// Runs of a step after its first.
    pub reruns: u64,
    /// Runs of a step that failed or timed out.
    pub failed: u64,
    /// The step that ran last, or runs now.
    pub last_node_id: Option<String>,
    /// How each run of a step ended, in order.
    pub statuses: Vec<String>,
}

/// Borrowed view of one run, identical for local and remote providers.
pub struct RunData<'a> {
    pub graph_revision: u64,
    pub state: &'a RunState,
    pub display: &'a WorkflowDisplay,
    pub graph_steps: &'a [crate::state::types::StepRecord],
    pub taken_transitions: &'a [String],
    pub graph_cursor: u64,
    pub step_start: u64,
    pub step_total: u64,
    pub snapshot: Option<&'a DefinitionSnapshot>,
    pub graph_layout: Option<&'a GraphLayout>,
    pub events: &'a [Value],
    pub trace_start: u64,
    pub trace_total: u64,
    pub session_bound: bool,
    pub session_entries: &'a [Value],
    pub session_entry_start: u64,
    pub session_entry_total: u64,
    pub session_events: &'a [Value],
    pub session_event_start: u64,
    pub session_event_total: u64,
    pub session_events_malformed: bool,
    pub session_events_torn_tail: bool,
    pub session_capture: Option<&'a Value>,
    pub session_replay_checkpoint: Option<&'a Value>,
    pub settings_scopes: &'a [Value],
    pub settings_start: u64,
    pub settings_total: u64,
    pub follow_up_queue: Option<&'a Value>,
    pub follow_up_start: u64,
    pub follow_up_total: u64,
    pub update_start: u64,
    pub update_total: u64,
    pub live: bool,
    pub possibly_interrupted: bool,
    /// Bundle directory when reading the filesystem directly; lets previews
    /// inline small artifacts instead of showing placeholders.
    pub run_dir: Option<&'a std::path::Path>,
    pub remote_artifacts: HashMap<String, std::result::Result<String, String>>,
}

pub enum Provider {
    Remote(RemoteRuns),
}

fn valid_session_binding(binding: Option<&Value>) -> bool {
    binding
        .and_then(|value| value.get("schema"))
        .and_then(Value::as_str)
        == Some(SESSION_BINDING_SCHEMA)
}

fn loading_message<'a>(run_error: Option<&'a str>, connection_error: Option<&'a str>) -> &'a str {
    run_error.or(connection_error).unwrap_or("Loading run…")
}

fn parse_run_summary(summary: &Value) -> Option<RunSummary> {
    let manifest: crate::state::types::Manifest =
        serde_json::from_value(summary.get("manifest")?.clone()).ok()?;
    let display: WorkflowDisplay = serde_json::from_value(summary.get("display")?.clone()).ok()?;
    Some(RunSummary {
        run_id: manifest.run_id,
        workflow_name: manifest.workflow_name,
        run_title: manifest.run_title,
        display,
        started_at: manifest.started_at,
        finished_at: manifest.finished_at,
        live: summary
            .get("live")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        possibly_interrupted: summary
            .get("possiblyInterrupted")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        steps: summary
            .get("steps")
            .and_then(|steps| serde_json::from_value(steps.clone()).ok()),
    })
}

impl Provider {
    fn tick(&mut self) {}

    fn ensure_watch(&mut self, run_id: &str) {
        let Provider::Remote(remote) = self;
        remote.watch(run_id);
    }

    fn summaries(&self) -> Vec<RunSummary> {
        let Provider::Remote(remote) = self;
        remote
            .summaries()
            .iter()
            .filter_map(parse_run_summary)
            .collect()
    }

    fn data(&mut self, run_id: &str) -> Option<RunData<'_>> {
        let Provider::Remote(remote) = self;
        let remote_artifacts = remote.artifact_snapshot(run_id);
        let view = remote.view(run_id)?;
        Some(RunData {
            graph_revision: view.graph_revision,
            state: &view.state,
            display: &view.display,
            graph_steps: &view.graph_steps,
            taken_transitions: &view.taken_transitions,
            graph_cursor: view.graph_cursor,
            step_start: view.step_start,
            step_total: view.step_total,
            snapshot: view.snapshot.as_ref(),
            graph_layout: view.graph_layout.as_ref(),
            events: &view.events,
            trace_start: view.trace_start,
            trace_total: view.trace_total,
            session_bound: valid_session_binding(view.session_binding.as_ref()),
            session_entries: &view.session_entries,
            session_entry_start: view.session_entry_start,
            session_entry_total: view.session_entry_total,
            session_events: &view.session_events,
            session_event_start: view.session_event_start,
            session_event_total: view.session_event_total,
            session_events_malformed: view.session_events_malformed,
            session_events_torn_tail: view.session_events_torn_tail,
            session_capture: view.session_capture.as_ref(),
            session_replay_checkpoint: view.session_replay_checkpoint.as_ref(),
            settings_scopes: &view.settings_scopes,
            settings_start: view.settings_start,
            settings_total: view.settings_total,
            follow_up_queue: view.follow_up_queue.as_ref(),
            follow_up_start: view.follow_up_start,
            follow_up_total: view.follow_up_total,
            update_start: view.update_start,
            update_total: view.update_total,
            live: view.live,
            possibly_interrupted: view.possibly_interrupted,
            run_dir: None,
            remote_artifacts,
        })
    }

    fn request_window(
        &mut self,
        run_id: &str,
        step: Option<u64>,
        trace: Option<u64>,
        session_entry: Option<u64>,
        session_event: Option<u64>,
    ) {
        let Provider::Remote(remote) = self;
        if let Some(cursor) = step {
            remote.request_page(run_id, PageKind::Steps, cursor);
            remote.request_page(run_id, PageKind::TraceAtStep, cursor);
        }
        if let Some(cursor) = trace {
            remote.request_page(run_id, PageKind::Trace, cursor);
        }
        if let Some(cursor) = session_entry {
            remote.request_page(run_id, PageKind::SessionEntries, cursor);
        }
        if let Some(cursor) = session_event {
            remote.request_page(run_id, PageKind::SessionEvents, cursor);
        }
    }

    fn request_info_window(
        &mut self,
        run_id: &str,
        settings: Option<u64>,
        follow_ups: Option<u64>,
        updates: Option<u64>,
    ) {
        let Provider::Remote(remote) = self;
        if let Some(cursor) = settings {
            remote.request_page(run_id, PageKind::Settings, cursor);
        }
        if let Some(cursor) = follow_ups {
            remote.request_page(run_id, PageKind::FollowUps, cursor);
        }
        if let Some(cursor) = updates {
            remote.request_page(run_id, PageKind::Updates, cursor);
        }
    }

    fn request_artifacts(&mut self, run_id: &str, paths: &[String]) {
        let Provider::Remote(remote) = self;
        for path in paths {
            remote.request_artifact(run_id, path);
        }
    }

    fn session_binding(&mut self, run_id: &str) -> Option<Value> {
        let Provider::Remote(remote) = self;
        remote.view(run_id)?.session_binding.clone()
    }

    fn send_command(&self, operation: &str, run_id: &str) {
        let Provider::Remote(remote) = self;
        remote.send_command(operation, run_id);
    }

    fn command_pending(&self, run_id: &str) -> bool {
        let Provider::Remote(remote) = self;
        remote.command_pending(run_id)
    }

    fn take_command_results(&self) -> Vec<(ClientRequest, CommandOutcome)> {
        let Provider::Remote(remote) = self;
        remote.take_command_results()
    }
}

/// Which screen is shown: every run, or one run and nothing else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Screen {
    Runs,
    Run,
}

/// The panels of the run screen. The one with keyboard focus is also the one
/// `M` maximizes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Panel {
    /// Every stage of the workflow.
    Stages,
    /// The whole workflow drawn as boxes.
    Graph,
    /// The selected stage, under the stage list once Enter opens it.
    Details,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InspectorTab {
    Details,
    Trace,
    Conversation,
    Info,
}

impl InspectorTab {
    fn next(self) -> Self {
        match self {
            InspectorTab::Details => InspectorTab::Trace,
            InspectorTab::Trace => InspectorTab::Conversation,
            InspectorTab::Conversation => InspectorTab::Info,
            InspectorTab::Info => InspectorTab::Details,
        }
    }

    fn index(self) -> usize {
        match self {
            InspectorTab::Details => 0,
            InspectorTab::Trace => 1,
            InspectorTab::Conversation => 2,
            InspectorTab::Info => 3,
        }
    }

    const ALL: [Self; 4] = [Self::Details, Self::Trace, Self::Conversation, Self::Info];

    fn title(self) -> &'static str {
        match self {
            InspectorTab::Details => "Details",
            InspectorTab::Trace => "Trace",
            InspectorTab::Conversation => "Conversation",
            InspectorTab::Info => "Info",
        }
    }

    fn symbol(self) -> &'static str {
        match self {
            InspectorTab::Details => "▸",
            InspectorTab::Trace => "≡",
            InspectorTab::Conversation => "●",
            InspectorTab::Info => "ⓘ",
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct InspectorTabHit {
    rect: Rect,
    tab: InspectorTab,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TraceScope {
    SelectedAttempt,
    ReplayVisible,
    LoadedPage,
}

impl TraceScope {
    fn next(self) -> Self {
        match self {
            Self::SelectedAttempt => Self::ReplayVisible,
            Self::ReplayVisible => Self::LoadedPage,
            Self::LoadedPage => Self::SelectedAttempt,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::SelectedAttempt => "selected attempt",
            Self::ReplayVisible => "replay visible",
            Self::LoadedPage => "loaded page",
        }
    }
}

/// A left-button press in the graph pane: a click selects, a drag pans.
#[derive(Clone, Copy)]
struct GraphDrag {
    start_x: u16,
    start_y: u16,
    origin_x: i64,
    origin_y: i64,
}

#[derive(Clone, PartialEq, Eq)]
struct GraphCacheKey {
    run_id: String,
    graph_revision: u64,
    replay_position: i64,
    graph_cursor: u64,
    at_latest: bool,
    /// `None` for the stage list, which has no box size.
    node_style: Option<GraphNodeStyle>,
    elapsed_second: i64,
}

struct GraphCache<T> {
    key: GraphCacheKey,
    content: Option<T>,
}

fn cached_graph<T>(
    cache: &mut Option<GraphCache<T>>,
    key: GraphCacheKey,
    projection_ready: bool,
    render: impl FnOnce() -> Option<T>,
) -> Option<&T> {
    if projection_ready && cache.as_ref().is_none_or(|entry| entry.key != key) {
        *cache = Some(GraphCache {
            key: key.clone(),
            content: render(),
        });
    }
    // Keep drawing the same graph while the server loads a new replay position.
    cache
        .as_ref()
        .filter(|entry| entry.key.run_id == key.run_id && entry.key.node_style == key.node_style)
        .and_then(|entry| entry.content.as_ref())
}

/// The box size picked for one run and one graph panel size. It is kept, so
/// replay and live updates never change the size of the boxes.
struct FittedStyle {
    run_id: String,
    viewport: (usize, usize),
    style: GraphNodeStyle,
}

/// The biggest box size that shows the whole graph. When none does, small
/// boxes: they keep the shape readable and the view follows the selection.
fn fitting_style(
    viewport: (usize, usize),
    size: impl Fn(GraphNodeStyle) -> Option<(usize, usize)>,
) -> Option<GraphNodeStyle> {
    for style in [GraphNodeStyle::Box, GraphNodeStyle::Small] {
        let (width, height) = size(style)?;
        if width <= viewport.0 && height <= viewport.1 {
            return Some(style);
        }
    }
    Some(GraphNodeStyle::Small)
}

/// Where each panel goes. A panel that is not on screen gets an empty area.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct RunPanels {
    stages: Rect,
    graph: Rect,
    details: Rect,
}

/// Two panels until Enter opens the details, then three. The graph never
/// changes size or place when the details open or close.
fn run_panels(
    main: Rect,
    focus: Panel,
    maximized: bool,
    details_open: bool,
    stage_lines: usize,
) -> RunPanels {
    let mut panels = RunPanels::default();
    let stacked = main.width < STACK_BELOW_WIDTH;
    if maximized || (stacked && focus == Panel::Graph) {
        match focus {
            Panel::Stages => panels.stages = main,
            Panel::Graph => panels.graph = main,
            Panel::Details => panels.details = main,
        }
        return panels;
    }
    let column = if stacked {
        main
    } else {
        Rect {
            width: stage_column_width(main.width),
            ..main
        }
    };
    if !stacked {
        panels.graph = Rect {
            x: main.x + column.width,
            width: main.width - column.width,
            ..main
        };
    }
    panels.stages = column;
    if details_open {
        let wanted = (stage_lines as u16).saturating_add(2);
        let most = (main.height * 2 / 5).max(main.height.min(5));
        panels.stages.height = wanted.min(most);
        panels.details = Rect {
            y: main.y + panels.stages.height,
            height: main.height - panels.stages.height,
            ..column
        };
    }
    panels
}

fn stage_column_width(width: u16) -> u16 {
    (width * 2 / 5).clamp(STAGES_MIN_WIDTH, STAGES_MAX_WIDTH)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TemporalDelay {
    Ready(Duration),
    Pending(u64),
    Invalid,
}

struct App {
    provider: Provider,
    screen: Screen,
    selected_run: Option<String>,
    runs_scroll: usize,
    focus: Panel,
    /// The focused panel fills the screen.
    maximized: bool,
    /// The details panel is on screen, under the stage list.
    details_open: bool,
    /// The panel that gets focus back when the details close.
    details_from: Panel,
    /// Workflow replay position: `None` = live/latest; `Some(i)` = after step i.
    replay: Option<i64>,
    /// Temporal replay position: `None` = newest event; `Some(-1)` = before
    /// capture; other values are zero-based session-event indices.
    temporal_replay: Option<i64>,
    playing: bool,
    last_play_step: Instant,
    playback_speed_index: usize,
    /// Box size picked with `+`/`-`; `None` picks the biggest that fits.
    node_style: Option<GraphNodeStyle>,
    fitted_style: Option<FittedStyle>,
    follow: bool,
    /// Canvas coordinate shown at the viewport's top-left. Negative origins
    /// provide the padding needed to truly center edge nodes and small graphs.
    graph_offset: (i64, i64),
    /// The user panned the graph: leave it there until the selection moves.
    graph_panned: bool,
    graph_nodes: Vec<NodeBounds>,
    /// First stage list line on screen, and whether the wheel moved it.
    stages_scroll: i64,
    stages_panned: bool,
    stage_bounds: Vec<NodeBounds>,
    /// The selected stage, in every panel; may be one that has not run yet.
    focused_node: Option<String>,
    /// The attempt of `focused_node` the details show. `None`
    /// shows the step's latest attempt at the replay position.
    inspected_attempt: Option<String>,
    /// A run just opened: once its steps load, a finished run selects its
    /// first step so reading starts at the top.
    open_at_first_step: bool,
    /// Attempt whose artifacts were last requested for the details column.
    artifacts_requested: Option<String>,
    /// Artifact paths the last frame wants loaded, sent after the frame.
    pending_artifacts: Option<(String, Vec<String>)>,
    rows_cache: Option<GraphCache<Vec<GraphRow>>>,
    graph_cache: Option<GraphCache<RenderedGraph>>,
    dragging: Option<GraphDrag>,
    tab: InspectorTab,
    inspector_scroll: usize,
    inspector_scrolls: [usize; 4],
    trace_scope: TraceScope,
    trace_selected: usize,
    trace_payload_expanded: bool,
    conversation_follow: bool,
    conversation_selected: usize,
    conversation_payload_expanded: bool,
    palette: Palette,
    theme_config: ThemeConfig,
    theme_config_path: std::path::PathBuf,
    theme_picker: Option<theme_picker::ThemePicker>,
    theme_diagnostic: Option<String>,
    run_filter: run_filter::RunFilter,
    /// `/` on the run screen: jump to the first step whose id contains the text.
    node_search: run_filter::RunFilter,
    help: Option<help::HelpState>,
    trace_picker: Option<trace_picker::TracePicker>,
    cancel_confirm: Option<run_command::CancelConfirm>,
    notice: Option<Notice>,
    /// Program to run in the foreground once the current key is handled.
    external: Option<external_launch::ExternalAction>,
    /// Pane rectangles from the last draw, for mouse routing.
    frame_rect: Rect,
    /// The run list (run list screen).
    run_list_rect: Rect,
    timeline: timeline::TimelineGeometry,
    stages_rect: Rect,
    graph_rect: Rect,
    /// The details panel.
    inspector_rect: Rect,
    inspector_tab_hits: Vec<InspectorTabHit>,
    quit: bool,
}

pub fn run_local(socket_path: &Path, cli_theme: Option<&str>) -> Result<()> {
    let remote = RemoteRuns::connect_local(socket_path)?;
    run_app(Provider::Remote(remote), Screen::Runs, None, cli_theme)
}

pub fn run_single(socket_path: &Path, run_id: &str, cli_theme: Option<&str>) -> Result<()> {
    let mut remote = RemoteRuns::connect_local(socket_path)?;
    remote.watch(run_id);
    run_app(
        Provider::Remote(remote),
        Screen::Run,
        Some(run_id.to_owned()),
        cli_theme,
    )
}

/// Render one complete run view without taking over the terminal.
pub fn render_single_once(
    socket_path: &Path,
    run_id: &str,
    cli_theme: Option<&str>,
) -> Result<String> {
    let mut remote = RemoteRuns::connect_local(socket_path)?;
    remote.watch(run_id);
    let deadline = Instant::now() + ONCE_TIMEOUT;
    loop {
        if remote.view(run_id).is_some() {
            break;
        }
        if let Some(error) = remote.view_error(run_id) {
            anyhow::bail!(error);
        }
        if let Some(error) = remote.error() {
            anyhow::bail!(error);
        }
        if Instant::now() >= deadline {
            anyhow::bail!("timed out waiting for workflow run {run_id}");
        }
        thread::sleep(Duration::from_millis(50));
    }

    let resolved_theme = theme::resolve(cli_theme);
    let app = create_app(
        Provider::Remote(remote),
        Screen::Run,
        Some(run_id.to_owned()),
        resolved_theme,
    );
    render_app_once(app, ONCE_WIDTH, ONCE_HEIGHT)
}

pub fn run_remote(url: &str, cli_theme: Option<&str>) -> Result<()> {
    let remote = RemoteRuns::connect(url)?;
    run_app(Provider::Remote(remote), Screen::Runs, None, cli_theme)
}

fn run_app(
    provider: Provider,
    screen: Screen,
    initial_run: Option<String>,
    cli_theme: Option<&str>,
) -> Result<()> {
    let resolved_theme = theme::resolve(cli_theme);
    let mut terminal = ratatui::init();
    if let Err(error) = crossterm::execute!(std::io::stdout(), EnableMouseCapture) {
        ratatui::restore();
        return Err(error.into());
    }
    external_launch::enable_distinct_keys();
    let result = event_loop(&mut terminal, provider, screen, initial_run, resolved_theme);
    external_launch::disable_distinct_keys();
    let _ = crossterm::execute!(std::io::stdout(), DisableMouseCapture);
    ratatui::restore();
    result
}

fn event_loop(
    terminal: &mut ratatui::DefaultTerminal,
    provider: Provider,
    screen: Screen,
    initial_run: Option<String>,
    resolved_theme: theme::ResolvedTheme,
) -> Result<()> {
    let mut app = create_app(provider, screen, initial_run, resolved_theme);

    while !app.quit {
        app.provider.tick();
        app.take_command_results();
        let summaries = app.provider.summaries();
        let visible = run_filter::visible(&summaries, &app.run_filter);
        let selected_available = visible
            .iter()
            .any(|summary| Some(&summary.run_id) == app.selected_run.as_ref());
        app.selected_run = reconcile_selected_run(
            app.selected_run.take(),
            visible.first().map(|summary| summary.run_id.as_str()),
            selected_available,
            app.screen == Screen::Runs,
        );
        // Only the open run is watched; the run list needs summaries only.
        if app.screen == Screen::Run {
            if let Some(run_id) = app.selected_run.clone() {
                app.provider.ensure_watch(&run_id);
            }
            app.ensure_step_window();
            app.ensure_replay_window();
            app.advance_playback();
        }
        terminal.draw(|frame| draw(frame, &mut app, &summaries))?;
        app.send_pending_artifacts();

        if crossterm::event::poll(Duration::from_millis(120))? {
            match crossterm::event::read()? {
                Event::Key(key) if key.kind != KeyEventKind::Release => {
                    handle_key(&mut app, &summaries, key);
                    if let Some(action) = app.external.take() {
                        app.launch_external(terminal, &action);
                    }
                }
                Event::Mouse(mouse) => handle_mouse(&mut app, &summaries, mouse),
                _ => {}
            }
        }
    }
    Ok(())
}

fn create_app(
    provider: Provider,
    screen: Screen,
    initial_run: Option<String>,
    resolved_theme: theme::ResolvedTheme,
) -> App {
    App {
        provider,
        screen,
        selected_run: initial_run,
        runs_scroll: 0,
        focus: Panel::Stages,
        maximized: false,
        details_open: false,
        details_from: Panel::Stages,
        replay: None,
        temporal_replay: None,
        playing: false,
        last_play_step: Instant::now(),
        playback_speed_index: 0,
        node_style: None,
        fitted_style: None,
        follow: true,
        graph_offset: (0, 0),
        graph_panned: false,
        graph_nodes: Vec::new(),
        stages_scroll: 0,
        stages_panned: false,
        stage_bounds: Vec::new(),
        focused_node: None,
        inspected_attempt: None,
        open_at_first_step: true,
        artifacts_requested: None,
        pending_artifacts: None,
        rows_cache: None,
        graph_cache: None,
        dragging: None,
        tab: InspectorTab::Details,
        inspector_scroll: 0,
        inspector_scrolls: [0; 4],
        trace_scope: TraceScope::SelectedAttempt,
        trace_selected: 0,
        trace_payload_expanded: false,
        conversation_follow: true,
        conversation_selected: 0,
        conversation_payload_expanded: false,
        palette: resolved_theme.palette,
        theme_config: resolved_theme.config,
        theme_config_path: resolved_theme.config_path,
        theme_picker: None,
        theme_diagnostic: resolved_theme.diagnostics.into_iter().next(),
        run_filter: run_filter::RunFilter::new(),
        node_search: run_filter::RunFilter::new(),
        help: None,
        trace_picker: None,
        cancel_confirm: None,
        notice: None,
        external: None,
        frame_rect: Rect::default(),
        run_list_rect: Rect::default(),
        timeline: timeline::TimelineGeometry::default(),
        stages_rect: Rect::default(),
        graph_rect: Rect::default(),
        inspector_rect: Rect::default(),
        inspector_tab_hits: Vec::new(),
        quit: false,
    }
}

fn render_app_once(mut app: App, width: u16, height: u16) -> Result<String> {
    app.provider.tick();
    let summaries = app.provider.summaries();
    if let Some(run_id) = app.selected_run.clone() {
        app.provider.ensure_watch(&run_id);
    }
    app.ensure_step_window();
    app.ensure_replay_window();

    let backend = TestBackend::new(width, height);
    let mut terminal = Terminal::new(backend)?;
    terminal.draw(|frame| draw(frame, &mut app, &summaries))?;
    let lines = terminal
        .backend()
        .buffer()
        .content
        .chunks(width as usize)
        .map(|row| {
            row.iter()
                .map(|cell| cell.symbol())
                .collect::<String>()
                .trim_end()
                .to_owned()
        })
        .collect::<Vec<_>>();
    Ok(lines.join("\n").trim_end().to_owned())
}

fn reconcile_selected_run(
    selected_run: Option<String>,
    first_available_run: Option<&str>,
    selected_available: bool,
    allow_reselection: bool,
) -> Option<String> {
    if allow_reselection && (selected_run.is_none() || !selected_available) {
        first_available_run.map(str::to_owned)
    } else {
        selected_run
    }
}

impl App {
    fn ensure_step_window(&mut self) {
        let Some(run_id) = self.selected_run.clone() else {
            return;
        };
        let cursor = match self.replay {
            Some(position) if position >= 0 => position as u64,
            Some(_) => return,
            // Back at latest after replay, the graph can still hold a replay
            // page's cursor. Ask for the latest step's projection again.
            None => {
                let Some(data) = self.provider.data(&run_id) else {
                    return;
                };
                let total = data.step_total;
                if total == 0 || data.graph_cursor + 1 == total {
                    return;
                }
                total - 1
            }
        };
        let loaded = self.provider.data(&run_id).is_some_and(|data| {
            step_projection_contains(
                cursor,
                data.graph_cursor,
                data.step_start,
                data.state.steps.len(),
            )
        });
        if !loaded {
            self.provider
                .request_window(&run_id, Some(cursor), None, None, None);
        }
    }

    fn ensure_replay_window(&mut self) {
        let (Some(run_id), Some(position)) = (
            self.selected_run.clone(),
            self.temporal_replay.filter(|value| *value >= 0),
        ) else {
            return;
        };
        let cursor = position as u64;
        let loaded = self.provider.data(&run_id).is_some_and(|data| {
            cursor >= data.session_event_start
                && cursor < data.session_event_start + data.session_events.len() as u64
        });
        if loaded {
            self.sync_step_to_temporal();
        } else {
            self.provider
                .request_window(&run_id, None, None, Some(cursor), Some(cursor));
        }
    }

    fn replay_counts(&mut self) -> (i64, i64, bool) {
        let Some(run_id) = self.selected_run.clone() else {
            return (0, 0, false);
        };
        self.provider
            .data(&run_id)
            .map(|data| {
                (
                    data.step_total as i64,
                    data.session_event_total as i64,
                    data.live,
                )
            })
            .unwrap_or((0, 0, false))
    }

    fn temporal_delay(&mut self, current: i64, speed: u32) -> TemporalDelay {
        let Some(run_id) = self.selected_run.clone() else {
            return TemporalDelay::Invalid;
        };
        let delay = self
            .provider
            .data(&run_id)
            .map_or(TemporalDelay::Invalid, |data| {
                temporal_delay_from_page(
                    data.session_events,
                    data.session_event_start,
                    current,
                    speed,
                )
            });
        if let TemporalDelay::Pending(cursor) = delay {
            self.provider
                .request_window(&run_id, None, None, Some(cursor), Some(cursor));
        }
        delay
    }

    fn sync_step_to_temporal(&mut self) {
        let Some(position) = self.temporal_replay else {
            return;
        };
        if position < 0 {
            self.replay = Some(-1);
            return;
        }
        let Some(run_id) = self.selected_run.clone() else {
            return;
        };
        let selected = {
            let Some(data) = self.provider.data(&run_id) else {
                return;
            };
            let Ok(position) = u64::try_from(position) else {
                return;
            };
            let Some(local) = position.checked_sub(data.session_event_start) else {
                return;
            };
            let Some(event) = data.session_events.get(local as usize) else {
                return;
            };
            event_step_index(&data.state.steps, data.step_start, event)
        };
        self.replay = Some(selected);
    }

    fn advance_playback(&mut self) {
        if !self.playing {
            return;
        }
        let speed = u32::from(timeline::PLAYBACK_SPEEDS[self.playback_speed_index]);
        let (steps, temporal_events, live) = self.replay_counts();
        if temporal_events > 0 {
            // Consume every event due on the timestamp clock, including ties,
            // without letting one UI frame monopolize the terminal.
            for _ in 0..256 {
                let current = self.temporal_replay.unwrap_or(-1);
                if current + 1 >= temporal_events {
                    if !live {
                        self.rejoin_live();
                    }
                    return;
                }
                let interval = match self.temporal_delay(current, speed) {
                    TemporalDelay::Ready(interval) => interval,
                    TemporalDelay::Pending(_) => return,
                    TemporalDelay::Invalid => {
                        self.playing = false;
                        return;
                    }
                };
                if self.last_play_step.elapsed() < interval {
                    return;
                }
                self.last_play_step += interval;
                self.temporal_replay = Some(current + 1);
                self.sync_step_to_temporal();
            }
            return;
        }
        let interval = PLAY_STEP_INTERVAL / speed;
        if self.last_play_step.elapsed() < interval {
            return;
        }
        self.last_play_step = Instant::now();
        match self.replay {
            Some(position) if position + 1 < steps => self.replay = Some(position + 1),
            _ => self.rejoin_live(),
        }
    }

    fn rejoin_live(&mut self) {
        self.replay = None;
        self.temporal_replay = None;
        self.playing = false;
        self.follow = true;
        self.conversation_follow = true;
    }

    fn slower_playback(&mut self) {
        self.playback_speed_index = self.playback_speed_index.saturating_sub(1);
    }

    fn faster_playback(&mut self) {
        self.playback_speed_index =
            (self.playback_speed_index + 1).min(timeline::PLAYBACK_SPEEDS.len() - 1);
    }

    fn move_to_start(&mut self) {
        self.replay = Some(-1);
        let (_, temporal_events, _) = self.replay_counts();
        self.temporal_replay = (temporal_events > 0).then_some(-1);
        self.playing = false;
        self.follow = true;
    }

    fn apply_timeline_action(&mut self, action: timeline::TimelineAction) {
        match action {
            timeline::TimelineAction::Start => self.move_to_start(),
            timeline::TimelineAction::Previous => self.step_back(),
            timeline::TimelineAction::TogglePlayback => {
                if self.replay.is_none() && self.temporal_replay.is_none() {
                    self.move_to_start();
                }
                self.playing = !self.playing;
                self.last_play_step = Instant::now();
            }
            timeline::TimelineAction::Next => self.step_forward(),
            timeline::TimelineAction::Live => self.rejoin_live(),
            timeline::TimelineAction::Slower => self.slower_playback(),
            timeline::TimelineAction::Faster => self.faster_playback(),
        }
    }

    /// `[`: one workflow step back. Lands where that step finished, so the
    /// graph, timeline and conversation agree; the selection follows it.
    fn step_back(&mut self) {
        self.move_by_step(-1);
    }

    /// `]`: one workflow step forward; past the last step rejoins latest.
    fn step_forward(&mut self) {
        self.move_by_step(1);
    }

    fn move_by_step(&mut self, delta: i64) {
        let Some(run_id) = self.selected_run.clone() else {
            return;
        };
        let replay = self.replay;
        let target = {
            let Some(data) = self.provider.data(&run_id) else {
                return;
            };
            let steps = data.step_total as i64;
            let current = replay.unwrap_or(steps - 1);
            let target = (current + delta).max(-1);
            if delta > 0 && (replay.is_none() || target >= steps - 1) {
                None
            } else {
                let temporal = if target < 0 {
                    (data.session_event_total > 0).then_some(-1)
                } else {
                    target
                        .checked_sub(data.step_start as i64)
                        .and_then(|local| data.state.steps.get(local as usize))
                        .and_then(|step| attempt_event_position(&data, &step.attempt_id, target))
                };
                Some((target, temporal))
            }
        };
        match target {
            None => self.rejoin_live(),
            Some((target, temporal)) => {
                self.replay = Some(target);
                self.temporal_replay = temporal;
                self.playing = false;
                self.follow = true;
            }
        }
    }

    /// `r`: move replay to the moment the selected node's
    /// shown attempt finished. A node not reached at the replay position uses
    /// its first attempt in the whole run.
    fn replay_to_selected(&mut self) {
        let (Some(run_id), Some(node_id)) = (self.selected_run.clone(), self.focused_node.clone())
        else {
            return;
        };
        let wanted = self.inspected_attempt.clone();
        let replay = self.replay;
        let target = {
            let Some(data) = self.provider.data(&run_id) else {
                return;
            };
            let shown = visible_attempts(&data, &node_id, replay)
                .last()
                .map(|step| step.attempt_id.clone());
            let attempt_id = wanted.or(shown);
            let local = data.state.steps.iter().position(|step| {
                step.node_id == node_id
                    && attempt_id.as_deref().is_none_or(|id| step.attempt_id == id)
            });
            local.map(|local| {
                let index = data.step_start as i64 + local as i64;
                let temporal =
                    attempt_event_position(&data, &data.state.steps[local].attempt_id, index);
                (index, temporal, index >= data.step_total as i64 - 1)
            })
        };
        match target {
            None => {
                self.notice = Some(Notice::warn(format!("{node_id} never ran in this run")));
            }
            Some((_, _, true)) => self.rejoin_live(),
            Some((index, temporal, false)) => {
                self.replay = Some(index);
                self.temporal_replay = temporal;
                self.playing = false;
                self.follow = true;
            }
        }
    }

    /// `(`: one recorded session event back.
    fn event_back(&mut self) {
        let (steps, temporal_events, _) = self.replay_counts();
        if temporal_events > 0 {
            let current = self.temporal_replay.unwrap_or(temporal_events - 1);
            self.temporal_replay = Some((current - 1).max(-1));
            self.sync_step_to_temporal();
        } else {
            let current = self.replay.unwrap_or(steps - 1);
            self.replay = Some((current - 1).max(-1));
        }
        self.playing = false;
    }

    /// `)`: one recorded session event forward.
    fn event_forward(&mut self) {
        let (steps, temporal_events, _) = self.replay_counts();
        if temporal_events > 0 {
            match self.temporal_replay {
                Some(position) if position + 1 >= temporal_events => self.rejoin_live(),
                Some(position) => {
                    self.temporal_replay = Some(position + 1);
                    self.sync_step_to_temporal();
                }
                None => {}
            }
        } else {
            match self.replay {
                Some(position) if position + 1 >= steps => self.rejoin_live(),
                Some(position) => self.replay = Some(position + 1),
                None => {}
            }
        }
        self.playing = false;
    }

    fn select_inspector_tab(&mut self, tab: InspectorTab) {
        self.inspector_scrolls[self.tab.index()] = self.inspector_scroll;
        self.tab = tab;
        self.inspector_scroll = self.inspector_scrolls[tab.index()];
    }

    fn page_info(&mut self, direction: i64) {
        let Some(run_id) = self.selected_run.clone() else {
            return;
        };
        let cursors = {
            let Some(data) = self.provider.data(&run_id) else {
                return;
            };
            let follow_up_len = data
                .follow_up_queue
                .and_then(|queue| queue.get("items"))
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            let settings = next_page_cursor(
                data.settings_start,
                data.settings_total,
                data.settings_scopes.len(),
                direction,
            );
            let follow_ups = next_page_cursor(
                data.follow_up_start,
                data.follow_up_total,
                follow_up_len,
                direction,
            );
            let updates = next_page_cursor(
                data.update_start,
                data.update_total,
                data.state.updates.as_ref().map_or(0, Vec::len),
                direction,
            );
            (settings, follow_ups, updates)
        };
        if cursors.0.is_some() || cursors.1.is_some() || cursors.2.is_some() {
            self.provider
                .request_info_window(&run_id, cursors.0, cursors.1, cursors.2);
            self.inspector_scroll = 0;
        }
    }

    /// Load the artifacts the last frame's details column refers to.
    fn send_pending_artifacts(&mut self) {
        if let Some((run_id, paths)) = self.pending_artifacts.take() {
            if !paths.is_empty() {
                self.provider.request_artifacts(&run_id, &paths);
            }
        }
    }

    fn request_conversation_artifacts(&mut self) {
        let Some(run_id) = self.selected_run.clone() else {
            return;
        };
        let paths = {
            let Some(data) = self.provider.data(&run_id) else {
                return;
            };
            let mut paths = Vec::new();
            for value in data.session_events.iter().chain(data.session_entries) {
                collect_artifact_paths(value, &mut paths);
            }
            if let Some(checkpoint) = data.session_replay_checkpoint.as_ref() {
                collect_artifact_paths(checkpoint, &mut paths);
            }
            paths.sort();
            paths.dedup();
            paths
        };
        self.provider.request_artifacts(&run_id, &paths);
    }

    /// Move the selection within the runs the filter shows.
    fn select_run(&mut self, summaries: &[RunSummary], delta: i64) {
        let runs = run_filter::visible(summaries, &self.run_filter);
        if runs.is_empty() {
            return;
        }
        let current = runs
            .iter()
            .position(|summary| Some(&summary.run_id) == self.selected_run.as_ref())
            .unwrap_or(0) as i64;
        let next = (current + delta).clamp(0, runs.len() as i64 - 1) as usize;
        self.select_run_id(runs[next].run_id.clone());
    }

    /// Keep the selection on a run the filter still shows.
    fn reconcile_filtered_selection(&mut self, summaries: &[RunSummary]) {
        let runs = run_filter::visible(summaries, &self.run_filter);
        if let Some(run_id) = run_filter::reconcile_selection(&runs, self.selected_run.as_deref()) {
            self.select_run_id(run_id);
        }
    }

    fn selected_summary<'a>(&self, summaries: &'a [RunSummary]) -> Option<&'a RunSummary> {
        summaries
            .iter()
            .find(|summary| Some(&summary.run_id) == self.selected_run.as_ref())
    }

    fn toggle_selected_run(&mut self, summaries: &[RunSummary]) {
        let Some(run) = self.selected_summary(summaries) else {
            return;
        };
        match run_command::toggle_op(&run.display.controls) {
            Some(op) => self.send_run_command(op, &run.run_id),
            None => {
                self.notice = Some(Notice::warn(run_command::no_control_notice(
                    run.display.status.label(),
                    &run.display.controls,
                )));
            }
        }
    }

    fn begin_cancel(&mut self, summaries: &[RunSummary]) {
        let Some(run) = self.selected_summary(summaries) else {
            return;
        };
        self.cancel_confirm = run_command::CancelConfirm::begin(
            &run.display.controls,
            &run.run_id,
            &run.workflow_name,
        );
        if self.cancel_confirm.is_none() {
            self.notice = Some(Notice::warn(format!(
                "cannot cancel ({})",
                run.display.status.label()
            )));
        }
    }

    fn send_run_command(&mut self, op: RunOp, run_id: &str) {
        if !self.provider.command_pending(run_id) {
            self.provider.send_command(op.operation(), run_id);
        }
        self.notice = Some(Notice::info(op.busy()));
    }

    fn take_command_results(&mut self) {
        for (request, outcome) in self.provider.take_command_results() {
            let Some(op) = [RunOp::Pause, RunOp::Resume, RunOp::Cancel]
                .into_iter()
                .find(|op| op.operation() == request.operation)
            else {
                continue;
            };
            let text = run_command::outcome_notice(op, &outcome.outcome, outcome.error.as_deref());
            self.notice = Some(if outcome.is_success() {
                Notice::info(text)
            } else {
                Notice::error(text)
            });
        }
    }

    fn open_traces(&mut self) {
        let Some(run_id) = self.selected_run.clone() else {
            return;
        };
        let binding = self.provider.session_binding(&run_id);
        match trace_match::traces_for_binding(binding.as_ref()) {
            Err(error) => self.notice = Some(Notice::error(error)),
            Ok(mut records) if records.len() == 1 => {
                let trace_id = records.remove(0).id;
                self.external = Some(external_launch::ExternalAction::Traces { trace_id });
            }
            Ok(records) if records.is_empty() => {
                self.notice = Some(Notice::warn("no traces match this run's Pi session"));
            }
            Ok(records) => self.trace_picker = Some(trace_picker::TracePicker::new(records)),
        }
    }

    fn edit_source(&mut self) {
        let Some(run_id) = self.selected_run.clone() else {
            return;
        };
        let path = self
            .provider
            .data(&run_id)
            .and_then(|data| match &data.state.workflow_source {
                Some(WorkflowSource::File { path, .. }) => Some(path.clone()),
                _ => None,
            });
        match path {
            Some(path) if std::path::Path::new(&path).is_file() => {
                self.external = Some(external_launch::ExternalAction::Edit { path })
            }
            Some(path) => {
                self.notice = Some(Notice::warn(format!("workflow source is gone: {path}")))
            }
            None => self.notice = Some(Notice::warn("run has no workflow source file")),
        }
    }

    fn launch_external(
        &mut self,
        terminal: &mut ratatui::DefaultTerminal,
        action: &external_launch::ExternalAction,
    ) {
        let visual = std::env::var("VISUAL").ok();
        let editor = std::env::var("EDITOR").ok();
        let mut command =
            external_launch::build_command(action, visual.as_deref(), editor.as_deref());
        let program = external_launch::program_name(action, visual.as_deref(), editor.as_deref());
        match external_launch::run_external(terminal, &mut command) {
            Ok(status) if status.success() => {}
            Ok(status) => {
                self.notice = Some(Notice::warn(format!("{program} exited with {status}")));
            }
            Err(error) => {
                self.notice = Some(Notice::error(external_launch::failure_notice(
                    &error, &program,
                )));
            }
        }
    }

    fn copy_run_id(&mut self) {
        let Some(run_id) = self.selected_run.clone() else {
            return;
        };
        self.notice = Some(match clipboard::copy(&run_id) {
            Ok(()) => Notice::info(clipboard::copied_notice(&run_id)),
            Err(error) => Notice::error(error),
        });
    }

    fn stage_rows(&self) -> Vec<GraphRow> {
        self.rows_cache
            .as_ref()
            .and_then(|cache| cache.content.clone())
            .unwrap_or_default()
    }

    /// `n`/`N` everywhere, and the left/right arrows in the stages and the
    /// details: the next or previous stage in the order the run took them. A
    /// stage that ran twice is visited twice. The replay position stays put.
    fn walk_steps(&mut self, forward: bool) {
        let Some(run_id) = self.selected_run.clone() else {
            return;
        };
        let replay = self.replay;
        let (stops, before, total) = {
            let Some(data) = self.provider.data(&run_id) else {
                return;
            };
            (walk_stops(&data, replay), data.step_start, data.step_total)
        };
        let current = node_walk::position(
            &stops,
            self.focused_node.as_deref(),
            self.inspected_attempt.as_deref(),
        );
        match node_walk::step(stops.len(), current, forward) {
            Some(index) => {
                let stop = stops[index].clone();
                self.select_stage(Some(stop.node_id));
                self.inspected_attempt = stop.attempt_id;
                self.inspector_scroll = 0;
            }
            None => {
                let text = match (stops.is_empty(), forward) {
                    (true, _) => "no stage has run yet".to_string(),
                    (_, true) if replay.is_some() => {
                        format!("the replay stands here; ] moves it on ({total} steps in all)")
                    }
                    (_, true) => "this is the last step of the run".to_string(),
                    (_, false) if before > 0 => {
                        "earlier steps are not loaded; [ rewinds to them".to_string()
                    }
                    (_, false) => "this is the first step of the run".to_string(),
                };
                self.notice = Some(Notice::info(text));
            }
        }
    }

    /// Select a stage in every panel without moving the replay position. The
    /// details show its latest attempt at that position.
    fn select_stage(&mut self, node_id: Option<String>) {
        let Some(node_id) = node_id else {
            return;
        };
        if self.focused_node.as_deref() != Some(node_id.as_str()) {
            self.inspected_attempt = None;
            self.inspector_scroll = 0;
        }
        self.focused_node = Some(node_id);
        self.follow = false;
        self.graph_panned = false;
        self.stages_panned = false;
    }

    fn graph_viewport(&self) -> (usize, usize) {
        viewport_of(self.graph_rect)
    }

    fn pan_graph(&mut self, dx: i64, dy: i64) {
        let (x, y) = self.graph_offset;
        self.graph_offset = (x + dx, y + dy);
        self.graph_panned = true;
        self.follow = false;
    }

    /// `+`/`-`: the next bigger or smaller box size.
    fn resize_boxes(&mut self, bigger: bool) {
        let fitted = self.fitted_style.as_ref().map(|fitted| fitted.style);
        let current = self.node_style.or(fitted).unwrap_or(GraphNodeStyle::Small);
        let index = GRAPH_STYLES
            .iter()
            .position(|style| *style == current)
            .unwrap_or(0);
        let next = if bigger {
            index.saturating_sub(1)
        } else {
            (index + 1).min(GRAPH_STYLES.len() - 1)
        };
        self.node_style = Some(GRAPH_STYLES[next]);
        self.graph_panned = false;
    }

    /// Run list: open the selected run on the run screen.
    fn open_selected_run(&mut self) {
        if self.selected_run.is_none() {
            return;
        }
        self.screen = Screen::Run;
        self.reset_panels();
        self.open_at_first_step = true;
    }

    /// A run opens on two panels, the stages focused, the whole graph fitted.
    fn reset_panels(&mut self) {
        self.focus = Panel::Stages;
        self.maximized = false;
        self.details_open = false;
        self.details_from = Panel::Stages;
        self.node_style = None;
        self.graph_offset = (0, 0);
        self.graph_panned = false;
        self.stages_scroll = 0;
        self.stages_panned = false;
    }

    /// One column: the graph is on screen only while it has focus.
    fn stacked(&self) -> bool {
        self.frame_rect.width < STACK_BELOW_WIDTH
    }

    /// Esc on the run screen: leave a maximized panel first, then the
    /// details, then the run.
    fn go_back(&mut self) {
        if self.screen != Screen::Run {
            return;
        }
        if self.maximized || (self.stacked() && self.focus == Panel::Graph) {
            self.restore_panels();
        } else if self.details_open {
            self.close_details();
        } else {
            self.screen = Screen::Runs;
            self.playing = false;
        }
    }

    /// Enter: the selected stage's details, under the stage list. From a
    /// maximized graph this goes back to the panels, so the details never
    /// cover the graph.
    fn open_details(&mut self) {
        if !self.details_open {
            self.details_open = true;
            self.inspector_scroll = 0;
        }
        if self.focus != Panel::Details {
            self.details_from = self.focus;
            self.maximized = false;
        }
        self.focus = Panel::Details;
    }

    fn close_details(&mut self) {
        self.details_open = false;
        if self.focus == Panel::Details {
            self.focus = self.details_from;
            self.maximized = false;
        }
    }

    fn restore_panels(&mut self) {
        self.maximized = false;
        if self.stacked() && self.focus == Panel::Graph {
            self.focus = Panel::Stages;
        }
    }

    /// `M`: the focused panel fills the screen, or goes back.
    fn toggle_maximized(&mut self) {
        if self.maximized {
            self.restore_panels();
        } else {
            self.maximized = true;
        }
    }

    /// Ctrl+1/2/3 and `z`: maximize that panel, or restore it.
    fn toggle_panel(&mut self, panel: Panel) {
        if self.maximized && self.focus == panel {
            self.restore_panels();
            return;
        }
        if panel == Panel::Details {
            self.open_details();
        }
        self.focus = panel;
        self.maximized = true;
    }

    /// Tab: the next panel. A maximized view shows that panel instead.
    fn cycle_focus(&mut self, forward: bool) {
        let panels: &[Panel] = if self.details_open {
            &[Panel::Stages, Panel::Details, Panel::Graph]
        } else {
            &[Panel::Stages, Panel::Graph]
        };
        let index = panels
            .iter()
            .position(|panel| *panel == self.focus)
            .unwrap_or(0);
        let step = if forward { 1 } else { panels.len() - 1 };
        let next = panels[(index + step) % panels.len()];
        if next == Panel::Details {
            self.details_from = Panel::Stages;
        }
        self.focus = next;
    }

    /// Lines in half the details content, for Ctrl-d / Ctrl-u.
    fn details_half_page(&self) -> usize {
        (self.inspector_rect.height.saturating_sub(4) / 2).max(1) as usize
    }

    fn select_run_id(&mut self, run_id: String) {
        if self.selected_run.as_deref() == Some(&run_id) {
            return;
        }
        self.selected_run = Some(run_id);
        self.replay = None;
        self.temporal_replay = None;
        self.playing = false;
        self.inspector_scroll = 0;
        self.inspector_scrolls = [0; 4];
        self.trace_selected = 0;
        self.trace_payload_expanded = false;
        self.conversation_follow = true;
        self.conversation_selected = 0;
        self.conversation_payload_expanded = false;
        self.follow = true;
        self.focused_node = None;
        self.inspected_attempt = None;
        self.artifacts_requested = None;
        self.reset_panels();
    }

    fn open_theme_picker(&mut self) {
        self.theme_picker = Some(theme_picker::ThemePicker::new(&self.palette));
    }

    fn preview_selected_theme(&mut self) {
        let Some(name) = self
            .theme_picker
            .as_ref()
            .map(|picker| picker.selected_name().to_string())
        else {
            return;
        };
        let (palette, diagnostics) = theme::palette_with_config(&name, &self.theme_config);
        self.palette = palette;
        if let Some(picker) = self.theme_picker.as_mut() {
            picker.error = diagnostics.into_iter().next();
        }
    }

    fn cancel_theme_picker(&mut self) {
        if let Some(picker) = self.theme_picker.take() {
            self.palette = picker.original_palette;
        }
    }

    fn apply_theme_picker(&mut self) {
        let Some(name) = self
            .theme_picker
            .as_ref()
            .map(|picker| picker.selected_name().to_string())
        else {
            return;
        };
        match theme::save_theme(&self.theme_config_path, &name) {
            Ok(()) => {
                self.theme_config.name = Some(name);
                self.theme_config.auto_switch = false;
                self.theme_picker = None;
                self.theme_diagnostic = None;
            }
            Err(error) => {
                if let Some(picker) = self.theme_picker.as_mut() {
                    picker.error = Some(sanitize_text(&format!("{error:#}")));
                }
            }
        }
    }
}

fn handle_theme_picker_key(app: &mut App, key: KeyEvent) {
    match key.code {
        KeyCode::Up | KeyCode::Char('k') => {
            if let Some(picker) = app.theme_picker.as_mut() {
                picker.move_previous();
            }
            app.preview_selected_theme();
        }
        KeyCode::Down | KeyCode::Char('j') => {
            if let Some(picker) = app.theme_picker.as_mut() {
                picker.move_next();
            }
            app.preview_selected_theme();
        }
        KeyCode::Enter => app.apply_theme_picker(),
        KeyCode::Esc => app.cancel_theme_picker(),
        _ => {}
    }
}

fn handle_key(app: &mut App, summaries: &[RunSummary], key: KeyEvent) {
    if key.code == KeyCode::Char('c') && key.modifiers.contains(KeyModifiers::CONTROL) {
        app.quit = true;
        return;
    }
    if app.theme_picker.is_some() {
        handle_theme_picker_key(app, key);
        return;
    }
    if let Some(state) = app.help.as_mut() {
        let popup = help::popup_rect(app.frame_rect);
        let total_rows = help::lines(popup.width.saturating_sub(2) as usize).len();
        let visible_rows = popup.height.saturating_sub(2) as usize;
        if state.handle_key(key, visible_rows, total_rows) == help::HelpOutcome::Close {
            app.help = None;
        }
        return;
    }
    if let Some(picker) = app.trace_picker.as_mut() {
        match picker.handle_key(key) {
            trace_picker::PickerOutcome::Pick(trace_id) => {
                app.trace_picker = None;
                app.external = Some(external_launch::ExternalAction::Traces { trace_id });
            }
            trace_picker::PickerOutcome::Close => app.trace_picker = None,
            trace_picker::PickerOutcome::Continue => {}
        }
        return;
    }
    if let Some(confirm) = app.cancel_confirm.take() {
        if confirm.handle_key(key) == run_command::ConfirmOutcome::Send {
            app.send_run_command(RunOp::Cancel, &confirm.run_id);
        }
        return;
    }
    if app.node_search.editing {
        match app.node_search.handle_key(key) {
            run_filter::FilterOutcome::Ignored => {}
            run_filter::FilterOutcome::Edited => {
                let rows = app.stage_rows();
                let target = graph_list::find(&rows, &app.node_search.text);
                app.select_stage(target);
                return;
            }
            run_filter::FilterOutcome::Kept | run_filter::FilterOutcome::Cleared => {
                app.node_search.text.clear();
                return;
            }
        }
    }
    if app.run_filter.editing {
        match app.run_filter.handle_key(key) {
            run_filter::FilterOutcome::Ignored => {}
            run_filter::FilterOutcome::Kept => return,
            run_filter::FilterOutcome::Edited | run_filter::FilterOutcome::Cleared => {
                app.reconcile_filtered_selection(summaries);
                return;
            }
        }
    }
    match key.code {
        KeyCode::Char('q') => app.quit = true,
        KeyCode::Char(',') => app.open_theme_picker(),
        KeyCode::Char('?') => app.help = Some(help::HelpState::new()),
        KeyCode::Char('p') => app.toggle_selected_run(summaries),
        KeyCode::Char('x') => app.begin_cancel(summaries),
        KeyCode::Char('o') => app.open_traces(),
        KeyCode::Char('e') => app.edit_source(),
        KeyCode::Char('y') => app.copy_run_id(),
        _ => match app.screen {
            Screen::Runs => handle_runs_key(app, summaries, key),
            Screen::Run => handle_run_key(app, key),
        },
    }
}

/// Keys on the run list screen.
fn handle_runs_key(app: &mut App, summaries: &[RunSummary], key: KeyEvent) {
    let shown = run_filter::visible(summaries, &app.run_filter).len() as i64;
    match key.code {
        KeyCode::Up | KeyCode::Char('k') => app.select_run(summaries, -1),
        KeyCode::Down | KeyCode::Char('j') => app.select_run(summaries, 1),
        KeyCode::PageUp => app.select_run(summaries, -10),
        KeyCode::PageDown => app.select_run(summaries, 10),
        KeyCode::Home | KeyCode::Char('g') => app.select_run(summaries, -shown),
        KeyCode::End | KeyCode::Char('G') => app.select_run(summaries, shown),
        KeyCode::Enter | KeyCode::Right | KeyCode::Char('l') => app.open_selected_run(),
        KeyCode::Char('/') => app.run_filter.open(),
        KeyCode::Char('a') => {
            app.run_filter.toggle_active();
            app.reconcile_filtered_selection(summaries);
        }
        _ => {}
    }
}

/// Keys on the run screen: panels, replay and tabs everywhere, then the keys
/// of the focused panel.
fn handle_run_key(app: &mut App, key: KeyEvent) {
    if key.modifiers.contains(KeyModifiers::CONTROL) {
        match key.code {
            KeyCode::Char('1') => app.toggle_panel(Panel::Stages),
            KeyCode::Char('2') => app.toggle_panel(Panel::Graph),
            KeyCode::Char('3') => app.toggle_panel(Panel::Details),
            KeyCode::Char('d') if app.focus == Panel::Details => {
                app.inspector_scroll += app.details_half_page();
            }
            KeyCode::Char('u') if app.focus == Panel::Details => {
                app.inspector_scroll = app.inspector_scroll.saturating_sub(app.details_half_page());
            }
            _ => {}
        }
        return;
    }
    match key.code {
        KeyCode::Esc => app.go_back(),
        KeyCode::Tab => app.cycle_focus(true),
        KeyCode::BackTab => app.cycle_focus(false),
        KeyCode::Char('m' | 'M') => app.toggle_maximized(),
        KeyCode::Char('z') => app.toggle_panel(Panel::Graph),
        KeyCode::Char('+' | '=') => app.resize_boxes(true),
        KeyCode::Char('-') => app.resize_boxes(false),
        KeyCode::Char('0') => {
            app.node_style = None;
            app.graph_panned = false;
        }
        KeyCode::Char('n') => app.walk_steps(true),
        KeyCode::Char('N') => app.walk_steps(false),
        KeyCode::Char('/') => app.node_search.open(),
        KeyCode::Char('r') => app.replay_to_selected(),
        KeyCode::Char('[') => app.step_back(),
        KeyCode::Char(']') => app.step_forward(),
        KeyCode::Char('(') => app.event_back(),
        KeyCode::Char(')') => app.event_forward(),
        KeyCode::Char('{') => app.slower_playback(),
        KeyCode::Char('}') => app.faster_playback(),
        KeyCode::Char(' ') => app.apply_timeline_action(timeline::TimelineAction::TogglePlayback),
        KeyCode::Home | KeyCode::Char('g') => app.move_to_start(),
        KeyCode::End | KeyCode::Char('G') | KeyCode::Char('L') => app.rejoin_live(),
        KeyCode::Char('f') => app.follow = !app.follow,
        KeyCode::Char('t') => open_tab(app, app.tab.next()),
        KeyCode::Char('1') => open_tab(app, InspectorTab::Details),
        KeyCode::Char('2') => open_tab(app, InspectorTab::Trace),
        KeyCode::Char('3') => open_tab(app, InspectorTab::Conversation),
        KeyCode::Char('4') => open_tab(app, InspectorTab::Info),
        _ => match app.focus {
            Panel::Stages => handle_stages_key(app, key),
            Panel::Graph => handle_graph_key(app, key),
            Panel::Details => handle_details_key(app, key),
        },
    }
}

/// A tab key shows its tab, so it opens the details when they are closed.
fn open_tab(app: &mut App, tab: InspectorTab) {
    if !app.details_open {
        app.open_details();
    }
    app.select_inspector_tab(tab);
}

fn handle_stages_key(app: &mut App, key: KeyEvent) {
    let rows = app.stage_rows();
    let current = app.focused_node.as_deref();
    let target = match key.code {
        KeyCode::Up | KeyCode::Char('k') => graph_list::step(&rows, current, false),
        KeyCode::Down | KeyCode::Char('j') => graph_list::step(&rows, current, true),
        KeyCode::PageUp => graph_list::step_by(&rows, current, -10),
        KeyCode::PageDown => graph_list::step_by(&rows, current, 10),
        KeyCode::Left | KeyCode::Char('h') => return app.walk_steps(false),
        KeyCode::Right | KeyCode::Char('l') => return app.walk_steps(true),
        KeyCode::Enter => return app.open_details(),
        _ => None,
    };
    app.select_stage(target);
}

/// The graph: arrows and `hjkl` go to the nearest box that way.
fn handle_graph_key(app: &mut App, key: KeyEvent) {
    let shift = key.modifiers.contains(KeyModifiers::SHIFT);
    let direction = match key.code {
        KeyCode::Up if shift => return app.pan_graph(0, -2),
        KeyCode::Down if shift => return app.pan_graph(0, 2),
        KeyCode::Left if shift => return app.pan_graph(-4, 0),
        KeyCode::Right if shift => return app.pan_graph(4, 0),
        KeyCode::Up | KeyCode::Char('k') => graph_nav::Direction::Up,
        KeyCode::Down | KeyCode::Char('j') => graph_nav::Direction::Down,
        KeyCode::Left | KeyCode::Char('h') => graph_nav::Direction::Left,
        KeyCode::Right | KeyCode::Char('l') => graph_nav::Direction::Right,
        KeyCode::Enter => return app.open_details(),
        _ => return,
    };
    let next = graph_nav::directional_target(
        &app.graph_nodes,
        app.focused_node.as_deref(),
        direction,
        app.graph_offset,
        app.graph_viewport(),
    )
    .map(|node| node.node_id.clone());
    app.select_stage(next);
}

fn handle_details_key(app: &mut App, key: KeyEvent) {
    match key.code {
        KeyCode::Left | KeyCode::Char('h') => app.walk_steps(false),
        KeyCode::Right | KeyCode::Char('l') => app.walk_steps(true),
        KeyCode::Up | KeyCode::Char('k') => match app.tab {
            InspectorTab::Trace => {
                app.trace_selected = app.trace_selected.saturating_sub(1);
                app.trace_payload_expanded = false;
            }
            InspectorTab::Conversation => {
                app.conversation_selected = app.conversation_selected.saturating_sub(1);
                app.conversation_payload_expanded = false;
                app.conversation_follow = false;
            }
            InspectorTab::Details | InspectorTab::Info => {
                app.inspector_scroll = app.inspector_scroll.saturating_sub(1)
            }
        },
        KeyCode::Down | KeyCode::Char('j') => match app.tab {
            InspectorTab::Trace => {
                app.trace_selected = app.trace_selected.saturating_add(1);
                app.trace_payload_expanded = false;
            }
            InspectorTab::Conversation => {
                app.conversation_selected = app.conversation_selected.saturating_add(1);
                app.conversation_payload_expanded = false;
                app.conversation_follow = false;
            }
            InspectorTab::Details | InspectorTab::Info => app.inspector_scroll += 1,
        },
        KeyCode::Enter => match app.tab {
            InspectorTab::Details | InspectorTab::Info => app.close_details(),
            InspectorTab::Trace => app.trace_payload_expanded = !app.trace_payload_expanded,
            InspectorTab::Conversation => {
                app.conversation_payload_expanded = !app.conversation_payload_expanded;
                if app.conversation_payload_expanded {
                    app.request_conversation_artifacts();
                }
            }
        },
        KeyCode::Char('v') if app.tab == InspectorTab::Trace => {
            app.trace_scope = app.trace_scope.next();
            app.trace_selected = 0;
            app.trace_payload_expanded = false;
            app.inspector_scroll = 0;
        }
        KeyCode::Char('<') if app.tab == InspectorTab::Info => app.page_info(-1),
        KeyCode::Char('>') if app.tab == InspectorTab::Info => app.page_info(1),
        KeyCode::PageUp => app.inspector_scroll = app.inspector_scroll.saturating_sub(10),
        KeyCode::PageDown => app.inspector_scroll += 10,
        _ => {}
    }
}

fn contains(rect: Rect, x: u16, y: u16) -> bool {
    x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
}

fn inspector_tab_label(tab: InspectorTab, available_width: u16) -> String {
    if available_width >= 48 {
        controls::button_label(tab.symbol(), tab.title())
    } else if available_width >= 39 {
        let title = if tab == InspectorTab::Conversation {
            "Chat"
        } else {
            tab.title()
        };
        controls::button_label(tab.symbol(), title)
    } else {
        format!("[{}]", tab.symbol())
    }
}

fn inspector_tab_layout(area: Rect) -> Vec<InspectorTabHit> {
    let mut hits = Vec::with_capacity(InspectorTab::ALL.len());
    let mut x = area.x;
    let right = area.right();
    for tab in InspectorTab::ALL {
        let label = inspector_tab_label(tab, area.width);
        let width = label.chars().count() as u16;
        if width == 0 || x.saturating_add(width) > right {
            break;
        }
        hits.push(InspectorTabHit {
            rect: Rect::new(x, area.y, width, area.height.min(1)),
            tab,
        });
        x = x.saturating_add(width).saturating_add(1);
    }
    hits
}

fn render_inspector_tabs(
    frame: &mut Frame,
    area: Rect,
    selected: InspectorTab,
    palette: &Palette,
) -> Vec<InspectorTabHit> {
    frame.render_widget(
        Paragraph::new("").style(Style::default().bg(palette.panel_bg)),
        area,
    );
    let hits = inspector_tab_layout(area);
    for hit in &hits {
        let label = inspector_tab_label(hit.tab, area.width);
        frame.render_widget(
            Paragraph::new(label).style(controls::button_style(palette, hit.tab == selected)),
            hit.rect,
        );
    }
    hits
}

/// One camera axis. Content that fits is centred and never moves; larger
/// content scrolls between its edges and never shows empty space past them.
fn clamp_camera_axis(origin: i64, content: usize, viewport: usize) -> i64 {
    if viewport == 0 {
        return 0;
    }
    if content <= viewport {
        return -((viewport - content) as i64 / 2);
    }
    origin.clamp(0, (content - viewport) as i64)
}

/// Cells of context kept around the selected box when the graph must move.
const CAMERA_MARGIN: (i64, i64) = (8, 4);

/// The graph moves only when the selected box would leave the panel, and then
/// only as far as needed. `selected` is `None` after a manual pan.
fn graph_camera(
    rendered: Option<&RenderedGraph>,
    mut offset: (i64, i64),
    viewport: (usize, usize),
    selected: Option<&str>,
) -> (i64, i64) {
    let Some(graph) = rendered.filter(|_| viewport.0 > 0 && viewport.1 > 0) else {
        return offset;
    };
    let content = graph.canvas.size();
    let node = selected.and_then(|id| graph.node_bounds.iter().find(|node| node.node_id == id));
    if let Some(node) = node {
        let room =
            |view: usize, size: i64, margin: i64| margin.min((view as i64 - size) / 2).max(0);
        let x = room(viewport.0, node.width, CAMERA_MARGIN.0);
        let y = room(viewport.1, node.height, CAMERA_MARGIN.1);
        let framed = NodeBounds {
            node_id: node.node_id.clone(),
            x: node.x - x,
            y: node.y - y,
            width: node.width + 2 * x,
            height: node.height + 2 * y,
        };
        offset = graph_nav::reveal_offset(&framed, offset, viewport);
    }
    (
        clamp_camera_axis(offset.0, content.0, viewport.0),
        clamp_camera_axis(offset.1, content.1, viewport.1),
    )
}

/// The cells inside a bordered panel.
fn viewport_of(rect: Rect) -> (usize, usize) {
    (
        rect.width.saturating_sub(2) as usize,
        rect.height.saturating_sub(2) as usize,
    )
}

/// The node drawn at a mouse position inside a bordered, scrolled panel.
fn node_at(
    nodes: &[NodeBounds],
    rect: Rect,
    offset: (i64, i64),
    mouse: &MouseEvent,
) -> Option<String> {
    let x = i64::from(mouse.column.saturating_sub(rect.x + 1)) + offset.0;
    let y = i64::from(mouse.row.saturating_sub(rect.y + 1)) + offset.1;
    nodes
        .iter()
        .find(|node| {
            x >= node.x && x < node.x + node.width && y >= node.y && y < node.y + node.height
        })
        .map(|node| node.node_id.clone())
}

fn handle_mouse(app: &mut App, summaries: &[RunSummary], mouse: MouseEvent) {
    if app.theme_picker.is_some() {
        handle_theme_picker_mouse(app, mouse);
        return;
    }
    if app.help.is_some() || app.trace_picker.is_some() || app.cancel_confirm.is_some() {
        return;
    }
    if app.screen == Screen::Runs {
        handle_runs_mouse(app, summaries, mouse);
        return;
    }
    if app.dragging.is_none()
        && matches!(
            mouse.kind,
            MouseEventKind::Down(MouseButton::Left) | MouseEventKind::Drag(MouseButton::Left)
        )
        && contains(app.timeline.track, mouse.column, mouse.row)
    {
        let (steps, temporal_events, _) = app.replay_counts();
        let item_count = if temporal_events > 0 {
            temporal_events
        } else {
            steps
        } as usize;
        let column = mouse.column.saturating_sub(app.timeline.track.x) as usize;
        let position =
            timeline::position_from_column(item_count, column, app.timeline.track.width as usize);
        if position.is_none() {
            app.rejoin_live();
        } else if temporal_events > 0 {
            app.temporal_replay = position;
            app.sync_step_to_temporal();
            app.playing = false;
        } else {
            app.replay = position;
            app.playing = false;
        }
        return;
    }
    if mouse.kind == MouseEventKind::Down(MouseButton::Left) {
        if let Some(action) = app
            .timeline
            .hits
            .iter()
            .find(|hit| contains(hit.rect, mouse.column, mouse.row))
            .map(|hit| hit.action)
        {
            app.apply_timeline_action(action);
            return;
        }
        if let Some(tab) = app
            .inspector_tab_hits
            .iter()
            .find(|hit| contains(hit.rect, mouse.column, mouse.row))
            .map(|hit| hit.tab)
        {
            app.focus = Panel::Details;
            app.select_inspector_tab(tab);
            return;
        }
    }
    match mouse.kind {
        MouseEventKind::ScrollUp | MouseEventKind::ScrollDown => {
            let delta: i64 = if mouse.kind == MouseEventKind::ScrollUp {
                -3
            } else {
                3
            };
            if contains(app.stages_rect, mouse.column, mouse.row) {
                app.stages_scroll += delta;
                app.stages_panned = true;
            } else if contains(app.graph_rect, mouse.column, mouse.row) {
                app.pan_graph(0, delta);
            } else if contains(app.inspector_rect, mouse.column, mouse.row) {
                app.inspector_scroll = (app.inspector_scroll as i64 + delta).max(0) as usize;
                if app.tab == InspectorTab::Conversation {
                    app.conversation_follow = false;
                }
            }
        }
        MouseEventKind::Down(MouseButton::Left) => {
            if contains(app.stages_rect, mouse.column, mouse.row) {
                app.focus = Panel::Stages;
                let offset = (0, app.stages_scroll);
                let node_id = node_at(&app.stage_bounds, app.stages_rect, offset, &mouse);
                app.select_stage(node_id);
            } else if contains(app.graph_rect, mouse.column, mouse.row) {
                app.focus = Panel::Graph;
                app.dragging = Some(GraphDrag {
                    start_x: mouse.column,
                    start_y: mouse.row,
                    origin_x: app.graph_offset.0,
                    origin_y: app.graph_offset.1,
                });
            } else if contains(app.inspector_rect, mouse.column, mouse.row) {
                app.focus = Panel::Details;
            }
        }
        MouseEventKind::Drag(MouseButton::Left) => {
            if let Some(drag) = app.dragging {
                let dx = drag.start_x as i64 - mouse.column as i64;
                let dy = drag.start_y as i64 - mouse.row as i64;
                app.graph_offset = (drag.origin_x + dx, drag.origin_y + dy);
                app.graph_panned = true;
                app.follow = false;
            }
        }
        MouseEventKind::Up(MouseButton::Left) => {
            let Some(drag) = app.dragging.take() else {
                return;
            };
            let moved = drag.start_x.abs_diff(mouse.column) + drag.start_y.abs_diff(mouse.row);
            if moved > 1 || !contains(app.graph_rect, mouse.column, mouse.row) {
                return;
            }
            let node_id = node_at(&app.graph_nodes, app.graph_rect, app.graph_offset, &mouse);
            // Same as the keys: select without moving replay.
            app.select_stage(node_id);
        }
        _ => {}
    }
}

/// Run list: the wheel moves the selection, a click selects a run, and a
/// click on the selected run opens it.
fn handle_runs_mouse(app: &mut App, summaries: &[RunSummary], mouse: MouseEvent) {
    match mouse.kind {
        MouseEventKind::ScrollUp => app.select_run(summaries, -1),
        MouseEventKind::ScrollDown => app.select_run(summaries, 1),
        MouseEventKind::Down(MouseButton::Left) => {
            let runs = run_filter::visible(summaries, &app.run_filter);
            let Some(index) =
                run_list::row_at(app.run_list_rect, app.runs_scroll, runs.len(), mouse.row)
            else {
                return;
            };
            let Some(run) = runs.get(index) else {
                return;
            };
            if app.selected_run.as_deref() == Some(run.run_id.as_str()) {
                app.open_selected_run();
            } else {
                app.select_run_id(run.run_id.clone());
            }
        }
        _ => {}
    }
}

fn handle_theme_picker_mouse(app: &mut App, mouse: MouseEvent) {
    if mouse.kind != MouseEventKind::Down(MouseButton::Left) {
        return;
    }
    let popup = theme_picker::popup_rect(app.frame_rect);
    if !contains(popup, mouse.column, mouse.row) {
        return;
    }
    let inner_y = popup.y.saturating_add(1);
    let footer_height = if app
        .theme_picker
        .as_ref()
        .is_some_and(|picker| picker.error.is_some())
    {
        3
    } else {
        2
    };
    let list_height = popup.height.saturating_sub(2).saturating_sub(footer_height);
    if mouse.row >= inner_y && mouse.row < inner_y.saturating_add(list_height) {
        let index = mouse.row.saturating_sub(inner_y) as usize;
        if index < theme::THEME_NAMES.len() {
            if let Some(picker) = app.theme_picker.as_mut() {
                picker.selected = index;
                picker.error = None;
            }
            app.preview_selected_theme();
        }
    } else if let Some(action) =
        theme_picker::action_at(app.frame_rect, footer_height == 3, mouse.column, mouse.row)
    {
        match action {
            theme_picker::ThemeAction::Apply => app.apply_theme_picker(),
            theme_picker::ThemeAction::Cancel => app.cancel_theme_picker(),
        }
    }
}

fn status_style(status: RunStatus, palette: &Palette) -> Style {
    let color = match status {
        RunStatus::Queued => palette.muted,
        RunStatus::Running => palette.running,
        RunStatus::Waiting | RunStatus::Paused => palette.warning,
        RunStatus::Completed => palette.success,
        RunStatus::Failed => palette.error,
        RunStatus::TimedOut => palette.timed_out,
        RunStatus::Cancelled => palette.cancelled,
        RunStatus::Ambiguous => palette.error,
    };
    Style::default().fg(color)
}

fn status_glyph(status: RunStatus) -> &'static str {
    match status {
        RunStatus::Queued => "·",
        RunStatus::Running => "◐",
        RunStatus::Waiting => "○",
        RunStatus::Paused => "⏸",
        RunStatus::Completed => "✓",
        RunStatus::Failed => "✗",
        RunStatus::TimedOut => "×",
        RunStatus::Cancelled => "~",
        RunStatus::Ambiguous => "?",
    }
}

fn display_end_ms(status: RunStatus, finished_at: Option<&str>, now: i64) -> i64 {
    if status == RunStatus::Running {
        now
    } else {
        finished_at.and_then(parse_timestamp_ms).unwrap_or(now)
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn draw(frame: &mut Frame, app: &mut App, summaries: &[RunSummary]) {
    let area = frame.area();
    app.frame_rect = area;
    app.inspector_tab_hits.clear();
    let palette = app.palette.clone();
    frame.render_widget(
        Block::default().style(Style::default().fg(palette.text).bg(palette.app_bg)),
        area,
    );
    let transport_height = if area.height >= 18 && area.width >= 60 {
        2
    } else {
        1
    };
    let vertical = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Min(4), Constraint::Length(transport_height)])
        .split(area);
    let body = vertical[0];
    let transport = vertical[1];
    match app.screen {
        Screen::Runs => draw_runs_screen(frame, app, summaries, body, transport, &palette),
        Screen::Run => draw_run_screen(frame, app, body, transport, &palette),
    }
    draw_overlays(frame, app, area, transport, &palette);
}

/// The bottom line when there is no run to replay: key hints only.
fn draw_hint_footer(
    frame: &mut Frame,
    app: &mut App,
    transport: Rect,
    hint: &str,
    palette: &Palette,
) {
    app.timeline = timeline::TimelineGeometry::default();
    let footer = Rect::new(
        transport.x,
        transport.bottom().saturating_sub(1),
        transport.width,
        transport.height.min(1),
    );
    let diagnostic = app
        .theme_diagnostic
        .as_deref()
        .map(|value| format!("  {value}"))
        .unwrap_or_default();
    frame.render_widget(
        Paragraph::new(Line::from(Span::styled(
            format!("{hint}{diagnostic}"),
            Style::default().fg(palette.muted),
        )))
        .style(Style::default().bg(palette.app_bg)),
        footer,
    );
}

/// A bordered pane with one message, for loading and empty states.
fn draw_message_pane(frame: &mut Frame, area: Rect, title: &str, message: &str, palette: &Palette) {
    frame.render_widget(
        Paragraph::new(message.to_string())
            .style(Style::default().fg(palette.text).bg(palette.panel_bg))
            .block(
                Block::default()
                    .borders(Borders::ALL)
                    .title(title.to_string())
                    .style(Style::default().bg(palette.panel_bg))
                    .border_style(pane_border(palette, false)),
            ),
        area,
    );
}

/// The run list screen: every run, full width.
fn draw_runs_screen(
    frame: &mut Frame,
    app: &mut App,
    summaries: &[RunSummary],
    body: Rect,
    transport: Rect,
    palette: &Palette,
) {
    app.graph_rect = Rect::default();
    app.inspector_rect = Rect::default();
    app.graph_nodes.clear();
    app.run_list_rect = body;
    if summaries.is_empty() {
        // In remote mode an empty screen is ambiguous: say whether we are
        // still connecting, failed, or genuinely see no runs.
        let message = match &app.provider {
            Provider::Remote(remote) if !remote.connected() => {
                let detail = remote
                    .error()
                    .map(|error| format!(": {}", sanitize_text(&error)))
                    .unwrap_or_default();
                format!("{}…{detail}", remote.status_label())
            }
            Provider::Remote(_) => "No runs found.".to_string(),
        };
        draw_message_pane(frame, body, " Runs ", &message, palette);
    } else {
        let runs = run_filter::visible(summaries, &app.run_filter);
        let selected = runs
            .iter()
            .position(|summary| Some(&summary.run_id) == app.selected_run.as_ref())
            .unwrap_or(0);
        let title = app.run_filter.title(runs.len(), summaries.len());
        run_list::render(
            frame,
            body,
            &runs,
            selected,
            &mut app.runs_scroll,
            now_ms(),
            &title,
            palette,
        );
    }
    draw_hint_footer(frame, app, transport, help::FOOTER_KEYS_EMPTY, palette);
}

/// Local wall-clock start time: `HH:MM` today, `Mon D HH:MM` on other days.
fn local_start_time(started_at: &str) -> Option<String> {
    use chrono::{Local, TimeZone};
    let start = Local
        .timestamp_millis_opt(parse_timestamp_ms(started_at)?)
        .single()?;
    Some(if start.date_naive() == Local::now().date_naive() {
        start.format("%H:%M").to_string()
    } else {
        start.format("%b %-d %H:%M").to_string()
    })
}

/// The run screen: this run only. A header line, then the steps beside the
/// selected step's details (or one of them, or the graph, full screen).
fn draw_run_screen(
    frame: &mut Frame,
    app: &mut App,
    body: Rect,
    transport: Rect,
    palette: &Palette,
) {
    let palette = palette.clone();
    app.run_list_rect = Rect::default();
    let header_rect = Rect::new(body.x, body.y, body.width, body.height.min(1));
    let main = Rect::new(
        body.x,
        body.y.saturating_add(1),
        body.width,
        body.height.saturating_sub(1),
    );
    let Some(run_id) = app.selected_run.clone() else {
        app.graph_nodes.clear();
        app.stage_bounds.clear();
        draw_message_pane(
            frame,
            body,
            " piw ",
            "No run selected. Esc: all runs",
            &palette,
        );
        draw_hint_footer(
            frame,
            app,
            transport,
            " Esc: all runs  ?: help  q: quit",
            &palette,
        );
        return;
    };
    let replay = app.replay;
    let temporal_replay = app.temporal_replay;
    let follow = app.follow;
    let tab = app.tab;
    let inspector_scroll = app.inspector_scroll;
    let trace_scope = app.trace_scope;
    let trace_selected = app.trace_selected;
    let trace_payload_expanded = app.trace_payload_expanded;
    let conversation_follow = app.conversation_follow;
    let conversation_selected = if conversation_follow {
        usize::MAX
    } else {
        app.conversation_selected
    };
    let conversation_payload_expanded = app.conversation_payload_expanded;
    let focus = app.focus;
    let playing = app.playing;
    // Captured before `data` takes the mutable borrow: a dead remote
    // connection must be visible while a cached run is still displayed.
    let Provider::Remote(remote) = &app.provider;
    let remote_status = (!remote.connected()).then(|| remote.status_label());

    let Some(data) = app.provider.data(&run_id) else {
        app.graph_nodes.clear();
        app.stage_bounds.clear();
        let Provider::Remote(remote) = &app.provider;
        let run_error = remote.view_error(&run_id);
        let connection_error = remote.error();
        draw_message_pane(
            frame,
            body,
            &format!(" {} · Esc: all runs ", sanitize_text(&run_id)),
            loading_message(run_error.as_deref(), connection_error.as_deref()),
            &palette,
        );
        draw_hint_footer(
            frame,
            app,
            transport,
            " Esc: all runs  ?: help  q: quit",
            &palette,
        );
        return;
    };

    let steps = &data.state.steps;
    let selected_index = replay.unwrap_or(data.step_total as i64 - 1);
    let bounded_index = (selected_index - data.step_start as i64)
        .max(-1)
        .min(steps.len() as i64 - 1);
    let at_latest = replay.is_none() && temporal_replay.is_none();
    let before_first_step = !at_latest && selected_index < 0;
    let through_event_seq = temporal_replay.map(|position| {
        let local = position - data.session_event_start as i64;
        temporal_through_seq(data.session_events, local)
    });
    let visible_steps = &steps[0..(bounded_index + 1).max(0) as usize];
    let selected_step = if bounded_index >= 0 {
        steps.get(bounded_index as usize)
    } else {
        None
    };

    // Attempts per node from every loaded step up to the cursor, so the
    // steps list and the graph count loops the same way.
    let attempt_counts: HashMap<String, usize> = if before_first_step {
        HashMap::new()
    } else {
        let mut counts = HashMap::new();
        for step in visible_steps {
            *counts.entry(step.node_id.clone()).or_insert(0) += 1;
        }
        counts
    };
    let view = GraphView {
        state: data.state,
        display: data.display,
        snapshot: data.snapshot,
        // Before the first step nothing has run; the loaded history may
        // still be the latest one, so it must not leak into the picture.
        graph_steps: Some(if before_first_step {
            &[]
        } else {
            data.graph_steps
        }),
        taken_transitions: Some(if before_first_step {
            &[]
        } else {
            data.taken_transitions
        }),
        attempt_counts: Some(&attempt_counts),
    };
    let render_index = if at_latest {
        steps.len() as i64 - 1
    } else {
        bounded_index
    };
    let temporal_node_id = temporal_replay.and_then(|position| {
        usize::try_from(position - data.session_event_start as i64)
            .ok()
            .and_then(|index| data.session_events.get(index))
            .and_then(|event| event.get("nodeId"))
            .and_then(Value::as_str)
    });
    let followed_node_id = if at_latest {
        data.display
            .active_node(data.state)
            .or(data.state.waiting_on.as_deref())
            .or_else(|| selected_step.map(|step| step.node_id.as_str()))
    } else {
        temporal_node_id.or_else(|| selected_step.map(|step| step.node_id.as_str()))
    };
    let rendered_at = now_ms();
    if app.open_at_first_step && !steps.is_empty() {
        app.open_at_first_step = false;
        if at_latest && data.display.status.is_terminal() && data.step_start == 0 {
            app.focused_node = Some(steps[0].node_id.clone());
            app.inspected_attempt = None;
            app.follow = false;
        }
    }
    if app.follow || app.focused_node.is_none() {
        if let Some(node_id) = followed_node_id {
            if app.focused_node.as_deref() != Some(node_id) {
                app.focused_node = Some(node_id.to_string());
                app.inspected_attempt = None;
                app.graph_panned = false;
                app.stages_panned = false;
            }
        }
    }
    // The details show the selected step's chosen attempt, or its latest
    // attempt at the replay position.
    let inspected_node = app.focused_node.clone();
    let inspected_step = inspected_node.as_deref().and_then(|node_id| {
        let attempts = visible_attempts(&data, node_id, replay);
        app.inspected_attempt
            .as_deref()
            .and_then(|id| attempts.iter().find(|step| step.attempt_id == id).copied())
            .or(attempts.last().copied())
    });
    // Load the artifacts the details refer to once per shown attempt.
    if let Some(step) = inspected_step {
        if app.artifacts_requested.as_deref() != Some(step.attempt_id.as_str()) {
            let mut paths = Vec::new();
            collect_artifact_paths(&step.prompt, &mut paths);
            collect_artifact_paths(&step.output, &mut paths);
            paths.sort();
            paths.dedup();
            app.artifacts_requested = Some(step.attempt_id.clone());
            app.pending_artifacts = Some((run_id.clone(), paths));
        }
    }
    let run_finished = at_latest && data.display.status.is_terminal();
    let graph_projection_ready = selected_index < 0 || data.graph_cursor == selected_index as u64;
    let rows_key = GraphCacheKey {
        run_id: run_id.clone(),
        graph_revision: data.graph_revision,
        replay_position: selected_index,
        graph_cursor: data.graph_cursor,
        at_latest,
        node_style: None,
        elapsed_second: if at_latest && data.display.active_node(data.state).is_some() {
            rendered_at / 1_000
        } else {
            0
        },
    };
    let canvas_key = rows_key.clone();
    let rows = cached_graph(
        &mut app.rows_cache,
        rows_key,
        graph_projection_ready,
        || {
            let computed;
            let layout = match data.graph_layout {
                Some(layout) => layout,
                None => {
                    computed = layout_graph(data.snapshot?);
                    &computed
                }
            };
            let mut rows = graph_rows(&view, layout, render_index, at_latest, rendered_at)?;
            // Verdicts come from the shown attempt's boolean outputs.
            let upto = (render_index + 1).clamp(0, steps.len() as i64) as usize;
            for row in &mut rows {
                let last = steps[..upto]
                    .iter()
                    .rev()
                    .find(|step| step.node_id == row.node_id);
                if let Some(Value::Object(output)) = last.map(|step| &step.output) {
                    row.verdicts = output
                        .iter()
                        .filter_map(|(key, value)| value.as_bool().map(|flag| (key.clone(), flag)))
                        .take(2)
                        .collect();
                }
            }
            Some(rows)
        },
    );

    // Panels. Their sizes depend on the screen and the workflow only.
    let build_list = |width: u16| {
        rows.map(|rows| {
            graph_list::build(
                rows,
                width.saturating_sub(2) as usize,
                run_finished,
                &palette,
            )
        })
    };
    let column_width = if main.width < STACK_BELOW_WIDTH {
        main.width
    } else {
        stage_column_width(main.width)
    };
    let stage_lines = build_list(column_width).map_or(0, |list| list.lines.len());
    let panels = run_panels(main, focus, app.maximized, app.details_open, stage_lines);
    app.stages_rect = panels.stages;
    app.graph_rect = panels.graph;
    app.inspector_rect = panels.details;
    let inspector_rect = panels.details;

    // The stage list scrolls only to keep the selected stage in view.
    let list = build_list(panels.stages.width).filter(|_| panels.stages.width > 0);
    app.stage_bounds = list
        .as_ref()
        .map(|list| list.bounds.clone())
        .unwrap_or_default();
    let stages_height = viewport_of(panels.stages).1;
    if let Some(list) = &list {
        let selected = inspected_node
            .as_deref()
            .filter(|_| !app.stages_panned)
            .and_then(|node_id| list.bounds.iter().find(|node| node.node_id == node_id));
        app.stages_scroll =
            graph_list::scroll_to(selected, app.stages_scroll, list.lines.len(), stages_height);
    }

    // The graph, in the biggest boxes that show it whole.
    let graph_viewport = viewport_of(panels.graph);
    let render_canvas = |style: GraphNodeStyle| {
        data.graph_layout.map_or_else(
            || render_graph(&view, render_index, at_latest, rendered_at, style),
            |layout| {
                render_graph_with_layout(&view, layout, render_index, at_latest, rendered_at, style)
            },
        )
    };
    let rendered_graph = if graph_viewport.0 == 0 || graph_viewport.1 == 0 {
        None
    } else {
        let fitted = app
            .fitted_style
            .as_ref()
            .filter(|fitted| fitted.run_id == run_id && fitted.viewport == graph_viewport)
            .map(|fitted| fitted.style);
        let fitted = fitted.or_else(|| {
            let style = fitting_style(graph_viewport, |style| {
                render_canvas(style).map(|graph| graph.canvas.size())
            })?;
            app.fitted_style = Some(FittedStyle {
                run_id: run_id.clone(),
                viewport: graph_viewport,
                style,
            });
            Some(style)
        });
        let style = app.node_style.or(fitted).unwrap_or(GraphNodeStyle::Small);
        let key = GraphCacheKey {
            node_style: Some(style),
            ..canvas_key
        };
        cached_graph(&mut app.graph_cache, key, graph_projection_ready, || {
            render_canvas(style)
        })
    };
    app.graph_nodes = rendered_graph
        .map(|rendered| rendered.node_bounds.clone())
        .unwrap_or_default();
    app.graph_offset = graph_camera(
        rendered_graph,
        app.graph_offset,
        graph_viewport,
        inspected_node.as_deref().filter(|_| !app.graph_panned),
    );
    let graph_offset = app.graph_offset;

    // Header: this run, and the way back.
    let capture = capture_integrity(&data);
    let mut flags = Vec::new();
    if capture.status == "failed" {
        flags.push("CAPTURE FAILED");
    } else if capture.status == "invalid" {
        flags.push("CAPTURE INVALID");
    }
    if !graph_projection_ready {
        flags.push("LOADING REPLAY");
    }
    if let Some(status) = remote_status {
        flags.push(match status {
            "connecting" => "CONNECTING",
            "reconnecting" => "RECONNECTING",
            _ => "DISCONNECTED",
        });
    }
    let status = data.display.status;
    let paused = status == RunStatus::Paused;
    let end = display_end_ms(status, data.state.finished_at.as_deref(), now_ms());
    let elapsed = parse_timestamp_ms(&data.state.started_at)
        .map(|start| format!(" {}", format_duration((end - start).max(0))))
        .unwrap_or_default();
    let started = local_start_time(&data.state.started_at)
        .map(|time| format!(" · started {time}"))
        .unwrap_or_default();
    let mut header = vec![
        Span::styled(
            format!(" {} ", sanitize_text(&data.state.workflow_name)),
            Style::default()
                .fg(palette.text)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled("· ", Style::default().fg(palette.muted)),
        Span::styled(
            format!(
                "{} {}",
                status_glyph(status),
                if paused { "paused" } else { status.label() }
            ),
            status_style(status, &palette).add_modifier(Modifier::BOLD),
        ),
        Span::styled(elapsed, Style::default().fg(palette.subtext)),
        Span::styled(started, Style::default().fg(palette.muted)),
    ];
    if !flags.is_empty() {
        header.push(Span::styled(
            format!(" · {}", flags.join(" · ")),
            Style::default()
                .fg(palette.warning)
                .add_modifier(Modifier::BOLD),
        ));
    }
    header.push(Span::styled(
        " · Esc: all runs",
        Style::default().fg(palette.muted),
    ));
    let header = Line::from(header);
    let legend = graph_list::legend(&palette);
    let legend_fits = header_rect.width as usize >= header.width() + legend.width() + 4;
    frame.render_widget(
        Paragraph::new(header).style(Style::default().bg(palette.app_bg)),
        header_rect,
    );
    if legend_fits {
        frame.render_widget(
            Paragraph::new(legend.right_aligned()).style(Style::default().bg(palette.app_bg)),
            header_rect,
        );
    }

    let (restore, max_key) = if app.maximized {
        (" · maximized", "M or Esc back")
    } else {
        ("", "M max")
    };
    if let Some(list) = &list {
        let top = app.stages_scroll.max(0);
        let shown: Vec<Line> = list
            .lines
            .iter()
            .skip(top as usize)
            .take(stages_height)
            .cloned()
            .collect();
        draw_panel(
            frame,
            panels.stages,
            &format!(" Stages{restore} "),
            &format!(" j/k stage · ←/→ run order · Enter details · {max_key} "),
            focus == Panel::Stages,
            shown,
            palette.canvas_bg,
            &palette,
        );
        select_node(
            frame,
            panels.stages,
            &list.bounds,
            (0, top),
            app.focused_node.as_deref(),
            &palette,
        );
        let below = list
            .lines
            .len()
            .saturating_sub(top as usize + stages_height);
        draw_more_below(frame, panels.stages, below, &palette);
    } else if panels.stages.width > 0 {
        draw_message_pane(frame, panels.stages, " Stages ", "Loading…", &palette);
    }

    if panels.graph.width > 0 && panels.graph.height > 0 {
        let lines: Vec<Line> = rendered_graph
            .map(|rendered| {
                rendered.canvas.render_runs_window(
                    graph_offset.0,
                    graph_offset.1,
                    graph_viewport.0,
                    graph_viewport.1,
                )
            })
            .unwrap_or_else(|| vec![Vec::new(); graph_viewport.1])
            .iter()
            .map(|runs| graph::viewport_line(runs, 0, graph_viewport.0, &palette))
            .collect();
        let whole = rendered_graph.is_none_or(|rendered| {
            let (width, height) = rendered.canvas.size();
            width <= graph_viewport.0 && height <= graph_viewport.1
        });
        let title = format!(
            " Graph {}{}{}{restore} ",
            graph_position_label(at_latest, data.live),
            if follow { " · follow" } else { "" },
            if whole {
                ""
            } else {
                " · part of it, moves with the selection"
            },
        );
        draw_panel(
            frame,
            panels.graph,
            &title,
            &format!(" ←↓↑→ box · n/N run order · Enter details · +/- size · {max_key} "),
            focus == Panel::Graph,
            lines,
            palette.canvas_bg,
            &palette,
        );
        select_node(
            frame,
            panels.graph,
            &app.graph_nodes,
            graph_offset,
            app.focused_node.as_deref(),
            &palette,
        );
    }

    // Details panel. Tabs get their own control row so their complete
    // visual labels are also their complete mouse targets.
    if inspector_rect.width > 0 && inspector_rect.height > 0 {
        let details_focused = focus == Panel::Details;
        let stops = walk_stops(&data, replay);
        let step = node_walk::position(
            &stops,
            inspected_node.as_deref(),
            inspected_step.map(|step| step.attempt_id.as_str()),
        )
        .map(|index| {
            format!(
                " · step {} of {}",
                data.step_start as usize + index + 1,
                (data.step_total as usize).max(data.step_start as usize + stops.len())
            )
        })
        .unwrap_or_default();
        let title = format!(" Details{step}{restore} ");
        let inspector_block = Block::default()
            .borders(Borders::ALL)
            .title(title)
            .title_bottom(match (details_focused, app.maximized) {
                (false, _) => "",
                (true, false) => " ←/→ step · j/k scroll · Esc close · M max ",
                (true, true) => " ←/→ step · j/k scroll · M or Esc back ",
            })
            .style(Style::default().bg(palette.panel_bg))
            .border_style(pane_border(&palette, details_focused));
        let inspector_inner = inspector_block.inner(inspector_rect);
        frame.render_widget(inspector_block, inspector_rect);
        let tabs_height = inspector_inner.height.min(1);
        let separator_height = u16::from(inspector_inner.height >= 3);
        let tabs_rect = Rect::new(
            inspector_inner.x,
            inspector_inner.y,
            inspector_inner.width,
            tabs_height,
        );
        let separator_rect = Rect::new(
            inspector_inner.x,
            inspector_inner.y.saturating_add(tabs_height),
            inspector_inner.width,
            separator_height,
        );
        let content_rect = Rect::new(
            inspector_inner.x,
            separator_rect.y.saturating_add(separator_height),
            inspector_inner.width,
            inspector_inner
                .height
                .saturating_sub(tabs_height)
                .saturating_sub(separator_height),
        );
        app.inspector_tab_hits = render_inspector_tabs(frame, tabs_rect, tab, &palette);
        if separator_height > 0 {
            frame.render_widget(
                Paragraph::new("─".repeat(separator_rect.width as usize))
                    .style(Style::default().fg(palette.border).bg(palette.panel_bg)),
                separator_rect,
            );
        }
        let width = content_rect.width as usize;
        let inspector_lines = match tab {
            InspectorTab::Details => match inspected_node.as_deref() {
                Some(node_id) => step_details::lines(
                    &node_panel_detail(node_detail(
                        &data,
                        node_id,
                        replay,
                        inspected_step.map(|step| step.attempt_id.as_str()),
                    )),
                    width,
                    &palette,
                ),
                None => vec![Line::from(Span::styled(
                    "Select a stage.",
                    Style::default().fg(palette.muted),
                ))],
            },
            InspectorTab::Trace => trace_lines(
                data.events,
                visible_steps,
                inspected_step,
                trace_scope,
                trace_selected,
                trace_payload_expanded,
                width,
                &palette,
            ),
            InspectorTab::Conversation => conversation::conversation_lines(
                data.session_entries,
                data.session_events,
                visible_steps,
                inspected_step,
                conversation::ConversationRenderOptions {
                    at_latest_step: at_latest,
                    through_event_seq,
                    width,
                    palette: &palette,
                    run_dir: data.run_dir,
                    remote_artifacts: &data.remote_artifacts,
                    selected_entry: Some(conversation_selected),
                    payload_expanded: conversation_payload_expanded,
                    replay_checkpoint: data.session_replay_checkpoint,
                },
            ),
            InspectorTab::Info => info_lines(&data, &run_id, &palette),
        };
        let inspector_height = content_rect.height as usize;
        let max_scroll = inspector_lines.len().saturating_sub(inspector_height);
        let scroll =
            if (tab == InspectorTab::Trace && at_latest && trace_scope == TraceScope::LoadedPage)
                || (tab == InspectorTab::Conversation && at_latest && conversation_follow)
            {
                max_scroll
            } else {
                inspector_scroll.min(max_scroll)
            };
        app.inspector_scroll = scroll;
        app.inspector_scrolls[tab.index()] = scroll;
        let shown: Vec<Line> = inspector_lines
            .into_iter()
            .skip(scroll)
            .take(inspector_height)
            .collect();
        frame.render_widget(
            Paragraph::new(shown).style(Style::default().fg(palette.text).bg(palette.panel_bg)),
            content_rect,
        );
        draw_more_below(
            frame,
            inspector_rect,
            max_scroll.saturating_sub(scroll),
            &palette,
        );
    }

    let capture_diagnostic = matches!(capture.status, "failed" | "invalid").then(|| {
        capture
            .diagnostics
            .first()
            .cloned()
            .unwrap_or_else(|| format!("session capture {}", capture.status))
    });
    app.timeline = draw_transport(
        frame,
        transport,
        Some((&data, selected_index, at_latest)),
        TransportOptions {
            temporal_replay,
            playing,
            speed: timeline::PLAYBACK_SPEEDS[app.playback_speed_index],
            diagnostic: app
                .theme_diagnostic
                .as_deref()
                .or(capture_diagnostic.as_deref()),
        },
        &palette,
    );
}

/// One bordered panel: its title, and its keys while it has focus.
#[allow(clippy::too_many_arguments)]
fn draw_panel(
    frame: &mut Frame,
    area: Rect,
    title: &str,
    keys: &str,
    focused: bool,
    lines: Vec<Line>,
    background: ratatui::style::Color,
    palette: &Palette,
) {
    let mut block = Block::default()
        .borders(Borders::ALL)
        .title(title.to_string())
        .style(Style::default().bg(background))
        .border_style(pane_border(palette, focused));
    if focused {
        block = block.title_bottom(keys.to_string());
    }
    frame.render_widget(
        Paragraph::new(lines)
            .style(Style::default().fg(palette.text).bg(background))
            .block(block),
        area,
    );
}

/// The selection, drawn the same way in the stage list and the graph.
fn select_node(
    frame: &mut Frame,
    area: Rect,
    nodes: &[NodeBounds],
    offset: (i64, i64),
    selected: Option<&str>,
    palette: &Palette,
) {
    let Some(node) = nodes
        .iter()
        .find(|node| Some(node.node_id.as_str()) == selected)
    else {
        return;
    };
    let (width, height) = viewport_of(area);
    let left = (node.x - offset.0).max(0);
    let top = (node.y - offset.1).max(0);
    let right = (node.x + node.width - offset.0).min(width as i64);
    let bottom = (node.y + node.height - offset.1).min(height as i64);
    if left < right && top < bottom {
        let highlight = Rect::new(
            area.x + 1 + left as u16,
            area.y + 1 + top as u16,
            (right - left) as u16,
            (bottom - top) as u16,
        );
        frame
            .buffer_mut()
            .set_style(highlight, Style::default().bg(palette.selection_bg));
    }
}

/// Says on the bottom border that a panel goes on below.
fn draw_more_below(frame: &mut Frame, area: Rect, below: usize, palette: &Palette) {
    let label = format!(" ↓ {below} more ");
    let width = unicode_width::UnicodeWidthStr::width(label.as_str()) as u16;
    if below == 0 || area.height < 2 || width + 2 > area.width {
        return;
    }
    frame.buffer_mut().set_string(
        area.right() - width - 1,
        area.bottom() - 1,
        &label,
        Style::default()
            .fg(palette.accent)
            .add_modifier(Modifier::BOLD),
    );
}

/// Footer-line prompts and popups, drawn last so they sit above the panes.
fn draw_overlays(frame: &mut Frame, app: &App, area: Rect, transport: Rect, palette: &Palette) {
    let footer = Rect::new(
        transport.x,
        transport.bottom().saturating_sub(1),
        transport.width,
        transport.height.min(1),
    );
    if let Some(current) = notice::current(&app.notice, Instant::now()) {
        // Over the key hints, leaving the transport buttons visible.
        let hint_x = app
            .timeline
            .hits
            .last()
            .map_or(footer.x, |hit| hit.rect.right().saturating_add(1))
            .min(footer.right());
        let hint = Rect::new(hint_x, footer.y, footer.right() - hint_x, footer.height);
        frame.render_widget(Clear, hint); // Paragraph leaves old glyphs in cells it does not write
        notice::render(frame, hint, current, palette);
    }
    if app.run_filter.editing {
        frame.render_widget(Clear, footer);
        run_filter::render_input(frame, footer, &app.run_filter, palette);
    }
    if app.node_search.editing {
        frame.render_widget(Clear, footer);
        run_filter::render_prompt(
            frame,
            footer,
            &app.node_search,
            "type part of a step name · Enter keep · Esc close",
            palette,
        );
    }
    if let Some(confirm) = &app.cancel_confirm {
        frame.render_widget(Clear, footer);
        run_command::render_confirm(frame, footer, confirm, palette);
    }
    if let Some(picker) = &app.trace_picker {
        trace_picker::render(frame, area, picker, palette);
    }
    if let Some(state) = &app.help {
        help::render(frame, area, state, palette);
    }
    if let Some(picker) = &app.theme_picker {
        theme_picker::render(frame, area, picker, palette);
    }
}

fn temporal_delay_from_page(
    events: &[Value],
    page_start: u64,
    current: i64,
    speed: u32,
) -> TemporalDelay {
    let Ok(next_cursor) = u64::try_from(current + 1) else {
        return TemporalDelay::Invalid;
    };
    let Some(next_index) = next_cursor.checked_sub(page_start) else {
        return TemporalDelay::Pending(next_cursor);
    };
    let Some(next_at) = events
        .get(next_index as usize)
        .and_then(|event| event.get("at"))
        .and_then(Value::as_str)
        .and_then(parse_timestamp_ms)
    else {
        return if next_index as usize >= events.len() {
            TemporalDelay::Pending(next_cursor)
        } else {
            TemporalDelay::Invalid
        };
    };
    if current < 0 {
        return TemporalDelay::Ready(Duration::ZERO);
    }
    let Ok(current_cursor) = u64::try_from(current) else {
        return TemporalDelay::Invalid;
    };
    let Some(current_index) = current_cursor.checked_sub(page_start) else {
        return TemporalDelay::Pending(current_cursor);
    };
    let Some(current_at) = events
        .get(current_index as usize)
        .and_then(|event| event.get("at"))
        .and_then(Value::as_str)
        .and_then(parse_timestamp_ms)
    else {
        return if current_index as usize >= events.len() {
            TemporalDelay::Pending(current_cursor)
        } else {
            TemporalDelay::Invalid
        };
    };
    let scaled = (next_at - current_at).max(0) as u64 / u64::from(speed.max(1));
    TemporalDelay::Ready(Duration::from_millis(scaled.max(1)))
}

fn next_page_cursor(start: u64, total: u64, length: usize, direction: i64) -> Option<u64> {
    if total == 0 || length == 0 {
        return None;
    }
    if direction > 0 && start.saturating_add(length as u64) < total {
        return Some(start.saturating_add(length as u64));
    }
    if direction < 0 && start > 0 {
        return Some(start - 1);
    }
    Some(start.saturating_add(length as u64 / 2).min(total - 1))
}

fn step_projection_contains(
    cursor: u64,
    graph_cursor: u64,
    page_start: u64,
    page_len: usize,
) -> bool {
    graph_cursor == cursor
        && cursor >= page_start
        && cursor < page_start.saturating_add(page_len as u64)
}

fn temporal_through_seq(events: &[Value], position: i64) -> u64 {
    usize::try_from(position)
        .ok()
        .and_then(|index| events.get(index))
        .and_then(|event| event.get("seq"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
}

/// The step a session event replays to: its `stepIndex`, or else the last
/// step that had finished when it was recorded (-1 before any step).
fn event_step_index(steps: &[StepRecord], step_start: u64, event: &Value) -> i64 {
    event
        .get("stepIndex")
        .and_then(Value::as_i64)
        .unwrap_or_else(|| {
            event
                .get("at")
                .and_then(Value::as_str)
                .and_then(parse_timestamp_ms)
                .map_or(-1, |event_at| {
                    let local = completed_step_at(steps, event_at);
                    if local < 0 {
                        -1
                    } else {
                        step_start as i64 + local
                    }
                })
        })
}

/// Temporal position of the attempt's last session event that replays to
/// the attempt's own step. An agent session can keep emitting events after
/// the workflow has moved on; those replay to a later step, so selecting the
/// node would show the wrong step. `None` falls back to step-based replay.
fn attempt_event_position(data: &RunData, attempt_id: &str, step_index: i64) -> Option<i64> {
    own_step_event(
        &data.state.steps,
        data.step_start,
        data.session_events,
        attempt_id,
        step_index,
    )
    .map(|position| data.session_event_start as i64 + position as i64)
}

/// Index in `events` of the attempt's last event that replays to `step_index`.
fn own_step_event(
    steps: &[StepRecord],
    step_start: u64,
    events: &[Value],
    attempt_id: &str,
    step_index: i64,
) -> Option<usize> {
    events.iter().rposition(|event| {
        event.get("attemptId").and_then(Value::as_str) == Some(attempt_id)
            && event_step_index(steps, step_start, event) == step_index
    })
}

fn completed_step_at(steps: &[StepRecord], event_at: i64) -> i64 {
    steps
        .iter()
        .enumerate()
        .rfind(|(_, step)| {
            parse_timestamp_ms(&step.finished_at).is_some_and(|finished| finished <= event_at)
        })
        .map(|(index, _)| index as i64)
        .unwrap_or(-1)
}

fn graph_position_label(at_latest: bool, live: bool) -> &'static str {
    match (at_latest, live) {
        (false, _) => "(replay)",
        (true, true) => "(live)",
        (true, false) => "(latest)",
    }
}

fn pane_border(palette: &Palette, focused: bool) -> Style {
    Style::default().fg(if focused {
        palette.border_focused
    } else {
        palette.border
    })
}

/// The details column leads with what matters: status, the attempt, timing
/// and routing, then the content. Timestamps and ids move to a "more"
/// section after the output.
fn node_panel_detail(mut detail: step_details::StepDetail) -> step_details::StepDetail {
    const LEAD: [&str; 5] = ["attempt", "duration", "switch on", "command", "exit code"];
    let (lead, rest): (Vec<_>, Vec<_>) = detail
        .fields
        .into_iter()
        .partition(|(label, _)| LEAD.contains(&label.as_str()));
    // A single attempt says nothing.
    detail.fields = lead
        .into_iter()
        .filter(|(label, value)| !(label == "attempt" && value == "1 of 1"))
        .map(|(label, value)| {
            if label == "attempt" {
                let which = match value.split_once(" of ") {
                    Some(("1", _)) => " (first)",
                    Some((shown, total)) if shown == total => " (latest)",
                    _ => "",
                };
                (label, format!("{value}{which}"))
            } else {
                (label, value)
            }
        })
        .collect();
    let label_width = rest.iter().map(|(label, _)| label.len()).max().unwrap_or(0);
    let body = rest
        .iter()
        .map(|(label, value)| format!("{label:<label_width$}  {value}"))
        .collect::<Vec<_>>()
        .join("\n");
    if !body.is_empty() {
        let at = detail
            .sections
            .iter()
            .position(|section| section.title == "definition")
            .unwrap_or(detail.sections.len());
        detail.sections.insert(
            at,
            step_details::Section {
                title: "more".to_string(),
                body: step_details::SectionBody::Code(body),
            },
        );
    }
    detail
}

/// Every time a stage ran up to the replay position, oldest first, then the
/// stage that runs now.
fn walk_stops(data: &RunData, replay: Option<i64>) -> Vec<node_walk::Stop> {
    let upper = replay.unwrap_or(data.step_total as i64 - 1) - data.step_start as i64;
    let mut stops: Vec<_> = data
        .state
        .steps
        .iter()
        .take((upper + 1).max(0) as usize)
        .map(|step| node_walk::Stop {
            node_id: step.node_id.clone(),
            attempt_id: Some(step.attempt_id.clone()),
        })
        .collect();
    if replay.is_none() {
        if let Some(node_id) = data.display.active_node(data.state) {
            stops.push(node_walk::Stop {
                node_id: node_id.to_string(),
                attempt_id: None,
            });
        }
    }
    stops
}

/// The attempts of `node_id` that have happened at the replay position,
/// oldest first.
fn visible_attempts<'a>(
    data: &RunData<'a>,
    node_id: &str,
    replay: Option<i64>,
) -> Vec<&'a StepRecord> {
    let upper = replay.unwrap_or(data.step_total as i64 - 1) - data.step_start as i64;
    data.state
        .steps
        .iter()
        .enumerate()
        .filter(|(index, step)| *index as i64 <= upper && step.node_id == node_id)
        .map(|(_, step)| step)
        .collect()
}

/// Details of one step at the replay position: the attempt named by
/// `attempt_id` when it has happened by then, else the latest one.
fn node_detail(
    data: &RunData,
    node_id: &str,
    replay: Option<i64>,
    attempt_id: Option<&str>,
) -> step_details::StepDetail {
    use step_details::{Level, Section, SectionBody};
    let attempts = visible_attempts(data, node_id, replay);
    let shown = attempt_id
        .and_then(|id| attempts.iter().position(|step| step.attempt_id == id))
        .or(attempts.len().checked_sub(1));
    let last = shown.map(|index| attempts[index]);
    let active = replay.is_none() && data.display.active_node(data.state) == Some(node_id);
    let (status, level) = match last.map(|step| step.outcome) {
        _ if active => ("running", Level::Running),
        Some(NodeOutcome::Ok) => ("completed", Level::Success),
        Some(NodeOutcome::Failed) => ("failed", Level::Error),
        Some(NodeOutcome::TimedOut) => ("timed out", Level::Warning),
        Some(NodeOutcome::Cancelled) => ("cancelled", Level::Warning),
        None if replay.is_none() && data.display.status.is_terminal() => {
            ("never ran", Level::Neutral)
        }
        None => ("not reached yet", Level::Neutral),
    };
    let mut fields: Vec<(String, String)> = Vec::new();
    let mut field = |label: &str, value: String| fields.push((label.to_string(), value));
    if let Some(index) = shown {
        field("attempt", format!("{} of {}", index + 1, attempts.len()));
    }
    if let Some(step) = last {
        field("duration", step_duration(step));
        field("started", step.started_at.clone());
        field("finished", step.finished_at.clone());
        field("attempt id", step.attempt_id.clone());
        if let Some(action) = &step.action {
            field("action type", action.action_type.clone());
            if let Some(command) = &action.command {
                field("command", command.clone());
            }
            if let Some(args) = &action.args {
                field("arguments", serde_json::to_string(args).unwrap_or_default());
            }
            if let Some(cwd) = &action.cwd {
                field("working dir", cwd.clone());
            }
            if let Some(exit_code) = &action.exit_code {
                field("exit code", exit_code.to_string());
            }
        }
    }
    if let Some(snapshot) = data.snapshot {
        for edge in &snapshot.edges {
            match edge {
                EdgeDef::Simple { from, to } if from == node_id => field("next", to.clone()),
                EdgeDef::Simple { from, to } if to == node_id => field("from", from.clone()),
                EdgeDef::Switch { from, switch } if from == node_id => {
                    field("switch on", switch.on.clone());
                    for (case, target) in &switch.cases {
                        field(
                            "branch",
                            format!("{case} -> {}", target.as_str().unwrap_or_default()),
                        );
                    }
                }
                _ => {}
            }
        }
    }
    let resolved =
        |value: &Value| resolved_detail_value(value, data.run_dir, &data.remote_artifacts);
    // Free text renders as markdown; structured values as readable fields.
    let content = |value: &Value| match resolved(value) {
        Value::String(text) => SectionBody::Markdown(text),
        other => SectionBody::Value(other),
    };
    let mut sections = Vec::new();
    if let Some(step) = last {
        if let Some(error) = &step.error {
            sections.push(Section {
                title: "error".to_string(),
                body: SectionBody::Markdown(error.clone()),
            });
        }
        if !step.output.is_null() {
            let output = resolved(&step.output);
            sections.push(Section {
                title: "output".to_string(),
                body: match human_decision_markdown(&output) {
                    Some(markdown) => SectionBody::Markdown(markdown),
                    None => SectionBody::Value(output),
                },
            });
        }
        if !step.prompt.is_null() {
            sections.push(Section {
                title: "prompt".to_string(),
                body: content(&step.prompt),
            });
        }
    }
    if let Some(definition) = data
        .snapshot
        .and_then(|snapshot| snapshot.nodes.get(node_id))
    {
        let definition = resolved(definition);
        sections.push(Section {
            title: "definition".to_string(),
            body: SectionBody::Code(
                serde_json::to_string_pretty(&definition)
                    .unwrap_or_else(|_| definition.to_string()),
            ),
        });
    }
    step_details::StepDetail {
        node_id: node_id.to_string(),
        status: status.to_string(),
        level,
        fields,
        sections,
    }
}

fn step_duration(step: &StepRecord) -> String {
    let duration = parse_timestamp_ms(&step.finished_at).unwrap_or(0)
        - parse_timestamp_ms(&step.started_at).unwrap_or(0);
    format_duration(duration)
}

/// Collect artifact references from the current server-owned run view.
fn collect_artifact_paths(value: &Value, paths: &mut Vec<String>) {
    if let Some(artifact) = crate::state::types::as_artifact_ref(value) {
        paths.push(artifact.path);
        return;
    }
    if let Some(escaped) = crate::state::types::as_escaped(value) {
        if let Some(object) = escaped.as_object() {
            for item in object.values() {
                collect_artifact_paths(item, paths);
            }
        }
        return;
    }
    match value {
        Value::Array(items) => {
            for item in items {
                collect_artifact_paths(item, paths);
            }
        }
        Value::Object(object) => {
            for item in object.values() {
                collect_artifact_paths(item, paths);
            }
        }
        _ => {}
    }
}

fn resolve_remote_artifacts(
    value: &Value,
    artifacts: &HashMap<String, std::result::Result<String, String>>,
) -> Value {
    if let Some(artifact) = crate::state::types::as_artifact_ref(value) {
        return match artifacts.get(&artifact.path) {
            Some(Ok(content)) if artifact.media_type == "application/json" => {
                serde_json::from_str(content).unwrap_or_else(|error| {
                    Value::String(format!("«artifact error: invalid JSON: {error}»"))
                })
            }
            Some(Ok(content)) => Value::String(content.clone()),
            Some(Err(error)) => Value::String(format!("«artifact error: {error}»")),
            None => value.clone(),
        };
    }
    if let Some(escaped) = crate::state::types::as_escaped(value) {
        return match escaped.as_object() {
            Some(object) => Value::Object(
                object
                    .iter()
                    .map(|(key, item)| (key.clone(), resolve_remote_artifacts(item, artifacts)))
                    .collect(),
            ),
            None => escaped.clone(),
        };
    }
    match value {
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| resolve_remote_artifacts(item, artifacts))
                .collect(),
        ),
        Value::Object(object) => Value::Object(
            object
                .iter()
                .map(|(key, item)| (key.clone(), resolve_remote_artifacts(item, artifacts)))
                .collect(),
        ),
        scalar => scalar.clone(),
    }
}

fn resolve_detail_value(
    value: &Value,
    _run_dir: Option<&std::path::Path>,
    remote_artifacts: &HashMap<String, std::result::Result<String, String>>,
) -> Value {
    resolve_remote_artifacts(value, remote_artifacts)
}

/// Compact single-line preview of a persisted value. Artifact references use
/// local checked reads or the bounded remote artifact cache.
fn preview_value(
    value: &Value,
    run_dir: Option<&std::path::Path>,
    remote_artifacts: &HashMap<String, std::result::Result<String, String>>,
) -> String {
    let _ = run_dir;
    let decoded = resolve_remote_artifacts(value, remote_artifacts);
    let text = match decoded {
        Value::String(text) => text,
        Value::Null => return "—".to_string(),
        other => serde_json::to_string(&other).unwrap_or_default(),
    };
    let sanitized = sanitize_text(&text);
    let chars: Vec<char> = sanitized.chars().collect();
    if chars.len() > 200 {
        format!("{}…", chars[..200].iter().collect::<String>())
    } else {
        sanitized
    }
}

fn push_detail_line(
    lines: &mut Vec<Line<'static>>,
    label: &str,
    value: &str,
    width: usize,
    palette: &Palette,
) {
    let label_width = 14usize.min(width.saturating_sub(1));
    let body_width = width.saturating_sub(label_width).max(20);
    let text = sanitize_text(value);
    let chars: Vec<char> = text.chars().collect();
    let chunks: Vec<String> = if chars.is_empty() {
        vec!["—".to_string()]
    } else {
        chars
            .chunks(body_width)
            .map(|chunk| chunk.iter().collect())
            .collect()
    };
    for (index, chunk) in chunks.into_iter().enumerate() {
        let label_text = if index == 0 {
            format!("{label:<label_width$}")
        } else {
            " ".repeat(label_width)
        };
        lines.push(Line::from(vec![
            Span::styled(label_text, Style::default().fg(palette.accent)),
            Span::styled(chunk, Style::default().fg(palette.text)),
        ]));
    }
}

fn resolved_detail_value(
    value: &Value,
    _run_dir: Option<&std::path::Path>,
    remote_artifacts: &HashMap<String, std::result::Result<String, String>>,
) -> Value {
    resolve_remote_artifacts(value, remote_artifacts)
}

/// A human-decision request as readable markdown, or `None` when `value` is
/// not one. The machine `subject` stays hidden; only its digest shows.
fn human_decision_markdown(value: &Value) -> Option<String> {
    if value.get("schema").and_then(Value::as_str) != Some("pi-workflows.human-decision-request.v1")
    {
        return None;
    }
    let mut out: Vec<String> = Vec::new();
    if let Some(title) = value.get("title").and_then(Value::as_str) {
        out.push(format!("## {title}"));
    }
    let Some(presentation) = value.get("presentation") else {
        out.push("*Invalid readable presentation*".to_string());
        return Some(out.join("\n\n"));
    };
    if let Some(summary) = presentation.get("summary").and_then(Value::as_str) {
        out.push(summary.to_string());
    }
    for block in presentation
        .get("blocks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let text = |key: &str| block.get(key).and_then(Value::as_str);
        match block.get("kind").and_then(Value::as_str) {
            Some("section") => {
                if let Some(title) = text("title") {
                    out.push(format!("### {title}"));
                }
            }
            Some("paragraph") => {
                if let Some(body) = text("text") {
                    out.push(body.to_string());
                }
            }
            Some("preformatted") => {
                if let Some(body) = text("text") {
                    out.push(format!("```\n{body}\n```"));
                }
            }
            Some("bullets") => {
                let items: Vec<String> = block
                    .get("items")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(|item| format!("- {item}"))
                    .collect();
                if !items.is_empty() {
                    out.push(items.join("\n"));
                }
            }
            Some("fields") => {
                let items: Vec<String> = block
                    .get("items")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|item| {
                        Some(format!(
                            "- **{}**: {}",
                            item.get("label").and_then(Value::as_str)?,
                            item.get("value").and_then(Value::as_str)?
                        ))
                    })
                    .collect();
                if !items.is_empty() {
                    out.push(items.join("\n"));
                }
            }
            _ => out.push("*Unsupported presentation block*".to_string()),
        }
    }
    let choices: Vec<String> = value
        .get("choices")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|choices| choices.values())
        .filter_map(|choice| {
            let label = choice.get("label").and_then(Value::as_str)?;
            Some(
                match choice.pointer("/input/prompt").and_then(Value::as_str) {
                    Some(prompt) => format!("- **{label}** (asks: {prompt})"),
                    None => format!("- **{label}**"),
                },
            )
        })
        .collect();
    if !choices.is_empty() {
        out.push(format!("### Choices\n\n{}", choices.join("\n")));
    }
    let mut meta = Vec::new();
    if let Some(digest) = value.get("presentationDigest").and_then(Value::as_str) {
        meta.push(format!("- presentation: `{digest}`"));
    }
    if let Some(digest) = value.get("subjectDigest").and_then(Value::as_str) {
        meta.push(format!("- subject: `{digest}`"));
    }
    if let Some(revision) = value.get("revision").and_then(Value::as_u64) {
        meta.push(format!("- revision: {revision}"));
    }
    if !meta.is_empty() {
        out.push(meta.join("\n"));
    }
    Some(out.join("\n\n"))
}

fn trace_events_for_scope<'a>(
    events: &'a [Value],
    visible_steps: &[StepRecord],
    selected_step: Option<&StepRecord>,
    scope: TraceScope,
) -> Vec<&'a Value> {
    match scope {
        TraceScope::SelectedAttempt => {
            let Some(attempt_id) = selected_step.map(|step| step.attempt_id.as_str()) else {
                return Vec::new();
            };
            events
                .iter()
                .filter(|event| event.get("attemptId").and_then(Value::as_str) == Some(attempt_id))
                .collect()
        }
        TraceScope::ReplayVisible => {
            let attempts: HashSet<&str> = visible_steps
                .iter()
                .map(|step| step.attempt_id.as_str())
                .collect();
            let cutoff = events
                .iter()
                .filter(|event| {
                    event
                        .get("attemptId")
                        .and_then(Value::as_str)
                        .is_some_and(|attempt| attempts.contains(attempt))
                })
                .filter_map(|event| event.get("seq").and_then(Value::as_u64))
                .max();
            cutoff.map_or_else(Vec::new, |cutoff| {
                events
                    .iter()
                    .filter(|event| event.get("seq").and_then(Value::as_u64).unwrap_or(0) <= cutoff)
                    .collect()
            })
        }
        TraceScope::LoadedPage => events.iter().collect(),
    }
}

#[allow(clippy::too_many_arguments)]
fn trace_lines(
    events: &[Value],
    visible_steps: &[StepRecord],
    selected_step: Option<&StepRecord>,
    scope: TraceScope,
    selected_index: usize,
    payload_expanded: bool,
    width: usize,
    palette: &Palette,
) -> Vec<Line<'static>> {
    let filtered = trace_events_for_scope(events, visible_steps, selected_step, scope);
    let selected_index = selected_index.min(filtered.len().saturating_sub(1));
    let mut lines = vec![Line::from(vec![
        Span::styled("scope: ", Style::default().fg(palette.accent)),
        Span::styled(scope.label(), Style::default().fg(palette.text)),
        Span::styled(
            "  v: change scope  Enter: payload",
            Style::default().fg(palette.muted),
        ),
    ])];
    for (index, event) in filtered.iter().enumerate() {
        let seq = event.get("seq").and_then(Value::as_u64).unwrap_or(0);
        let event_type = sanitize_text(event.get("type").and_then(Value::as_str).unwrap_or("?"));
        let node = event
            .get("nodeId")
            .and_then(Value::as_str)
            .map(|node| format!(" {}", sanitize_text(node)))
            .unwrap_or_default();
        let style = match event_type.as_str() {
            "node_failed" | "run_failed" => Style::default().fg(palette.error),
            "run_completed" => Style::default().fg(palette.success),
            "node_started" => Style::default().fg(palette.running),
            _ => Style::default().fg(palette.text),
        };
        let marker = if index == selected_index { "▶" } else { " " };
        lines.push(Line::from(vec![
            Span::styled(marker, Style::default().fg(palette.replay_focus)),
            Span::styled(format!("{seq:>5} "), Style::default().fg(palette.muted)),
            Span::styled(event_type, style),
            Span::styled(node, Style::default().fg(palette.subtext)),
        ]));
        if index == selected_index && payload_expanded {
            let payload = event.get("payload").unwrap_or(&Value::Null);
            let rendered =
                serde_json::to_string_pretty(payload).unwrap_or_else(|_| payload.to_string());
            for logical_line in rendered.lines() {
                push_detail_line(&mut lines, "", logical_line, width, palette);
            }
        }
    }
    if filtered.is_empty() {
        lines.push(Line::from(Span::styled(
            "No events in this scope.",
            Style::default().fg(palette.muted),
        )));
    }
    lines
}

fn capture_integrity(data: &RunData) -> CaptureIntegrity {
    if data.session_entry_total != data.session_entries.len() as u64
        || data.session_event_total != data.session_events.len() as u64
    {
        return CaptureIntegrity {
            status: "paged",
            diagnostics: vec!["integrity applies to the complete durable capture".into()],
        };
    }
    let entries: Result<Vec<SessionEntryRecord>, _> = data
        .session_entries
        .iter()
        .cloned()
        .map(serde_json::from_value)
        .collect();
    let events: Result<Vec<SessionEventRecord>, _> = data
        .session_events
        .iter()
        .cloned()
        .map(serde_json::from_value)
        .collect();
    let capture: Result<Option<SessionCapture>, _> = data
        .session_capture
        .cloned()
        .map(serde_json::from_value)
        .transpose();
    let (Ok(entries), Ok(events), Ok(capture)) = (entries, events, capture) else {
        return CaptureIntegrity {
            status: "invalid",
            diagnostics: vec!["invalid temporal session record".into()],
        };
    };
    assess_capture(
        data.session_bound,
        &entries,
        &events,
        capture.as_ref(),
        data.session_events_malformed,
        data.session_events_torn_tail,
        data.state.status.is_terminal(),
    )
}

fn page_range(start: u64, length: usize, total: u64) -> String {
    if total == 0 || length == 0 {
        "empty".to_string()
    } else {
        format!("showing {}-{}", start + 1, start + length as u64)
    }
}

fn display_reason_content(display: &WorkflowDisplay) -> Option<String> {
    match display.reason_content.as_ref()? {
        Value::Null => None,
        Value::String(text) => Some(text.clone()),
        other => Some(serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string())),
    }
}

fn info_lines(data: &RunData, run_id: &str, palette: &Palette) -> Vec<Line<'static>> {
    let state = data.state;
    let label =
        |text: &str| Span::styled(format!("{text:<14}"), Style::default().fg(palette.accent));
    // Everything below except the derived counts is run-derived text.
    let mut lines = vec![
        Line::from(vec![label("run"), Span::raw(sanitize_text(run_id))]),
        Line::from(vec![
            label("workflow"),
            Span::raw(sanitize_text(&state.workflow_name)),
        ]),
        Line::from(vec![
            label("status"),
            Span::styled(
                data.display.status.label().to_string(),
                status_style(data.display.status, palette),
            ),
        ]),
        Line::from(vec![
            label("started"),
            Span::raw(sanitize_text(&state.started_at)),
        ]),
    ];
    if let Some(reason) = &data.display.reason {
        lines.push(Line::from(vec![
            label("reason"),
            Span::raw(sanitize_text(reason)),
        ]));
    }
    if let Some(content) = display_reason_content(data.display) {
        for (index, logical_line) in content.lines().enumerate() {
            lines.push(Line::from(vec![
                if index == 0 {
                    label("reason detail")
                } else {
                    Span::raw(" ".repeat(14))
                },
                Span::raw(sanitize_text(logical_line)),
            ]));
        }
    }
    if data.display.status.is_terminal() {
        if let Some(finished) = &state.finished_at {
            lines.push(Line::from(vec![
                label("finished"),
                Span::raw(sanitize_text(finished)),
            ]));
        }
    }
    if let Some(source) = &state.workflow_source {
        lines.push(Line::from(vec![
            label("source"),
            Span::raw(sanitize_text(&source.display())),
        ]));
    }
    if let Some(detail) = &state.status_detail {
        lines.push(Line::from(vec![
            label("detail"),
            Span::raw(sanitize_text(detail)),
        ]));
    }
    if let Some(error) = &state.error {
        lines.push(Line::from(vec![
            label("error"),
            Span::styled(sanitize_text(error), Style::default().fg(palette.error)),
        ]));
    }
    lines.push(Line::from(vec![
        label("trace"),
        Span::raw(format!(
            "{} events (seq {})",
            data.trace_total, state.trace_seq
        )),
    ]));
    lines.extend(progress_info_lines(data.events, palette));
    if !data.settings_scopes.is_empty() {
        lines.push(Line::from(vec![
            label("settings"),
            Span::raw(format!(
                "{} scope(s) · {}",
                data.settings_total,
                page_range(
                    data.settings_start,
                    data.settings_scopes.len(),
                    data.settings_total
                )
            )),
        ]));
        for scope in data.settings_scopes {
            let mount = scope
                .get("mountPath")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .unwrap_or("root");
            let invocation = scope.get("invocation").and_then(Value::as_u64).unwrap_or(0);
            let change = scope
                .get("changeNumber")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            lines.push(Line::from(vec![
                label("settings scope"),
                Span::raw(format!(
                    "{} #{} · change {}",
                    sanitize_text(mount),
                    invocation,
                    change
                )),
            ]));
        }
    }
    if let Some(queue) = data.follow_up_queue {
        let presentation = queue
            .get("presentationState")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let items = queue
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        lines.push(Line::from(vec![
            label("follow-ups"),
            Span::raw(format!(
                "{} item(s) · {} · presentation {}",
                data.follow_up_total,
                page_range(data.follow_up_start, items.len(), data.follow_up_total),
                sanitize_text(presentation)
            )),
        ]));
        for item in items {
            let order = item.get("order").and_then(Value::as_u64).unwrap_or(0);
            let state = item
                .get("state")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            lines.push(Line::from(vec![
                label("follow-up"),
                Span::raw(format!("{} · {}", order, sanitize_text(state))),
            ]));
        }
    }
    if let Some(updates) = &state.updates {
        lines.push(Line::from(vec![
            label("updates"),
            Span::raw(format!(
                "{} current key(s) · {}",
                data.update_total,
                page_range(data.update_start, updates.len(), data.update_total)
            )),
        ]));
    }
    if data.settings_total > data.settings_scopes.len() as u64
        || data.follow_up_total
            > data
                .follow_up_queue
                .and_then(|queue| queue.get("items"))
                .and_then(Value::as_array)
                .map_or(0, |items| items.len() as u64)
        || data.update_total
            > state
                .updates
                .as_ref()
                .map_or(0, |updates| updates.len() as u64)
    {
        lines.push(Line::from(Span::styled(
            "< previous inspector page · > next inspector page",
            Style::default().fg(palette.muted),
        )));
    }
    let capture = capture_integrity(data);
    lines.push(Line::from(vec![
        label("session"),
        Span::raw(if data.session_bound {
            format!(
                "{} entries · {} events",
                data.session_entry_total, data.session_event_total
            )
        } else {
            "not bound".to_string()
        }),
    ]));
    lines.push(Line::from(vec![
        label("capture"),
        Span::styled(
            capture.status.to_string(),
            if matches!(capture.status, "failed" | "invalid") {
                Style::default().fg(palette.error)
            } else {
                Style::default().fg(palette.subtext)
            },
        ),
    ]));
    for diagnostic in capture.diagnostics {
        lines.push(Line::from(vec![
            label("capture issue"),
            Span::styled(
                sanitize_text(&diagnostic),
                Style::default().fg(palette.warning),
            ),
        ]));
    }
    if data.possibly_interrupted {
        lines.push(Line::from(Span::styled(
            "run may have been interrupted (no writes for 60s)",
            Style::default().fg(palette.timed_out),
        )));
    }
    if let Some(output) = &state.final_output {
        lines.push(Line::from(""));
        lines.push(Line::from(vec![
            label("final output"),
            Span::raw(preview_value(output, data.run_dir, &data.remote_artifacts)),
        ]));
    }
    lines
}

fn progress_info_lines(events: &[Value], palette: &Palette) -> Vec<Line<'static>> {
    let mut tracks: HashMap<String, Vec<(i64, Value)>> = HashMap::new();
    for event in events {
        if event.get("type").and_then(Value::as_str) != Some("update_published")
            || event.pointer("/payload/type").and_then(Value::as_str) != Some("progress")
        {
            continue;
        }
        let Some(key) = event.pointer("/payload/key").and_then(Value::as_str) else {
            continue;
        };
        let Some(data) = event
            .pointer("/payload/data")
            .filter(|value| value.is_object())
        else {
            continue;
        };
        let Some(at) = event
            .get("at")
            .and_then(Value::as_str)
            .and_then(parse_timestamp_ms)
        else {
            continue;
        };
        tracks
            .entry(key.to_string())
            .or_default()
            .push((at, data.clone()));
    }
    let mut keys: Vec<String> = tracks.keys().cloned().collect();
    keys.sort_by_key(|key| (key != "overall", key.clone()));
    if keys.is_empty() {
        return Vec::new();
    }
    let label =
        |text: &str| Span::styled(format!("{text:<14}"), Style::default().fg(palette.accent));
    let mut lines = vec![Line::from("")];
    for key in keys {
        let samples = tracks.get(&key).expect("progress key exists");
        let Some((latest_at, latest)) = samples.last() else {
            continue;
        };
        let name = latest.get("label").and_then(Value::as_str).unwrap_or(&key);
        let status = latest
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let completed = latest.get("completed").and_then(Value::as_f64);
        let total = latest.get("total").and_then(Value::as_f64);
        let unit = latest.get("unit").and_then(Value::as_str).unwrap_or("");
        let count = match (completed, total) {
            (Some(done), Some(all)) => format!(
                "{} / {} {}",
                compact_number(done),
                compact_number(all),
                sanitize_text(unit)
            ),
            (Some(done), None) => format!("{} {}", compact_number(done), sanitize_text(unit)),
            _ => status.to_string(),
        };
        lines.push(Line::from(vec![
            label("progress"),
            Span::raw(format!("{} · {}", sanitize_text(name), count.trim())),
        ]));

        let mut detail = Vec::new();
        let source_at = latest
            .get("sourceUpdatedAt")
            .and_then(Value::as_str)
            .and_then(parse_timestamp_ms)
            .unwrap_or(*latest_at);
        let source_eta = latest
            .get("sourceEstimatedFinishAt")
            .and_then(Value::as_str)
            .and_then(parse_timestamp_ms)
            .filter(|finish| *finish > source_at && *finish > now_ms());
        let terminal = matches!(status, "completed" | "failed" | "cancelled");
        if !terminal {
            if let Some(finish) = source_eta {
                detail.push(format!("source ETA {}", format_eta_ms(finish - now_ms())));
            } else if !matches!(status, "waiting" | "blocked") {
                let rates = progress_rates(current_progress_epoch(samples));
                if let (Some(all), Some(done), Some(median)) =
                    (total, completed, median_value(&rates))
                {
                    if median > 0.0 {
                        detail.push(format!(
                            "ETA {}",
                            format_eta_ms(((all - done).max(0.0) / median) as i64)
                        ));
                        detail.push(format!("rate {}/min", compact_number(median * 60_000.0)));
                        detail.push(format!("{} confidence", progress_confidence(&rates)));
                    } else {
                        detail.push("ETA unavailable".to_string());
                    }
                } else {
                    detail.push("ETA unavailable".to_string());
                }
            }
        }
        detail.push(format!("{} samples", current_progress_epoch(samples).len()));
        detail.push(format!(
            "updated {}",
            format_eta_ms((now_ms() - *latest_at).max(0))
        ));
        lines.push(Line::from(vec![
            label("estimate"),
            Span::styled(detail.join(" · "), Style::default().fg(palette.subtext)),
        ]));
    }
    lines
}

fn current_progress_epoch(samples: &[(i64, Value)]) -> &[(i64, Value)] {
    let mut start = 0;
    for index in 1..samples.len() {
        if progress_resets(&samples[index - 1].1, &samples[index].1) {
            start = index;
        }
    }
    &samples[start..]
}

fn progress_resets(previous: &Value, current: &Value) -> bool {
    let changed_identity = previous.get("phase") != current.get("phase")
        || previous.get("unit") != current.get("unit")
        || previous.get("total") != current.get("total");
    let decreased = match (
        previous.get("completed").and_then(Value::as_f64),
        current.get("completed").and_then(Value::as_f64),
    ) {
        (Some(before), Some(after)) => after < before,
        _ => false,
    };
    let previous_status = previous
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let current_status = current
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    changed_identity
        || decreased
        || (matches!(previous_status, "completed" | "failed" | "cancelled")
            && !matches!(current_status, "completed" | "failed" | "cancelled"))
}

fn progress_rates(samples: &[(i64, Value)]) -> Vec<f64> {
    let start = samples.len().saturating_sub(9);
    let mut rates = Vec::new();
    for pair in samples[start..].windows(2) {
        let (previous_at, previous) = &pair[0];
        let (current_at, current) = &pair[1];
        let elapsed = current_at - previous_at;
        let before = previous.get("completed").and_then(Value::as_f64);
        let after = current.get("completed").and_then(Value::as_f64);
        if elapsed > 0 && before.is_some() && after.is_some() {
            rates.push((after.unwrap_or(0.0) - before.unwrap_or(0.0)) / elapsed as f64);
        }
    }
    rates.sort_by(f64::total_cmp);
    rates
}

fn median_value(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    let middle = values.len() / 2;
    Some(if values.len().is_multiple_of(2) {
        (values[middle - 1] + values[middle]) / 2.0
    } else {
        values[middle]
    })
}

fn progress_confidence(rates: &[f64]) -> &'static str {
    if rates.len() < 2 {
        return "low";
    }
    let median = median_value(rates).unwrap_or(0.0);
    if median <= 0.0 {
        return "low";
    }
    let p25 = rates[((rates.len() - 1) as f64 * 0.25).round() as usize];
    let p75 = rates[((rates.len() - 1) as f64 * 0.75).round() as usize];
    let spread = (p75 - p25) / median;
    if rates.len() >= 5 && spread <= 0.25 {
        "high"
    } else if spread <= 0.5 {
        "medium"
    } else {
        "low"
    }
}

fn compact_number(value: f64) -> String {
    if value.fract().abs() < f64::EPSILON {
        format!("{value:.0}")
    } else {
        format!("{value:.2}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    }
}

fn format_eta_ms(ms: i64) -> String {
    let seconds = ms.max(0) / 1_000;
    if seconds < 60 {
        format!("{seconds}s")
    } else if seconds < 3_600 {
        format!("{}m", (seconds + 59) / 60)
    } else if seconds < 86_400 {
        format!("{:.1}h", seconds as f64 / 3_600.0)
    } else {
        format!("{:.1}d", seconds as f64 / 86_400.0)
    }
}

struct TransportOptions<'a> {
    temporal_replay: Option<i64>,
    playing: bool,
    speed: u16,
    diagnostic: Option<&'a str>,
}

fn draw_transport(
    frame: &mut Frame,
    area: Rect,
    data: Option<(&RunData, i64, bool)>,
    options: TransportOptions<'_>,
    palette: &Palette,
) -> timeline::TimelineGeometry {
    let elapsed = data.map(|(data, _, at_latest)| {
        let state = data.state;
        let now = now_ms();
        let end = if at_latest {
            display_end_ms(data.display.status, state.finished_at.as_deref(), now)
        } else {
            state
                .finished_at
                .as_deref()
                .and_then(parse_timestamp_ms)
                .unwrap_or(now)
        };
        let start = parse_timestamp_ms(&state.started_at).unwrap_or(end);
        format_duration((end - start).max(0))
    });
    let view = data.map(|(data, bounded_index, at_latest)| {
        // Step-based replay (a node with no session event on its own step)
        // has no event position; show the step instead of the last event.
        let temporal =
            data.session_event_total > 0 && (at_latest || options.temporal_replay.is_some());
        timeline::TimelineView {
            status: if at_latest {
                data.display.status
            } else {
                data.state.status
            },
            paused: at_latest && data.display.status == RunStatus::Paused,
            elapsed: elapsed.as_deref().unwrap_or("0ms"),
            steps: if temporal {
                data.session_event_total as usize
            } else {
                data.step_total as usize
            },
            position: if temporal {
                options
                    .temporal_replay
                    .unwrap_or(data.session_event_total as i64 - 1)
            } else {
                bounded_index
            },
            step: bounded_index,
            step_total: data.step_total as usize,
            temporal,
            at_latest,
            live: data.live,
            playing: options.playing,
            speed: options.speed,
            diagnostic: options.diagnostic,
        }
    });
    timeline::render(frame, area, view, palette)
}

#[cfg(test)]
mod tests {
    use super::{
        cached_graph, clamp_camera_axis, collect_artifact_paths, completed_step_at, contains,
        current_progress_epoch, display_end_ms, display_reason_content, event_step_index,
        fitting_style, graph_camera, graph_position_label, human_decision_markdown,
        inspector_tab_label, inspector_tab_layout, loading_message, next_page_cursor,
        own_step_event, page_range, parse_run_summary, progress_rates, reconcile_selected_run,
        resolve_remote_artifacts, run_panels, step_projection_contains, temporal_delay_from_page,
        temporal_through_seq, trace_events_for_scope, valid_session_binding, GraphCacheKey,
        GraphNodeStyle, InspectorTab, NodeBounds, Panel, Rect, RenderedGraph, StepRecord,
        TemporalDelay, TraceScope,
    };
    use serde_json::json;
    use std::collections::HashMap;
    use std::time::Duration;

    #[test]
    fn loading_message_distinguishes_pending_data_from_invalid_data() {
        assert_eq!(loading_message(None, None), "Loading run…");
        assert_eq!(
            loading_message(Some("Workflow run snapshot is invalid."), None),
            "Workflow run snapshot is invalid."
        );
        assert_eq!(
            loading_message(None, Some("connection closed")),
            "connection closed"
        );
    }

    #[test]
    fn run_summary_uses_the_server_display_status() {
        let summary = parse_run_summary(&json!({
            "manifest": {
                "schema":"pi-workflows.run-manifest.v1",
                "runId":"run-1",
                "workflowName":"smoke",
                "startedAt":"2026-01-01T00:00:00.000Z",
                "finishedAt":null,
                "status":"waiting",
                "traceSchema":"pi-workflows.trace-event.v1",
                "paths":{"workflow":"server","state":"server","trace":"server"}
            },
            "display": {
                "status":"running",
                "activity":"origin_turn",
                "controls":["pause","cancel"],
                "reason":null
            },
            "live":true,
            "possiblyInterrupted":false
        }))
        .expect("run summary should decode");

        assert_eq!(
            summary.display.status,
            crate::state::types::RunStatus::Running
        );
    }

    #[test]
    fn display_reason_content_renders_the_complete_hydrated_server_value() {
        let display: crate::state::types::WorkflowDisplay = serde_json::from_value(json!({
            "status":"failed",
            "activity":null,
            "controls":[],
            "reason":"Complete workflow failure details are available.",
            "reasonContent":"complete failure reason"
        }))
        .unwrap();

        assert_eq!(
            display_reason_content(&display).as_deref(),
            Some("complete failure reason")
        );
    }

    #[test]
    fn running_display_keeps_elapsed_time_live() {
        let finished_at = "2026-01-01T00:00:05.000Z";
        let finished_ms = crate::format::parse_timestamp_ms(finished_at).unwrap();
        let now = finished_ms + 1_000;

        assert_eq!(
            display_end_ms(
                crate::state::types::RunStatus::Running,
                Some(finished_at),
                now,
            ),
            now
        );
        assert_eq!(
            display_end_ms(
                crate::state::types::RunStatus::Waiting,
                Some(finished_at),
                now,
            ),
            finished_ms
        );
    }

    #[test]
    fn progress_estimation_resets_on_phase_change() {
        let samples = vec![
            (
                0,
                json!({ "status": "running", "phase": "one", "completed": 0, "total": 100, "unit": "rows" }),
            ),
            (
                1_000,
                json!({ "status": "running", "phase": "one", "completed": 10, "total": 100, "unit": "rows" }),
            ),
            (
                2_000,
                json!({ "status": "running", "phase": "two", "completed": 0, "total": 50, "unit": "rows" }),
            ),
            (
                3_000,
                json!({ "status": "running", "phase": "two", "completed": 5, "total": 50, "unit": "rows" }),
            ),
        ];
        let epoch = current_progress_epoch(&samples);
        assert_eq!(epoch.len(), 2);
        assert_eq!(progress_rates(epoch), vec![0.005]);
    }

    #[test]
    fn single_run_selection_stays_on_the_requested_run() {
        assert_eq!(
            reconcile_selected_run(
                Some("requested-run".to_owned()),
                Some("newer-run"),
                false,
                false,
            ),
            Some("requested-run".to_owned())
        );
        assert_eq!(
            reconcile_selected_run(
                Some("missing-run".to_owned()),
                Some("newer-run"),
                false,
                true,
            ),
            Some("newer-run".to_owned())
        );
    }

    #[test]
    fn the_biggest_box_size_that_shows_the_whole_graph_wins() {
        let size = |style| {
            Some(match style {
                GraphNodeStyle::Box => (90, 80),
                GraphNodeStyle::Small => (60, 30),
                GraphNodeStyle::Line => (50, 20),
            })
        };
        assert_eq!(fitting_style((100, 90), size), Some(GraphNodeStyle::Box));
        assert_eq!(fitting_style((90, 33), size), Some(GraphNodeStyle::Small));
        // Nothing with a box fits: keep the shape, the view follows.
        assert_eq!(fitting_style((40, 25), size), Some(GraphNodeStyle::Small));
        assert_eq!(fitting_style((40, 25), |_| None), None);
    }

    #[test]
    fn opening_the_details_never_moves_the_graph() {
        for (width, height) in [(149, 40), (173, 33), (100, 20)] {
            let main = Rect::new(0, 1, width, height);
            let two = run_panels(main, Panel::Stages, false, false, 12);
            let three = run_panels(main, Panel::Details, false, true, 12);
            assert_eq!(two.details, Rect::default());
            assert_eq!(two.graph, three.graph);
            assert_eq!(two.graph.height, height);
            assert_eq!(two.stages.width + two.graph.width, width);
            assert_eq!(three.stages.height + three.details.height, height);
            assert!(three.details.height > three.stages.height);
        }
        // Maximized: the focused panel alone.
        let main = Rect::new(0, 1, 149, 40);
        for focus in [Panel::Stages, Panel::Graph, Panel::Details] {
            let panels = run_panels(main, focus, true, true, 12);
            let shown = match focus {
                Panel::Stages => panels.stages,
                Panel::Graph => panels.graph,
                Panel::Details => panels.details,
            };
            assert_eq!(shown, main);
        }
        // One column: the graph shows only while it has focus.
        let narrow = Rect::new(0, 1, 80, 22);
        assert_eq!(
            run_panels(narrow, Panel::Stages, false, false, 12).graph,
            Rect::default()
        );
        assert_eq!(
            run_panels(narrow, Panel::Graph, false, true, 12).graph,
            narrow
        );
    }

    #[test]
    fn inspector_tabs_are_visible_full_label_mouse_targets() {
        let area = Rect::new(10, 4, 80, 1);
        let hits = inspector_tab_layout(area);
        assert_eq!(hits.len(), InspectorTab::ALL.len());
        for hit in &hits {
            let label = inspector_tab_label(hit.tab, area.width);
            assert_eq!(hit.rect.width, label.chars().count() as u16);
            assert_eq!(
                hits.iter()
                    .find(|candidate| { contains(candidate.rect, hit.rect.x, hit.rect.y) })
                    .map(|candidate| candidate.tab),
                Some(hit.tab)
            );
        }
        for pair in hits.windows(2) {
            assert_eq!(pair[1].rect.x, pair[0].rect.right() + 1);
            assert!(!contains(
                pair[0].rect,
                pair[0].rect.right(),
                pair[0].rect.y
            ));
        }
    }

    #[test]
    fn inspector_tabs_keep_all_icon_buttons_on_narrow_panes() {
        let hits = inspector_tab_layout(Rect::new(0, 0, 20, 1));
        assert_eq!(hits.len(), InspectorTab::ALL.len());
        assert!(hits.iter().all(|hit| hit.rect.width == 3));
    }

    #[test]
    fn session_binding_requires_the_supported_schema() {
        assert!(valid_session_binding(Some(&json!({
            "schema": "pi-workflows.session-binding.v1"
        }))));
        assert!(!valid_session_binding(Some(&json!({ "schema": "future" }))));
        assert!(!valid_session_binding(Some(&json!("binding"))));
        assert!(!valid_session_binding(None));
    }

    #[test]
    fn temporal_playback_waits_for_missing_pages() {
        let tail = vec![serde_json::json!({"at": "2026-01-01T00:12:24.000Z"})];
        assert_eq!(
            temporal_delay_from_page(&tail, 744, -1, 1),
            TemporalDelay::Pending(0)
        );
        let first = vec![serde_json::json!({"at": "2026-01-01T00:00:00.000Z"})];
        assert_eq!(
            temporal_delay_from_page(&first, 0, -1, 1),
            TemporalDelay::Ready(Duration::ZERO)
        );
        let page = (0..256)
            .map(|second| {
                serde_json::json!({"at": format!("2026-01-01T00:{:02}:{:02}.000Z", second / 60, second % 60)})
            })
            .collect::<Vec<_>>();
        assert_eq!(
            temporal_delay_from_page(&page, 0, 255, 1),
            TemporalDelay::Pending(256)
        );
    }

    #[test]
    fn inspector_pages_keep_a_complete_navigation_path() {
        assert_eq!(next_page_cursor(0, 600, 256, 1), Some(256));
        assert_eq!(next_page_cursor(256, 600, 256, -1), Some(255));
        assert_eq!(next_page_cursor(344, 600, 256, 1), Some(472));
        assert_eq!(page_range(256, 256, 600), "showing 257-512");
    }

    #[test]
    fn replay_requires_graph_state_for_the_exact_cursor() {
        assert!(step_projection_contains(130, 130, 0, 256));
        assert!(!step_projection_contains(129, 130, 0, 256));
        assert!(!step_projection_contains(300, 300, 0, 256));
    }

    #[test]
    fn pre_capture_temporal_position_maps_to_sequence_zero() {
        let events = vec![serde_json::json!({ "seq": 1 })];
        assert_eq!(temporal_through_seq(&events, -1), 0);
        assert_eq!(temporal_through_seq(&events, 0), 1);
    }

    #[test]
    fn temporal_replay_hides_attempts_until_their_finish_time() {
        let steps = vec![StepRecord {
            attempt_id: "a1".into(),
            node_id: "agent".into(),
            node_type: "agent".into(),
            outcome: crate::state::types::NodeOutcome::Ok,
            started_at: "2026-01-01T00:00:01.000Z".into(),
            finished_at: "2026-01-01T00:00:05.000Z".into(),
            prompt: serde_json::Value::Null,
            output: serde_json::Value::Null,
            error: None,
            conversation: None,
            action: None,
            settings_scope_id: None,
            settings_change_number: None,
            settings_hash: None,
            assistant_message: None,
        }];
        assert_eq!(completed_step_at(&steps, 1_767_225_603_000), -1);
        assert_eq!(completed_step_at(&steps, 1_767_225_605_000), 0);
    }

    #[test]
    fn selecting_a_node_replays_to_its_own_step_not_later_session_events() {
        let step = |attempt: &str, node: &str, finished: &str| StepRecord {
            attempt_id: attempt.into(),
            node_id: node.into(),
            node_type: "agent".into(),
            outcome: crate::state::types::NodeOutcome::Ok,
            started_at: "2026-01-01T00:00:00.000Z".into(),
            finished_at: finished.into(),
            prompt: serde_json::Value::Null,
            output: serde_json::Value::Null,
            error: None,
            conversation: None,
            action: None,
            settings_scope_id: None,
            settings_change_number: None,
            settings_hash: None,
            assistant_message: None,
        };
        // Same shape as a real run: the review session kept emitting events
        // after the route step that followed it had already finished.
        let steps = vec![
            step("check", "check", "2026-01-01T00:00:10.000Z"),
            step("review", "review", "2026-01-01T00:00:20.000Z"),
            step("route", "route", "2026-01-01T00:00:20.005Z"),
        ];
        let event = |attempt: &str, at: &str| serde_json::json!({"attemptId": attempt, "at": at});
        let events = vec![
            event("review", "2026-01-01T00:00:15.000Z"),
            event("review", "2026-01-01T00:00:20.002Z"),
            event("review", "2026-01-01T00:00:26.000Z"),
        ];
        assert_eq!(event_step_index(&steps, 0, &events[2]), 2);
        assert_eq!(own_step_event(&steps, 0, &events, "review", 1), Some(1));
        // Every event after the step finished belongs to a later step: fall
        // back to step-based replay instead of jumping ahead.
        assert_eq!(own_step_event(&steps, 0, &events[2..], "review", 1), None);
        assert_eq!(
            event_step_index(&steps, 0, &serde_json::json!({"stepIndex": 7})),
            7
        );
    }

    #[test]
    fn graph_title_separates_replay_position_from_run_liveness() {
        assert_eq!(graph_position_label(false, true), "(replay)");
        assert_eq!(graph_position_label(false, false), "(replay)");
        assert_eq!(graph_position_label(true, true), "(live)");
        assert_eq!(graph_position_label(true, false), "(latest)");
    }

    #[test]
    fn the_camera_moves_only_when_the_selected_box_would_leave_the_panel() {
        use crate::canvas::{CanvasStyle, CharCanvas};
        let node = |id: &str, y: i64| NodeBounds {
            node_id: id.into(),
            x: 10,
            y,
            width: 20,
            height: 3,
        };
        let graph = |width: i64, height: i64| {
            let mut canvas = CharCanvas::new();
            canvas.put(width - 1, height - 1, 'x', CanvasStyle::Plain);
            RenderedGraph {
                canvas,
                node_bounds: vec![node("a", 0), node("b", 10), node("c", 60)],
            }
        };
        let tall = graph(40, 70);
        let at = |offset, id| graph_camera(Some(&tall), offset, (80, 30), Some(id));
        let start = at((0, 0), "a");
        assert_eq!(start, (-20, 0));
        // Still on screen: nothing moves. Off screen: just far enough.
        assert_eq!(at(start, "b"), start);
        let down = at(start, "c");
        assert_eq!(down, (-20, 37));
        assert_eq!(at(down, "c"), down);
        // A manual pan stays put, inside the graph.
        assert_eq!(
            graph_camera(Some(&tall), (0, 12), (80, 30), None),
            (-20, 12)
        );
        // A graph that fits is centred and never moves.
        let small = graph(40, 20);
        for id in ["a", "b"] {
            assert_eq!(
                graph_camera(Some(&small), (7, 9), (80, 30), Some(id)),
                (-20, -5)
            );
        }
        assert_eq!(clamp_camera_axis(500, 100, 80), 20);
    }

    #[test]
    fn loading_another_replay_position_keeps_the_visible_graph_and_camera() {
        use crate::canvas::{CanvasStyle, CharCanvas};

        let node = NodeBounds {
            node_id: "visible".into(),
            x: 82,
            y: 24,
            width: 20,
            height: 7,
        };
        let render = || {
            let mut canvas = CharCanvas::new();
            canvas.put(119, 39, 'x', CanvasStyle::Plain);
            Some(RenderedGraph {
                canvas,
                node_bounds: vec![node.clone()],
            })
        };
        let key = GraphCacheKey {
            run_id: "run".into(),
            graph_revision: 1,
            replay_position: 8,
            graph_cursor: 8,
            at_latest: false,
            node_style: Some(GraphNodeStyle::Box),
            elapsed_second: 0,
        };
        let mut cache = None;
        let viewport = (80, 30);
        let manual_offset = (32, 8);
        let initial = cached_graph(&mut cache, key.clone(), true, render);
        assert_eq!(
            graph_camera(initial, manual_offset, viewport, None),
            manual_offset
        );

        let pending = GraphCacheKey {
            replay_position: 4,
            ..key
        };
        let loading = cached_graph(&mut cache, pending.clone(), false, || {
            panic!("rendered while loading")
        });
        assert_eq!(loading.unwrap().node_bounds[0].node_id, "visible");
        assert_eq!(
            graph_camera(loading, manual_offset, viewport, None),
            manual_offset
        );

        let other_run = GraphCacheKey {
            run_id: "other-run".into(),
            ..pending.clone()
        };
        let empty = cached_graph(&mut cache, other_run, false, || {
            panic!("rendered while loading")
        });
        assert!(empty.is_none());
        assert_eq!(
            graph_camera(empty, manual_offset, viewport, None),
            manual_offset
        );

        let ready = GraphCacheKey {
            graph_cursor: 4,
            ..pending
        };
        let resolved = cached_graph(&mut cache, ready, true, render);
        assert_eq!(
            graph_camera(resolved, manual_offset, viewport, None),
            manual_offset
        );
        let other_size = GraphCacheKey {
            node_style: Some(GraphNodeStyle::Small),
            graph_cursor: 4,
            replay_position: 4,
            ..cache.as_ref().unwrap().key.clone()
        };
        assert!(cached_graph(&mut cache, other_size, false, || panic!(
            "rendered while loading"
        ))
        .is_none());
        assert_eq!(cache.unwrap().key.graph_cursor, 4);
    }

    #[test]
    fn remote_artifacts_recurse_into_escaped_object_children() {
        let value = json!({
            "$escaped": {
                "nested": {
                    "$artifact": {
                        "path": "artifacts/sha256/a.txt",
                        "mediaType": "text/plain",
                        "bytes": 4,
                        "sha256": "a"
                    }
                }
            }
        });
        let mut paths = Vec::new();
        collect_artifact_paths(&value, &mut paths);
        assert_eq!(paths, vec!["artifacts/sha256/a.txt"]);
        let artifacts =
            HashMap::from([("artifacts/sha256/a.txt".to_string(), Ok("body".to_string()))]);
        assert_eq!(
            resolve_remote_artifacts(&value, &artifacts),
            json!({"nested": "body"})
        );
    }

    #[test]
    fn v2_decision_inspector_shows_presentation_without_subject() {
        let request = json!({
            "schema": "pi-workflows.human-decision-request.v1",
            "title": "Approve readable plan",
            "subject": { "hiddenMachineValue": "do-not-show" },
            "subjectDigest": format!("sha256:{}", "a".repeat(64)),
            "presentationDigest": format!("sha256:{}", "b".repeat(64)),
            "revision": 2,
            "presentation": {
                "summary": "Review the readable plan.",
                "blocks": [
                    { "kind": "section", "title": "Changes" },
                    { "kind": "bullets", "items": ["Apply the safe change."] }
                ]
            },
            "choices": {
                "continue": { "label": "Continue" },
                "replan": {
                    "label": "Replan",
                    "input": { "prompt": "What should change?" }
                }
            }
        });
        let rendered = human_decision_markdown(&request).expect("a decision request");
        assert!(human_decision_markdown(&json!({"title": "plain"})).is_none());
        assert!(rendered.contains("Review the readable plan."));
        assert!(rendered.contains("Apply the safe change."));
        assert!(rendered.contains("What should change?"));
        assert!(!rendered.contains("hiddenMachineValue"));
        assert!(!rendered.contains("do-not-show"));
    }

    #[test]
    fn replay_visible_trace_stops_before_future_attempts() {
        let step: StepRecord = serde_json::from_value(json!({
            "attemptId": "a1",
            "nodeId": "plan",
            "nodeType": "agent",
            "outcome": "ok",
            "startedAt": "2026-01-01T00:00:00Z",
            "finishedAt": "2026-01-01T00:00:01Z",
            "prompt": null,
            "output": null
        }))
        .unwrap();
        let events = vec![
            json!({"seq": 1, "type": "run_started"}),
            json!({"seq": 2, "type": "node_started", "attemptId": "a1"}),
            json!({"seq": 3, "type": "node_completed", "attemptId": "a1"}),
            json!({"seq": 4, "type": "node_started", "attemptId": "a2"}),
        ];
        let visible = trace_events_for_scope(
            &events,
            std::slice::from_ref(&step),
            Some(&step),
            TraceScope::ReplayVisible,
        );
        assert_eq!(visible.len(), 3);
        assert_eq!(visible.last().unwrap()["seq"], 3);
        let selected = trace_events_for_scope(
            &events,
            std::slice::from_ref(&step),
            Some(&step),
            TraceScope::SelectedAttempt,
        );
        assert_eq!(selected.len(), 2);
    }

    #[test]
    fn details_hide_a_lone_attempt_and_name_the_first_and_latest() {
        let detail = |attempt: &str| crate::ui::step_details::StepDetail {
            node_id: "n".to_string(),
            status: "completed".to_string(),
            level: crate::ui::step_details::Level::Success,
            fields: vec![("attempt".to_string(), attempt.to_string())],
            sections: Vec::new(),
        };
        assert!(super::node_panel_detail(detail("1 of 1")).fields.is_empty());
        assert_eq!(
            super::node_panel_detail(detail("1 of 2")).fields[0].1,
            "1 of 2 (first)"
        );
        assert_eq!(
            super::node_panel_detail(detail("2 of 2")).fields[0].1,
            "2 of 2 (latest)"
        );
        assert_eq!(
            super::node_panel_detail(detail("2 of 3")).fields,
            vec![("attempt".to_string(), "2 of 3".to_string())]
        );
    }
}

#[cfg(test)]
mod screen_tests {
    use super::*;
    use serde_json::json;

    const WIDTH: u16 = 140;
    const HEIGHT: u16 = 40;

    fn manifest(run_id: &str, workflow: &str) -> Value {
        json!({
            "schema": "pi-workflows.run-manifest.v1",
            "runId": run_id,
            "workflowName": workflow,
            "startedAt": "2026-01-01T00:00:00.000Z",
            "finishedAt": "2026-01-01T00:00:03.000Z",
            "status": "completed",
            "traceSchema": "pi-workflows.trace-event.v1",
            "paths": {"workflow": "server", "state": "server", "trace": "server"}
        })
    }

    fn display() -> Value {
        json!({"status": "completed", "activity": null, "controls": [], "reason": null})
    }

    fn summary(run_id: &str, workflow: &str) -> Value {
        json!({"manifest": manifest(run_id, workflow), "display": display(), "live": false})
    }

    /// A finished run of plan -> build -> check that went back to build once.
    /// `skipped` is in the workflow and never ran.
    fn run_view(run_id: &str, workflow: &str) -> Value {
        let steps: Vec<Value> = ["plan", "build", "check", "build", "check"]
            .iter()
            .enumerate()
            .map(|(index, node)| {
                json!({
                    "attemptId": format!("{run_id}-attempt-{index}"),
                    "nodeId": node,
                    "nodeType": "agent",
                    "outcome": "ok",
                    "startedAt": format!("2026-01-01T00:00:0{index}.000Z"),
                    "finishedAt": format!("2026-01-01T00:00:0{index}.500Z"),
                    "prompt": null,
                    "output": {}
                })
            })
            .collect();
        let empty_page = json!({"start": 0, "total": 0, "items": []});
        json!({
            "schema": "pi-workflows.run-view.v1",
            "runId": run_id,
            "revision": 1,
            "runRevision": 1,
            "manifest": manifest(run_id, workflow),
            "state": {
                "schema": "pi-workflows.run-state.v1",
                "traceSeq": 1,
                "runId": run_id,
                "workflowName": workflow,
                "startedAt": "2026-01-01T00:00:00.000Z",
                "finishedAt": "2026-01-01T00:00:03.000Z",
                "updatedAt": "2026-01-01T00:00:03.000Z",
                "status": "completed",
                "input": {},
                "outputs": {},
                "results": {},
                "steps": steps
            },
            "workflow": {
                "schema": "pi-workflows.definition-snapshot.v1",
                "name": workflow,
                "startAt": "plan",
                "nodes": {
                    "plan": {"nodeType": "agent"},
                    "build": {"nodeType": "agent"},
                    "check": {"nodeType": "agent"},
                    "skipped": {"nodeType": "agent"}
                },
                "edges": [
                    {"from": "plan", "to": "build"},
                    {"from": "build", "to": "check"},
                    {"from": "check", "switch": {
                        "on": "$.next",
                        "cases": {"again": "build", "stop": "skipped"}
                    }}
                ]
            },
            "display": display(),
            "graphSteps": steps,
            "graphCursor": 4,
            "stepStart": 0,
            "stepTotal": 5,
            "tracePage": empty_page,
            "session": {
                "binding": null,
                "entryPage": empty_page,
                "eventPage": empty_page,
                "capture": null,
                "integrity": null
            },
            "settingsScopes": [],
            "settingsStart": 0,
            "settingsTotal": 0,
            "followUpQueue": null,
            "followUpStart": 0,
            "followUpTotal": 0,
            "updateStart": 0,
            "updateTotal": 0,
            "live": false,
            "possiblyInterrupted": false
        })
    }

    const RUNS: [(&str, &str); 3] = [
        ("run-a", "alpha-flow"),
        ("run-b", "beta-flow"),
        ("run-c", "gamma-flow"),
    ];

    /// `piw` with three finished runs, on the run list screen.
    fn app_on_run_list() -> (App, Vec<RunSummary>) {
        let remote = RemoteRuns::with_data(
            RUNS.iter().map(|(id, name)| summary(id, name)).collect(),
            RUNS.iter()
                .map(|(id, name)| (id.to_string(), run_view(id, name)))
                .collect(),
        );
        let resolved = theme::ResolvedTheme {
            palette: theme::palette_with_config("catppuccin", &ThemeConfig::default()).0,
            config: ThemeConfig::default(),
            diagnostics: Vec::new(),
            config_path: std::env::temp_dir().join("piw-screen-tests-unused.toml"),
        };
        let app = create_app(Provider::Remote(remote), Screen::Runs, None, resolved);
        let summaries = app.provider.summaries();
        assert_eq!(summaries.len(), RUNS.len());
        (app, summaries)
    }

    /// One event loop pass without the server: keep the selection valid,
    /// then draw. Returns the screen text.
    fn frame(app: &mut App, summaries: &[RunSummary]) -> String {
        let visible = run_filter::visible(summaries, &app.run_filter);
        let available = visible
            .iter()
            .any(|summary| Some(&summary.run_id) == app.selected_run.as_ref());
        app.selected_run = reconcile_selected_run(
            app.selected_run.take(),
            visible.first().map(|summary| summary.run_id.as_str()),
            available,
            app.screen == Screen::Runs,
        );
        let mut terminal = Terminal::new(TestBackend::new(WIDTH, HEIGHT)).unwrap();
        terminal.draw(|frame| draw(frame, app, summaries)).unwrap();
        terminal
            .backend()
            .buffer()
            .content
            .chunks(WIDTH as usize)
            .map(|row| row.iter().map(|cell| cell.symbol()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn press(app: &mut App, summaries: &[RunSummary], code: KeyCode) {
        handle_key(app, summaries, KeyEvent::new(code, KeyModifiers::NONE));
    }

    /// From the run list: select the second run and open it.
    fn open_second_run(app: &mut App, summaries: &[RunSummary]) -> String {
        frame(app, summaries);
        press(app, summaries, KeyCode::Char('j'));
        press(app, summaries, KeyCode::Enter);
        frame(app, summaries)
    }

    #[test]
    fn opening_a_run_from_the_run_list_draws_only_that_run() {
        let (mut app, summaries) = app_on_run_list();
        let list = frame(&mut app, &summaries);
        for (_, name) in RUNS {
            assert!(list.contains(name), "run list misses {name}:\n{list}");
        }

        let run = open_second_run(&mut app, &summaries);
        assert_eq!(app.screen, Screen::Run);
        assert_eq!(app.selected_run.as_deref(), Some("run-b"));
        assert!(
            run.contains("beta-flow"),
            "run screen misses its run:\n{run}"
        );
        for name in ["alpha-flow", "gamma-flow", "run-a", "run-c"] {
            assert!(!run.contains(name), "run screen draws {name}:\n{run}");
        }
    }

    /// The stage names in the stage list, top to bottom, and the selected one.
    fn stage_list(app: &App) -> (Vec<String>, Option<String>) {
        (
            app.stage_bounds
                .iter()
                .map(|node| node.node_id.clone())
                .collect(),
            app.focused_node.clone(),
        )
    }

    #[test]
    fn a_run_opens_on_the_stages_and_the_whole_graph_in_boxes() {
        let (mut app, summaries) = app_on_run_list();
        let run = open_second_run(&mut app, &summaries);
        assert!(run.contains("┌ Stages"), "{run}");
        assert!(run.contains("Graph (latest)"), "{run}");
        assert!(!run.contains("Details ·"), "{run}");
        let (stages, selected) = stage_list(&app);
        assert_eq!(stages, ["plan", "build", "check", "skipped"]);
        assert_eq!(selected.as_deref(), Some("plan"));
        // Every stage has a box, fully inside the panel.
        let (width, height) = app.graph_viewport();
        assert_eq!(app.graph_nodes.len(), 4);
        for node in &app.graph_nodes {
            let (x, y) = (node.x - app.graph_offset.0, node.y - app.graph_offset.1);
            assert!(x >= 0 && x + node.width <= width as i64, "{node:?}");
            assert!(y >= 0 && y + node.height <= height as i64, "{node:?}");
            assert!(node.height >= 3, "{node:?}");
        }
    }

    #[test]
    fn enter_opens_the_details_under_the_stages_and_leaves_the_graph_alone() {
        let (mut app, summaries) = app_on_run_list();
        open_second_run(&mut app, &summaries);
        let (graph, offset) = (app.graph_rect, app.graph_offset);
        for focus in [Panel::Stages, Panel::Graph] {
            app.focus = focus;
            press(&mut app, &summaries, KeyCode::Enter);
            let run = frame(&mut app, &summaries);
            assert!(run.contains("Details · step 1 of 5"), "{run}");
            assert_eq!((app.graph_rect, app.graph_offset), (graph, offset));
            assert_eq!(app.inspector_rect.x, app.stages_rect.x);
            assert_eq!(app.inspector_rect.y, app.stages_rect.bottom());
            assert_eq!(stage_list(&app).0.len(), 4);

            press(&mut app, &summaries, KeyCode::Esc);
            let run = frame(&mut app, &summaries);
            assert!(!run.contains("Details ·"), "{run}");
            assert_eq!(app.focus, focus);
            assert_eq!(app.screen, Screen::Run);
        }
    }

    #[test]
    fn arrows_in_the_details_and_n_follow_the_order_the_run_took() {
        for (focus, key) in [
            (Panel::Details, KeyCode::Right),
            (Panel::Stages, KeyCode::Right),
            (Panel::Stages, KeyCode::Char('n')),
            (Panel::Graph, KeyCode::Char('n')),
        ] {
            let (mut app, summaries) = app_on_run_list();
            open_second_run(&mut app, &summaries);
            press(&mut app, &summaries, KeyCode::Enter);
            app.focus = focus;
            let mut walked = vec![app.focused_node.clone().unwrap()];
            for step in 2..=5 {
                press(&mut app, &summaries, key);
                let run = frame(&mut app, &summaries);
                assert!(run.contains(&format!("step {step} of 5")), "{run}");
                walked.push(app.focused_node.clone().unwrap());
            }
            assert_eq!(walked, ["plan", "build", "check", "build", "check"]);
            // The end of the run: stay there and say so.
            press(&mut app, &summaries, key);
            assert_eq!(app.focused_node.as_deref(), Some("check"));
            assert!(app.notice.is_some());
            assert_eq!(app.replay, None);
        }
    }

    #[test]
    fn the_stage_list_keeps_every_stage_while_selecting_and_replaying() {
        let (mut app, summaries) = app_on_run_list();
        open_second_run(&mut app, &summaries);
        press(&mut app, &summaries, KeyCode::Enter);
        frame(&mut app, &summaries);
        let (all, _) = stage_list(&app);
        let (stages, graph) = (app.stages_rect, app.graph_rect);
        app.focus = Panel::Stages;
        for (key, selected) in [
            ('j', "build"),
            ('j', "check"),
            ('j', "skipped"),
            ('j', "skipped"),
            ('k', "check"),
        ] {
            press(&mut app, &summaries, KeyCode::Char(key));
            let run = frame(&mut app, &summaries);
            assert_eq!(stage_list(&app), (all.clone(), Some(selected.to_string())));
            assert_eq!(app.replay, None);
            if selected == "skipped" {
                assert!(run.contains("never ran"), "{run}");
            }
        }
        // Rewind: the list and the panels stay, the selection goes along.
        for step in [3, 2, 1, 0] {
            press(&mut app, &summaries, KeyCode::Char('['));
            frame(&mut app, &summaries);
            assert_eq!(app.replay, Some(step));
            assert_eq!(stage_list(&app).0, all);
            assert_eq!((app.stages_rect, app.graph_rect), (stages, graph));
        }
        assert_eq!(app.focused_node.as_deref(), Some("plan"));
    }

    #[test]
    fn m_and_ctrl_numbers_maximize_a_panel_and_esc_goes_back_one_level() {
        let (mut app, summaries) = app_on_run_list();
        open_second_run(&mut app, &summaries);
        let ctrl = |app: &mut App, number: char| {
            let key = KeyEvent::new(KeyCode::Char(number), KeyModifiers::CONTROL);
            handle_key(app, &summaries, key);
        };
        let rects = |app: &App| {
            [app.stages_rect, app.graph_rect, app.inspector_rect].map(|rect| rect.width)
        };
        press(&mut app, &summaries, KeyCode::Char('M'));
        frame(&mut app, &summaries);
        assert_eq!(rects(&app), [WIDTH, 0, 0]);
        press(&mut app, &summaries, KeyCode::Tab);
        frame(&mut app, &summaries);
        assert_eq!(rects(&app), [0, WIDTH, 0]);
        press(&mut app, &summaries, KeyCode::Char('M'));
        frame(&mut app, &summaries);
        assert_eq!(rects(&app), [56, WIDTH - 56, 0]);

        ctrl(&mut app, '3');
        let run = frame(&mut app, &summaries);
        assert_eq!(rects(&app), [0, 0, WIDTH]);
        assert!(run.contains("Details · step 1 of 5 · maximized"), "{run}");
        ctrl(&mut app, '1');
        frame(&mut app, &summaries);
        assert_eq!(rects(&app), [WIDTH, 0, 0]);
        ctrl(&mut app, '2');
        frame(&mut app, &summaries);
        assert_eq!(rects(&app), [0, WIDTH, 0]);
        ctrl(&mut app, '2');
        frame(&mut app, &summaries);
        assert_eq!(rects(&app), [56, WIDTH - 56, 56]);

        // Maximized, then the details, then the run.
        ctrl(&mut app, '3');
        press(&mut app, &summaries, KeyCode::Esc);
        assert!(!app.maximized && app.details_open);
        press(&mut app, &summaries, KeyCode::Esc);
        assert!(!app.details_open && app.screen == Screen::Run);
        press(&mut app, &summaries, KeyCode::Esc);
        assert_eq!(app.screen, Screen::Runs);
        let list = frame(&mut app, &summaries);
        assert_eq!(app.selected_run.as_deref(), Some("run-b"));
        assert!(list.contains("beta-flow"), "{list}");
    }

    #[test]
    fn enter_on_a_maximized_graph_keeps_the_graph_on_screen() {
        let (mut app, summaries) = app_on_run_list();
        open_second_run(&mut app, &summaries);
        press(&mut app, &summaries, KeyCode::Char('z'));
        frame(&mut app, &summaries);
        assert_eq!(app.graph_rect.width, WIDTH);
        press(&mut app, &summaries, KeyCode::Enter);
        let run = frame(&mut app, &summaries);
        assert!(run.contains("Details · step 1 of 5"), "{run}");
        assert_eq!(app.graph_rect.width, WIDTH - 56);
        assert_eq!(app.graph_nodes.len(), 4);
    }

    #[test]
    fn plus_and_minus_change_the_box_size_and_zero_fits_it_again() {
        let (mut app, summaries) = app_on_run_list();
        open_second_run(&mut app, &summaries);
        let fitted = app.graph_nodes.clone();
        press(&mut app, &summaries, KeyCode::Char('-'));
        press(&mut app, &summaries, KeyCode::Char('-'));
        frame(&mut app, &summaries);
        assert!(app.graph_nodes.iter().all(|node| node.height == 1));
        press(&mut app, &summaries, KeyCode::Char('+'));
        frame(&mut app, &summaries);
        assert!(app.graph_nodes.iter().all(|node| node.height == 3));
        press(&mut app, &summaries, KeyCode::Char('0'));
        frame(&mut app, &summaries);
        assert_eq!(app.graph_nodes, fitted);
    }
}
