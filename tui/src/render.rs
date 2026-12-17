//! Port of `src/render/graph-render.ts`: renders the workflow DAG onto a
//! `CharCanvas`. Statuses derive from the steps visible up to the selected
//! step, taken transitions highlight, switch branches carry case labels, and
//! loop edges route through a right-hand gutter. Output is pinned to the
//! TypeScript renderer through the golden fixtures.

use crate::canvas::{CanvasStyle, CharCanvas};
use crate::format::{format_duration, parse_timestamp_ms, sanitize_text};
use crate::layout::{layout_graph, GraphCell, GraphEdge, GraphLayout, GraphSegment};
use crate::state::types::{
    DefinitionSnapshot, EdgeDef, NodeOutcome, RunState, StepRecord, WorkflowDisplay,
};
use serde_json::Value;
use std::collections::HashSet;
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

/// Everything the graph needs from a loaded run.
pub struct GraphView<'a> {
    pub state: &'a RunState,
    pub display: &'a WorkflowDisplay,
    pub snapshot: Option<&'a DefinitionSnapshot>,
    pub graph_steps: Option<&'a [StepRecord]>,
    pub taken_transitions: Option<&'a [String]>,
    /// Attempts per node counted from every loaded step up to the cursor.
    /// Server graph history keeps one record per node, so it undercounts
    /// loops and retries; the larger count wins.
    pub attempt_counts: Option<&'a std::collections::HashMap<String, usize>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NodeStatus {
    Completed,
    Failed,
    TimedOut,
    Active,
    ReplayFocus,
    Waiting,
    Queued,
    Cancelled,
}

impl NodeStatus {
    pub fn glyph(self) -> char {
        match self {
            NodeStatus::Completed => '✓',
            NodeStatus::Failed => '✗',
            NodeStatus::TimedOut => '×',
            NodeStatus::Active => '◐',
            NodeStatus::ReplayFocus => '◆',
            NodeStatus::Waiting => '○',
            NodeStatus::Cancelled => '~',
            NodeStatus::Queued => '·',
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            NodeStatus::Completed => "completed",
            NodeStatus::Failed => "failed",
            NodeStatus::TimedOut => "timed out",
            NodeStatus::Active => "running",
            NodeStatus::ReplayFocus => "replay focus",
            NodeStatus::Waiting => "waiting",
            NodeStatus::Cancelled => "cancelled",
            NodeStatus::Queued => "queued",
        }
    }

    pub fn style(self) -> CanvasStyle {
        match self {
            NodeStatus::Completed => CanvasStyle::Ok,
            NodeStatus::Failed => CanvasStyle::Fail,
            NodeStatus::TimedOut => CanvasStyle::TimedOut,
            NodeStatus::Active => CanvasStyle::Active,
            NodeStatus::ReplayFocus => CanvasStyle::Replay,
            NodeStatus::Waiting => CanvasStyle::Warn,
            NodeStatus::Cancelled => CanvasStyle::Cancelled,
            NodeStatus::Queued => CanvasStyle::NodeDim,
        }
    }

    fn border_style(self) -> CanvasStyle {
        match self {
            NodeStatus::Completed => CanvasStyle::NodeBorderOk,
            NodeStatus::Failed => CanvasStyle::NodeBorderFail,
            NodeStatus::TimedOut => CanvasStyle::NodeBorderTimedOut,
            NodeStatus::Active => CanvasStyle::NodeBorderActive,
            NodeStatus::ReplayFocus => CanvasStyle::NodeBorderReplay,
            NodeStatus::Waiting => CanvasStyle::NodeBorderWarn,
            NodeStatus::Cancelled => CanvasStyle::NodeBorderCancelled,
            NodeStatus::Queued => CanvasStyle::NodeBorderDim,
        }
    }

    fn is_focused(self) -> bool {
        matches!(self, NodeStatus::Active | NodeStatus::ReplayFocus)
    }
}

const CELL_GAP: i64 = 6;
const GUTTER_GAP: i64 = 2;
const GRAPH_SIDE_MARGIN: i64 = 2;

fn node_type_glyph(node_type: &str, action_execution: Option<&str>) -> char {
    match (node_type, action_execution) {
        ("agent", _) => '●',
        ("compute", _) => 'ƒ',
        ("notify", _) => '!',
        ("action", Some("shell")) => '$',
        ("action", _) => '*',
        ("checkpoint", _) => '◆',
        _ => '?',
    }
}

fn node_type_style(node_type: &str, focused: bool) -> CanvasStyle {
    match (node_type, focused) {
        ("agent", false) => CanvasStyle::Agent,
        ("agent", true) => CanvasStyle::AgentFocus,
        ("compute", false) => CanvasStyle::Compute,
        ("compute", true) => CanvasStyle::ComputeFocus,
        ("notify", false) => CanvasStyle::Action,
        ("notify", true) => CanvasStyle::ActionFocus,
        ("action", false) => CanvasStyle::Action,
        ("action", true) => CanvasStyle::ActionFocus,
        ("checkpoint", false) => CanvasStyle::Checkpoint,
        ("checkpoint", true) => CanvasStyle::CheckpointFocus,
        (_, false) => CanvasStyle::NodeDim,
        (_, true) => CanvasStyle::NodeFocusText,
    }
}

fn node_type_badge(node_type: &str, action_execution: Option<&str>) -> String {
    format!(
        "{} {node_type}",
        node_type_glyph(node_type, action_execution)
    )
}

fn fit_text(text: &str, width: usize) -> String {
    if UnicodeWidthStr::width(text) <= width {
        return text.to_string();
    }
    if width == 0 {
        return String::new();
    }
    let available = width.saturating_sub(UnicodeWidthChar::width('…').unwrap_or(1));
    let mut fitted = String::new();
    let mut used = 0;
    for char in text.chars() {
        let char_width = UnicodeWidthChar::width(char).unwrap_or(0);
        if used + char_width > available {
            break;
        }
        fitted.push(char);
        used += char_width;
    }
    fitted.push('…');
    fitted
}

fn centered_text(text: &str, width: usize) -> String {
    let fitted = fit_text(text, width);
    let left = width.saturating_sub(UnicodeWidthStr::width(fitted.as_str())) / 2;
    format!("{}{fitted}", " ".repeat(left))
}

fn paired_text(left: &str, right: &str, width: usize) -> (String, String, i64) {
    let right_text = fit_text(right, width);
    let right_width = UnicodeWidthStr::width(right_text.as_str());
    let gap = if left.is_empty() || right_text.is_empty() {
        0
    } else {
        CARD_PAIRED_ROW_GAP
    };
    let left_text = fit_text(left, width.saturating_sub(right_width + gap));
    let right_offset = width.saturating_sub(right_width) as i64;
    (left_text, right_text, right_offset)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GraphNodeStyle {
    /// One text row per node.
    Line,
    /// A three-row bordered box: status, name, and repeats. Small enough for
    /// a whole workflow to share the screen with its steps.
    Small,
    /// The full card: type, status, attempts, timing, and branches.
    Box,
}

const CARD_MIN_CONTENT_WIDTH: i64 = 20;
const CARD_MAX_CONTENT_WIDTH: i64 = 28;
const CARD_CORE_HEIGHT: i64 = 7;
const CARD_MAX_BRANCH_ROWS: usize = 3;
const CARD_WIDEST_STATUS_BADGE: &str = "◆ replay focus";
const CARD_PAIRED_ROW_GAP: usize = 1;
/// Marks a stage that a finished run never reached.
pub const NEVER_RAN_GLYPH: char = '⊘';
const SMALL_BOX_HEIGHT: i64 = 3;
/// Borders, the status glyph, and a repeat count such as `12×`. Always
/// reserved, so a box keeps its size while the run or the replay moves.
const SMALL_BOX_EXTRA_WIDTH: i64 = 10;
const SMALL_BOX_MAX_LABEL: i64 = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CardShape {
    width: i64,
    height: i64,
}

fn cell_height(node_style: GraphNodeStyle, cell: &RenderedCell) -> i64 {
    match node_style {
        GraphNodeStyle::Box | GraphNodeStyle::Small => cell.height,
        GraphNodeStyle::Line => 1,
    }
}

/// Rows between the last line row and the target's top row. The arrowhead of
/// a small box sits on its top border, so it needs no row of its own.
fn arrow_rows(node_style: GraphNodeStyle) -> i64 {
    match node_style {
        GraphNodeStyle::Box | GraphNodeStyle::Line => 1,
        GraphNodeStyle::Small => 0,
    }
}

fn display_width(text: &str) -> i64 {
    UnicodeWidthStr::width(text) as i64
}

fn latest_visible_attempt<'a>(steps: &'a [StepRecord], node_id: &str) -> Option<&'a StepRecord> {
    steps.iter().rev().find(|step| step.node_id == node_id)
}

fn derive_node_status(
    view: &GraphView,
    node_id: &str,
    visible_steps: &[StepRecord],
    at_latest_step: bool,
) -> NodeStatus {
    let state = view.state;
    if at_latest_step && view.display.active_node(state) == Some(node_id) {
        return NodeStatus::Active;
    }
    if at_latest_step && state.waiting_on.as_deref() == Some(node_id) {
        return NodeStatus::Waiting;
    }
    let Some(attempt) = latest_visible_attempt(visible_steps, node_id) else {
        return NodeStatus::Queued;
    };
    // While scrubbing, the selected step is a replay cursor, not a live node.
    if !at_latest_step && visible_steps.last().map(|step| step.node_id.as_str()) == Some(node_id) {
        return NodeStatus::ReplayFocus;
    }
    match attempt.outcome {
        NodeOutcome::Ok => NodeStatus::Completed,
        NodeOutcome::TimedOut => NodeStatus::TimedOut,
        NodeOutcome::Cancelled => NodeStatus::Cancelled,
        NodeOutcome::Failed => NodeStatus::Failed,
    }
}

fn node_branch_labels(view: &GraphView, node_id: &str) -> Vec<String> {
    view.snapshot
        .map(|snapshot| {
            snapshot
                .edges
                .iter()
                .flat_map(|edge| match edge {
                    EdgeDef::Switch { from, switch } if from == node_id => switch
                        .cases
                        .keys()
                        .map(|label| sanitize_text(label))
                        .collect::<Vec<_>>(),
                    _ => Vec::new(),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn hierarchical_node_label(node_id: &str, node: Option<&Value>) -> String {
    let Some(node) = node else {
        return sanitize_text(node_id);
    };
    let Some(mount_path) = node.get("mountPath").and_then(Value::as_array) else {
        return sanitize_text(node_id);
    };
    let path = mount_path
        .iter()
        .filter_map(Value::as_str)
        .map(sanitize_text)
        .collect::<Vec<_>>()
        .join(" › ");
    let Some(local_node_id) = node.get("localNodeId").and_then(Value::as_str) else {
        return sanitize_text(node_id);
    };
    match node.get("includeTransition").and_then(Value::as_str) {
        Some("entry") => format!("{path} · enter"),
        Some("exit") => format!("{path} · {} exit", sanitize_text(local_node_id)),
        _ => format!("{path} › {}", sanitize_text(local_node_id)),
    }
}

fn card_shape(view: &GraphView, node_id: &str) -> CardShape {
    let node = view
        .snapshot
        .and_then(|snapshot| snapshot.nodes.get(node_id));
    let labels = node_branch_labels(view, node_id);
    let branch_rows = labels.len().min(CARD_MAX_BRANCH_ROWS);
    let node_type = node
        .and_then(|value| value.get("nodeType"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let action_execution = node
        .and_then(|value| value.get("actionExecution"))
        .and_then(Value::as_str);
    let type_badge = node_type_badge(node_type, action_execution);
    let mut candidates = vec![
        hierarchical_node_label(node_id, node),
        type_badge.clone(),
        format!("{type_badge} {CARD_WIDEST_STATUS_BADGE}"),
    ];
    if let Some(audience) = node
        .and_then(|value| value.pointer("/humanDecision/audience"))
        .and_then(Value::as_str)
    {
        candidates.push(format!("… human decision · {audience}"));
    }
    let configured_detail = node
        .and_then(|value| value.get("statusDetail").or_else(|| value.get("summary")))
        .and_then(Value::as_str);
    let assistant_detail = (node
        .filter(|value| value.get("nodeType").and_then(Value::as_str) == Some("agent"))
        .and_then(|value| value.pointer("/expectedOutput/kind"))
        .and_then(Value::as_str)
        == Some("assistant-message"))
    .then_some("assistant response");
    let detail = [assistant_detail, configured_detail]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" · ");
    if !detail.is_empty() {
        candidates.push(format!("… {detail}"));
    }
    candidates.extend(bounded_branch_lines(&labels));
    let content_width = candidates
        .iter()
        .map(|value| display_width(value))
        .max()
        .unwrap_or(CARD_MIN_CONTENT_WIDTH)
        .clamp(CARD_MIN_CONTENT_WIDTH, CARD_MAX_CONTENT_WIDTH);
    CardShape {
        width: content_width + 4,
        height: CARD_CORE_HEIGHT + branch_rows as i64,
    }
}

fn bounded_node_label(node_id: &str, node: Option<&Value>, content_width: i64) -> String {
    let full = hierarchical_node_label(node_id, node);
    if display_width(&full) <= content_width {
        return full;
    }
    let local = node
        .and_then(|value| value.get("localNodeId"))
        .and_then(Value::as_str)
        .map(sanitize_text)
        .unwrap_or_else(|| sanitize_text(node_id));
    let suffix = match node
        .and_then(|value| value.get("includeTransition"))
        .and_then(Value::as_str)
    {
        Some("entry") => "enter".to_string(),
        Some("exit") => format!("{local} exit"),
        _ => local,
    };
    let candidate = format!("… › {suffix}");
    if display_width(&candidate) <= content_width {
        candidate
    } else {
        fit_text(&suffix, content_width as usize)
    }
}

fn bounded_branch_lines(labels: &[String]) -> Vec<String> {
    match labels.len() {
        0..=CARD_MAX_BRANCH_ROWS => labels.iter().map(|label| format!("◇ {label}")).collect(),
        count => vec![
            format!("◇ {}", labels[0]),
            format!("◇ {}", labels[1]),
            format!("+{} branches", count - 2),
        ],
    }
}

fn human_decision_detail(state: &RunState, node_id: &str, node: Option<&Value>) -> Option<String> {
    let human = node?.get("humanDecision")?;
    let choices = human.get("choices")?.as_object()?;
    if state.waiting_on.as_deref() == Some(node_id) {
        let audience = state
            .final_output
            .as_ref()
            .and_then(|request| request.get("audience"))
            .and_then(Value::as_str)
            .or_else(|| human.get("audience").and_then(Value::as_str))
            .unwrap_or("operator");
        return Some(format!("human decision · {}", sanitize_text(audience)));
    }
    state
        .human_decision
        .as_ref()
        .filter(|decision| decision.get("nodeId").and_then(Value::as_str) == Some(node_id))
        .and_then(|decision| decision.pointer("/response/choice"))
        .and_then(Value::as_str)
        .and_then(|choice| choices.get(choice))
        .and_then(|choice| choice.get("label"))
        .and_then(Value::as_str)
        .map(|label| format!("human: {}", sanitize_text(label)))
}

struct RenderedCell {
    cell: GraphCell,
    text: String,
    node_id: String,
    node_type: String,
    type_badge: String,
    status: Option<NodeStatus>,
    attempts: usize,
    elapsed: String,
    detail: String,
    branch_lines: Vec<String>,
    is_start: bool,
    is_end: bool,
    /// The run finished without this node.
    never_ran: bool,
    width: i64,
    height: i64,
}

fn render_cell_text(
    view: &GraphView,
    cell: &GraphCell,
    visible_steps: &[StepRecord],
    at_latest_step: bool,
    now_ms: i64,
    node_style: GraphNodeStyle,
    shape: CardShape,
) -> RenderedCell {
    let GraphCell::Node { node_id } = cell else {
        return RenderedCell {
            cell: cell.clone(),
            text: String::new(),
            node_id: String::new(),
            node_type: String::new(),
            type_badge: String::new(),
            status: None,
            attempts: 0,
            elapsed: String::new(),
            detail: String::new(),
            branch_lines: Vec::new(),
            is_start: false,
            is_end: false,
            never_ran: false,
            width: 1,
            height: 1,
        };
    };
    let state = view.state;
    let status = derive_node_status(view, node_id, visible_steps, at_latest_step);
    let node = view
        .snapshot
        .and_then(|snapshot| snapshot.nodes.get(node_id));
    let node_type = view
        .snapshot
        .and_then(|snapshot| snapshot.node_type(node_id))
        .unwrap_or("?");
    let action_execution = view
        .snapshot
        .and_then(|snapshot| snapshot.node_action_execution(node_id));
    let attempt = latest_visible_attempt(visible_steps, node_id);
    let attempts = visible_steps
        .iter()
        .filter(|step| step.node_id == *node_id)
        .count()
        .max(
            view.attempt_counts
                .and_then(|counts| counts.get(node_id.as_str()).copied())
                .unwrap_or(0),
        );
    let labels = node_branch_labels(view, node_id);
    let outgoing = view.snapshot.map_or(0, |snapshot| {
        snapshot
            .edges
            .iter()
            .filter_map(|edge| match edge {
                EdgeDef::Simple { from, .. } if from == node_id => Some(1),
                EdgeDef::Switch { from, switch } if from == node_id => Some(switch.cases.len()),
                _ => None,
            })
            .sum::<usize>()
    });
    let is_start = view
        .snapshot
        .is_some_and(|snapshot| snapshot.start_at == *node_id);
    let is_end = outgoing == 0;
    let is_active = at_latest_step && view.display.active_node(state) == Some(node_id.as_str());
    let elapsed = if is_active {
        let started_at = state
            .current_node_started_at
            .as_deref()
            .and_then(parse_timestamp_ms)
            .unwrap_or(now_ms);
        format_duration(now_ms - started_at)
    } else if let Some(attempt) = attempt {
        let duration_ms = parse_timestamp_ms(&attempt.finished_at).unwrap_or(0)
            - parse_timestamp_ms(&attempt.started_at).unwrap_or(0);
        format_duration(duration_ms)
    } else {
        "—".to_string()
    };
    let detail = human_decision_detail(state, node_id, node).unwrap_or_else(|| {
        let configured =
            if at_latest_step && state.current_node.as_deref() == Some(node_id.as_str()) {
                state
                    .status_detail
                    .as_deref()
                    .map(sanitize_text)
                    .unwrap_or_default()
            } else {
                node.and_then(|node| {
                    node.get("statusDetail")
                        .or_else(|| node.get("summary"))
                        .and_then(Value::as_str)
                })
                .map(sanitize_text)
                .unwrap_or_default()
            };
        let assistant = node
            .filter(|node| node.get("nodeType").and_then(Value::as_str) == Some("agent"))
            .and_then(|node| node.pointer("/expectedOutput/kind"))
            .and_then(Value::as_str)
            .filter(|kind| *kind == "assistant-message")
            .map(|_| "assistant response")
            .unwrap_or_default();
        [assistant, configured.as_str()]
            .into_iter()
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>()
            .join(" · ")
    });
    let branch_lines = bounded_branch_lines(&labels);
    let count = if is_active { attempts.max(1) } else { attempts };
    let timing = if attempt.is_some() || count > 0 {
        format!(
            "{count} attempt{} · {elapsed}",
            if count == 1 { "" } else { "s" }
        )
    } else {
        "not visited".to_string()
    };
    let display_node_id = bounded_node_label(node_id, node, shape.width - 4);
    let text = format!("{display_node_id} [{node_type}] {timing}");
    let small_label = bounded_node_label(node_id, node, SMALL_BOX_MAX_LABEL);
    let small_width = display_width(&small_label) + SMALL_BOX_EXTRA_WIDTH;
    RenderedCell {
        cell: cell.clone(),
        text: text.clone(),
        node_id: if node_style == GraphNodeStyle::Small {
            small_label
        } else {
            display_node_id
        },
        node_type: node_type.to_string(),
        type_badge: if node.is_some() {
            node_type_badge(node_type, action_execution)
        } else {
            "? unknown".to_string()
        },
        status: Some(status),
        attempts: count,
        elapsed,
        detail,
        branch_lines,
        is_start,
        is_end,
        never_ran: at_latest_step
            && status == NodeStatus::Queued
            && view.display.status.is_terminal(),
        width: match node_style {
            GraphNodeStyle::Box => shape.width,
            GraphNodeStyle::Small => small_width,
            GraphNodeStyle::Line => display_width(&text) + 2,
        },
        height: match node_style {
            GraphNodeStyle::Box => shape.height,
            GraphNodeStyle::Small => SMALL_BOX_HEIGHT,
            GraphNodeStyle::Line => 1,
        },
    }
}

struct RankGeometry {
    cells: Vec<RenderedCell>,
    centers: Vec<i64>,
}

struct PlacedRank {
    cells: Vec<RenderedCell>,
    centers: Vec<i64>,
    y: i64,
    height: i64,
}

/// A strip segment with final pixel geometry and its assigned track row.
struct GeomSegment {
    edge_id: String,
    label: Option<String>,
    from_cell: usize,
    from_x: i64,
    to_x: i64,
    track: i64,
    target_is_node: bool,
    /// Column of the label on the track row, when it fits beside the line.
    label_x: Option<i64>,
}

struct StripGeometry {
    segments: Vec<GeomSegment>,
    track_count: i64,
    has_labels: bool,
    /// True when every segment is an unlabeled vertical line.
    straight: bool,
}

/// Transitions actually taken between the visible steps, as "from->to".
fn taken_transitions(visible_steps: &[StepRecord]) -> HashSet<String> {
    visible_steps
        .windows(2)
        .map(|pair| format!("{}->{}", pair[0].node_id, pair[1].node_id))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeBounds {
    pub node_id: String,
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
}

#[derive(Clone)]
pub struct RenderedGraph {
    pub canvas: CharCanvas,
    pub node_bounds: Vec<NodeBounds>,
}

/// Render the graph pane and retain node bounds for camera targeting and hit
/// testing. `selected_step_index` scrubs the replay position;
/// `at_latest_step` says whether the caller is showing the live view.
pub fn render_graph(
    view: &GraphView,
    selected_step_index: i64,
    at_latest_step: bool,
    now_ms: i64,
    node_style: GraphNodeStyle,
) -> Option<RenderedGraph> {
    let layout = layout_graph(view.snapshot?);
    render_graph_with_layout(
        view,
        &layout,
        selected_step_index,
        at_latest_step,
        now_ms,
        node_style,
    )
}

/// Render against a retained language-neutral scene. Workflow definitions are
/// immutable, so ranks and routes can be shared by local and remote clients
/// and reused across status-only revisions.
pub fn render_graph_with_layout(
    view: &GraphView,
    layout: &GraphLayout,
    selected_step_index: i64,
    at_latest_step: bool,
    now_ms: i64,
    node_style: GraphNodeStyle,
) -> Option<RenderedGraph> {
    view.snapshot?;
    let state_steps = &view.state.steps;
    let bounded_index = selected_step_index
        .max(-1)
        .min(state_steps.len() as i64 - 1);
    let visible_steps = view
        .graph_steps
        .unwrap_or(&state_steps[0..(bounded_index + 1) as usize]);
    let transitions = view.taken_transitions.map_or_else(
        || taken_transitions(visible_steps),
        |transitions| transitions.iter().cloned().collect(),
    );
    let active_pair = derive_pair_in_flight(view, visible_steps, at_latest_step);

    let rendered: Vec<Vec<RenderedCell>> = layout
        .ranks
        .iter()
        .map(|rank| {
            rank.iter()
                .map(|cell| {
                    render_cell_text(
                        view,
                        cell,
                        visible_steps,
                        at_latest_step,
                        now_ms,
                        node_style,
                        match cell {
                            GraphCell::Node { node_id } => card_shape(view, node_id),
                            GraphCell::Virtual { .. } => CardShape {
                                width: 1,
                                height: 1,
                            },
                        },
                    )
                })
                .collect()
        })
        .collect();

    // Column positions: pack cells left to right per rank, then center every
    // rank against the widest one so vertical edges stay near-vertical.
    let rank_widths: Vec<i64> = rendered
        .iter()
        .map(|cells| {
            cells.iter().map(|cell| cell.width).sum::<i64>()
                + 0.max(cells.len() as i64 - 1) * CELL_GAP
        })
        .collect();
    let graph_width = rank_widths.iter().copied().max().unwrap_or(0).max(0) + GRAPH_SIDE_MARGIN * 2;
    let mut geometry: Vec<RankGeometry> = rendered
        .into_iter()
        .enumerate()
        .map(|(rank_index, cells)| {
            let mut centers = Vec::with_capacity(cells.len());
            let mut x = (graph_width - rank_widths[rank_index]) / 2;
            for cell in &cells {
                // Single-cell ranks share the exact graph center so chains
                // render as straight vertical lines instead of elbows.
                centers.push(if cells.len() == 1 {
                    graph_width / 2
                } else {
                    x + cell.width / 2
                });
                x += cell.width + CELL_GAP;
            }
            RankGeometry { cells, centers }
        })
        .collect();

    if node_style == GraphNodeStyle::Small {
        straighten_long_edges(&mut geometry);
    }
    let lanes = BackEdgeLanes::new(layout);
    // Horizontal edge geometry (exit/entry columns, pixel-space track rows)
    // is fully decided before vertical placement, so row budgeting is exact.
    let strips: Vec<StripGeometry> = (0..geometry.len())
        .map(|rank_index| {
            compute_strip_geometry(
                layout,
                rank_index,
                &geometry,
                &lanes,
                graph_width,
                node_style,
            )
        })
        .collect();

    let mut placed: Vec<PlacedRank> = Vec::new();
    // Entry lanes above the first rank need their arrow row too.
    let top_lanes = lanes.above(0).len() as i64;
    let mut y = if top_lanes > 0 {
        top_lanes + arrow_rows(node_style)
    } else {
        0
    };
    let rank_count = geometry.len();
    for (rank_index, rank) in geometry.into_iter().enumerate() {
        let height = rank
            .cells
            .iter()
            .map(|cell| cell_height(node_style, cell))
            .max()
            .unwrap_or(1);
        placed.push(PlacedRank {
            cells: rank.cells,
            centers: rank.centers,
            y,
            height,
        });
        let lane_rows = (lanes.below(rank_index).len() + lanes.above(rank_index + 1).len()) as i64;
        y += height
            + lane_rows
            + gap_rows(
                &strips[rank_index],
                rank_index,
                rank_count,
                lane_rows,
                node_style,
            );
    }

    let node_bounds = placed
        .iter()
        .flat_map(|rank| {
            rank.cells
                .iter()
                .zip(&rank.centers)
                .filter_map(|(cell, center)| match &cell.cell {
                    GraphCell::Node { node_id } => Some(NodeBounds {
                        node_id: node_id.clone(),
                        x: center - cell.width / 2,
                        y: rank.y,
                        width: cell.width,
                        height: cell_height(node_style, cell),
                    }),
                    GraphCell::Virtual { .. } => None,
                })
        })
        .collect();

    let mut canvas = CharCanvas::new();
    draw_nodes(&mut canvas, &placed, layout, &transitions, node_style);
    let labels = draw_segments(
        &mut canvas,
        &placed,
        &strips,
        layout,
        &transitions,
        active_pair.as_deref(),
        graph_width,
        node_style,
        &lanes,
    );
    draw_back_edges(
        &mut canvas,
        &placed,
        layout,
        &transitions,
        graph_width,
        node_style,
        &lanes,
    );
    // Labels go on last, once every line is on the canvas: placement can then
    // guarantee no later stroke crosses through a label.
    for label in labels {
        draw_segment_label(&mut canvas, &label);
    }
    Some(RenderedGraph {
        canvas,
        node_bounds,
    })
}

/// Render only the graph canvas for callers that do not need hit regions.
pub fn render_graph_canvas(
    view: &GraphView,
    selected_step_index: i64,
    at_latest_step: bool,
    now_ms: i64,
    node_style: GraphNodeStyle,
) -> Option<CharCanvas> {
    render_graph(
        view,
        selected_step_index,
        at_latest_step,
        now_ms,
        node_style,
    )
    .map(|rendered| rendered.canvas)
}

/// Render the graph to plain text lines (parity with the TS renderer with
/// colors disabled). The TS reference infers "at latest" from the index, so
/// this entry point does the same.
pub fn render_graph_lines(
    view: &GraphView,
    selected_step_index: i64,
    now_ms: i64,
    node_style: GraphNodeStyle,
) -> Vec<String> {
    let at_latest_step = selected_step_index >= view.state.steps.len() as i64 - 1;
    match render_graph_canvas(
        view,
        selected_step_index,
        at_latest_step,
        now_ms,
        node_style,
    ) {
        Some(canvas) => canvas.render_plain(),
        None => Vec::new(),
    }
}

/// Back edges route through dedicated lane rows: one below their source rank
/// and one above their target rank.
struct BackEdgeLanes {
    edges: Vec<GraphEdge>,
    rank_of_node: std::collections::HashMap<String, usize>,
}

impl BackEdgeLanes {
    fn new(layout: &GraphLayout) -> Self {
        Self {
            edges: layout
                .edges
                .iter()
                .filter(|edge| edge.is_back_edge)
                .cloned()
                .collect(),
            rank_of_node: layout.rank_of_node.clone(),
        }
    }

    fn below(&self, rank: usize) -> Vec<&GraphEdge> {
        self.edges
            .iter()
            .filter(|edge| self.rank_of_node.get(&edge.from) == Some(&rank))
            .collect()
    }

    fn above(&self, rank: usize) -> Vec<&GraphEdge> {
        self.edges
            .iter()
            .filter(|edge| self.rank_of_node.get(&edge.to) == Some(&rank))
            .collect()
    }
}

/// The transition currently in flight, drawn in the active style.
/// One edge as seen from a list row: the node at the other end, its switch
/// case label, whether it closes a loop, and whether the run took it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GraphRowEdge {
    pub node_id: String,
    pub label: Option<String>,
    pub is_back_edge: bool,
    pub taken: bool,
}

/// One workflow node as a row of the topological list view. Rows come in
/// layout order (rank, then the barycenter order inside the rank), which
/// depends only on the immutable definition, so status changes and replay
/// never reorder them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GraphRow {
    pub node_id: String,
    pub label: String,
    pub rank: usize,
    /// Position among the real nodes of the same rank, and their count.
    pub rank_position: usize,
    pub rank_size: usize,
    pub type_badge: String,
    pub type_style: CanvasStyle,
    pub status: NodeStatus,
    pub attempts: usize,
    /// Elapsed or final duration; `—` when the node has not run.
    pub elapsed: String,
    pub detail: String,
    /// For a switch node, the value it branches on (`$.pass`).
    pub switch_on: Option<String>,
    /// Top-level boolean fields of the shown attempt's output, such as
    /// `accepted: false`: a step can finish fine and still say no.
    pub verdicts: Vec<(String, bool)>,
    pub is_start: bool,
    pub is_end: bool,
    pub outgoing: Vec<GraphRowEdge>,
}

/// Rows for the topological list view, reusing the canvas renderer's status,
/// attempt, and timing derivation so both views always agree.
pub fn graph_rows(
    view: &GraphView,
    layout: &GraphLayout,
    selected_step_index: i64,
    at_latest_step: bool,
    now_ms: i64,
) -> Option<Vec<GraphRow>> {
    view.snapshot?;
    let state_steps = &view.state.steps;
    let bounded_index = selected_step_index
        .max(-1)
        .min(state_steps.len() as i64 - 1);
    let visible_steps = view
        .graph_steps
        .unwrap_or(&state_steps[0..(bounded_index + 1) as usize]);
    let transitions = view.taken_transitions.map_or_else(
        || taken_transitions(visible_steps),
        |transitions| transitions.iter().cloned().collect(),
    );
    let edge_view = |edge: &GraphEdge, other: &str| GraphRowEdge {
        node_id: other.to_string(),
        label: edge.label.clone(),
        is_back_edge: edge.is_back_edge,
        taken: transitions.contains(&format!("{}->{}", edge.from, edge.to)),
    };
    let mut rows = Vec::new();
    for (rank_index, rank) in layout.ranks.iter().enumerate() {
        let nodes: Vec<&String> = rank
            .iter()
            .filter_map(|cell| match cell {
                GraphCell::Node { node_id } => Some(node_id),
                GraphCell::Virtual { .. } => None,
            })
            .collect();
        for (position, node_id) in nodes.iter().enumerate() {
            let cell = GraphCell::Node {
                node_id: (*node_id).clone(),
            };
            let rendered = render_cell_text(
                view,
                &cell,
                visible_steps,
                at_latest_step,
                now_ms,
                GraphNodeStyle::Line,
                CardShape {
                    width: i64::MAX / 4,
                    height: 1,
                },
            );
            let node = view
                .snapshot
                .and_then(|snapshot| snapshot.nodes.get(node_id.as_str()));
            let node_type = node
                .and_then(|value| value.get("nodeType"))
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            rows.push(GraphRow {
                node_id: (*node_id).clone(),
                label: hierarchical_node_label(node_id, node),
                rank: rank_index,
                rank_position: position,
                rank_size: nodes.len(),
                type_badge: rendered.type_badge,
                type_style: node_type_style(node_type, false),
                status: rendered.status.unwrap_or(NodeStatus::Queued),
                attempts: rendered.attempts,
                elapsed: rendered.elapsed,
                detail: rendered.detail,
                switch_on: view.snapshot.and_then(|snapshot| {
                    snapshot.edges.iter().find_map(|edge| match edge {
                        EdgeDef::Switch { from, switch } if from == *node_id => {
                            Some(switch.on.clone())
                        }
                        _ => None,
                    })
                }),
                verdicts: Vec::new(),
                is_start: rendered.is_start,
                is_end: rendered.is_end,
                outgoing: layout
                    .edges
                    .iter()
                    .filter(|edge| &edge.from == *node_id)
                    .map(|edge| edge_view(edge, &edge.to))
                    .collect(),
            });
        }
    }
    Some(rows)
}

fn derive_pair_in_flight(
    view: &GraphView,
    visible_steps: &[StepRecord],
    at_latest_step: bool,
) -> Option<String> {
    if at_latest_step {
        if let (Some(current), Some(last)) = (
            view.display
                .active_node(view.state)
                .filter(|id| !id.is_empty()),
            visible_steps.last(),
        ) {
            return Some(format!("{}->{current}", last.node_id));
        }
        return None;
    }
    if visible_steps.len() >= 2 {
        let previous = &visible_steps[visible_steps.len() - 2];
        let last = &visible_steps[visible_steps.len() - 1];
        return Some(format!("{}->{}", previous.node_id, last.node_id));
    }
    None
}

/// Rows between rank r's cell rows and rank r+1's cell rows.
fn gap_rows(
    strip: &StripGeometry,
    rank: usize,
    rank_count: usize,
    lane_rows: i64,
    node_style: GraphNodeStyle,
) -> i64 {
    if strip.segments.is_empty() {
        return if rank < rank_count - 1 { 1 } else { 0 };
    }
    let label_row = if strip.has_labels { 1 } else { 0 };
    if node_style == GraphNodeStyle::Small {
        // No arrow row, and a lane row already shows a straight line.
        return match strip.straight {
            true if lane_rows > 0 => 0,
            true => 1,
            false => strip.track_count + label_row,
        };
    }
    // Straight unlabeled strips need no track rows: one line row, one arrow row.
    if strip.straight {
        return 2;
    }
    // Labelled strips reserve one extra row below the tracks so labels that
    // do not fit on their horizontal run always have a collision-free home.
    2 + strip.track_count + label_row
}

/// Resolve a strip (all segments between rank r and rank r+1) to final pixel
/// geometry: exit and entry columns, and a horizontal track row per segment.
fn compute_strip_geometry(
    layout: &GraphLayout,
    rank: usize,
    geometry: &[RankGeometry],
    lanes: &BackEdgeLanes,
    graph_width: i64,
    node_style: GraphNodeStyle,
) -> StripGeometry {
    let strip: Vec<&GraphSegment> = layout
        .segments
        .iter()
        .filter(|segment| segment.rank == rank)
        .collect();
    let (Some(top), Some(bottom)) = (geometry.get(rank), geometry.get(rank + 1)) else {
        return StripGeometry {
            segments: Vec::new(),
            track_count: 1,
            has_labels: false,
            straight: true,
        };
    };
    if strip.is_empty() {
        return StripGeometry {
            segments: Vec::new(),
            track_count: 1,
            has_labels: false,
            straight: true,
        };
    }
    let exit_offsets = fan_offsets(&strip, FanSide::From, top, bottom);
    let entry_offsets = fan_offsets(&strip, FanSide::To, top, bottom);
    struct Resolved {
        edge_id: String,
        label: Option<String>,
        from_cell: usize,
        from_x: i64,
        to_x: i64,
        target_is_node: bool,
    }
    // Small boxes also straighten a short jog when the target has no other
    // entry to keep apart from it, which saves a track row.
    let only_entry = |segment: &GraphSegment| {
        node_style == GraphNodeStyle::Small
            && strip
                .iter()
                .filter(|other| other.to_cell == segment.to_cell)
                .count()
                == 1
            && matches!(
                &bottom.cells[segment.to_cell].cell,
                GraphCell::Node { node_id }
                    if !lanes.above(rank + 1).iter().any(|edge| edge.to == *node_id)
            )
    };
    let mut resolved: Vec<Resolved> = strip
        .iter()
        .map(|segment| {
            let from_x = top.centers[segment.from_cell]
                + exit_offsets.get(&segment.edge_id).copied().unwrap_or(0);
            let mut to_x = bottom.centers[segment.to_cell]
                + entry_offsets.get(&segment.edge_id).copied().unwrap_or(0);
            let target_is_node = bottom.cells[segment.to_cell].cell.is_node();
            // A one-column jog reads as noise; draw it straight into the
            // target, whose rendered cell is wide enough to absorb the
            // offset. Virtual cells are exactly one column wide, so they
            // must never be snapped.
            let jog = (to_x - from_x).abs();
            if target_is_node && (jog <= 1 || (jog <= 3 && only_entry(segment))) {
                to_x = from_x;
            }
            Resolved {
                edge_id: segment.edge_id.clone(),
                label: segment.label.clone(),
                from_cell: segment.from_cell,
                from_x,
                to_x,
                target_is_node,
            }
        })
        .collect();

    // First-fit track assignment over pixel spans; straight unlabeled
    // segments draw a plain vertical line and need no track row.
    resolved.sort_by_key(|segment| segment.from_x);
    let mut segments: Vec<GeomSegment> = Vec::new();
    let mut track_ranges: Vec<Vec<(i64, i64)>> = Vec::new();
    for segment in resolved {
        let mut track = 0i64;
        if segment.from_x != segment.to_x || segment.label.is_some() {
            let span = (
                segment.from_x.min(segment.to_x),
                segment.from_x.max(segment.to_x),
            );
            let found = track_ranges.iter().position(|ranges| {
                ranges
                    .iter()
                    .all(|&(start, end)| span.1 < start || span.0 > end)
            });
            track = match found {
                Some(index) => index as i64,
                None => {
                    track_ranges.push(Vec::new());
                    track_ranges.len() as i64 - 1
                }
            };
            track_ranges[track as usize].push(span);
        }
        segments.push(GeomSegment {
            edge_id: segment.edge_id,
            label: segment.label,
            from_cell: segment.from_cell,
            from_x: segment.from_x,
            to_x: segment.to_x,
            track,
            target_is_node: segment.target_is_node,
            label_x: None,
        });
    }
    let has_labels = segments.iter().any(|segment| segment.label.is_some());
    let beside = if node_style == GraphNodeStyle::Small && has_labels {
        labels_beside_lines(&segments, graph_width)
    } else {
        None
    };
    let label_row = has_labels && beside.is_none();
    for (segment, x) in segments.iter_mut().zip(beside.unwrap_or_default()) {
        segment.label_x = x;
    }
    StripGeometry {
        track_count: (track_ranges.len() as i64).max(1),
        has_labels: label_row,
        straight: segments
            .iter()
            .all(|segment| segment.from_x == segment.to_x && segment.label.is_none()),
        segments,
    }
}

/// Keep an edge that passes several ranks in one column when its next cell is
/// only a few columns away and the neighbours leave room.
fn straighten_long_edges(geometry: &mut [RankGeometry]) {
    const REACH: i64 = 3;
    for rank in 1..geometry.len() {
        let (above, below) = geometry.split_at_mut(rank);
        let (above, below) = (&above[rank - 1], &mut below[0]);
        for index in 0..below.cells.len() {
            let GraphCell::Virtual { edge_id } = &below.cells[index].cell else {
                continue;
            };
            let previous = above.cells.iter().position(
                |cell| matches!(&cell.cell, GraphCell::Virtual { edge_id: id } if id == edge_id),
            );
            let Some(x) = previous.map(|previous| above.centers[previous]) else {
                continue;
            };
            let clear = below.cells.iter().enumerate().all(|(other, cell)| {
                let start = below.centers[other] - cell.width / 2;
                other == index || x + 1 < start || x - 1 > start + cell.width - 1
            });
            if clear && (x - below.centers[index]).abs() <= REACH {
                below.centers[index] = x;
            }
        }
    }
}

/// Columns for every branch label of a strip on its own track row, right
/// beside its line: `demo │ └────┐ planner`. `None` when one of them would
/// touch another line or label; the strip then keeps a separate label row.
fn labels_beside_lines(segments: &[GeomSegment], graph_width: i64) -> Option<Vec<Option<i64>>> {
    let mut placed: Vec<(i64, i64, i64)> = Vec::new();
    let mut columns = Vec::with_capacity(segments.len());
    for (index, segment) in segments.iter().enumerate() {
        let Some(label) = &segment.label else {
            columns.push(None);
            continue;
        };
        let width = display_width(label);
        let left = segment.to_x - width - 1;
        let right = segment.to_x + 2;
        let choices = match segment.to_x.cmp(&segment.from_x) {
            std::cmp::Ordering::Less => vec![left],
            std::cmp::Ordering::Greater => vec![right],
            std::cmp::Ordering::Equal => vec![right, left],
        };
        let x = choices.into_iter().find(|&x| {
            // One blank cell on both sides.
            let (start, end) = (x - 1, x + width);
            let hits = |from: i64, to: i64| start <= to && end >= from;
            let clear_of_lines = segments.iter().enumerate().all(|(other, line)| {
                let (from, to) = (line.from_x.min(line.to_x), line.from_x.max(line.to_x));
                if other == index {
                    return true;
                }
                // Another line crosses this row as its own track, above its
                // track at the exit column, or below it at the entry column.
                match line.track.cmp(&segment.track) {
                    std::cmp::Ordering::Equal => !hits(from, to),
                    std::cmp::Ordering::Greater => !hits(line.from_x, line.from_x),
                    std::cmp::Ordering::Less => !hits(line.to_x, line.to_x),
                }
            });
            let clear_of_labels = placed
                .iter()
                .all(|&(track, from, to)| track != segment.track || !hits(from, to));
            start >= 0 && end < graph_width && clear_of_lines && clear_of_labels
        })?;
        placed.push((segment.track, x, x + width - 1));
        columns.push(Some(x));
    }
    Some(columns)
}

#[derive(Clone, Copy, PartialEq)]
enum FanSide {
    From,
    To,
}

/// Fan columns for edges sharing a cell: segment i (ordered by the far
/// end's x) gets column center - 2*(n-1-i), clamped to the cell, never
/// right of center.
fn fan_offsets(
    strip: &[&GraphSegment],
    side: FanSide,
    top: &RankGeometry,
    bottom: &RankGeometry,
) -> std::collections::HashMap<String, i64> {
    let (own_rank, far_rank) = match side {
        FanSide::From => (top, bottom),
        FanSide::To => (bottom, top),
    };
    let own_cell = |segment: &GraphSegment| match side {
        FanSide::From => segment.from_cell,
        FanSide::To => segment.to_cell,
    };
    let far_cell = |segment: &GraphSegment| match side {
        FanSide::From => segment.to_cell,
        FanSide::To => segment.from_cell,
    };
    let mut offsets = std::collections::HashMap::new();
    // Preserve insertion order of groups for determinism.
    let mut group_order: Vec<usize> = Vec::new();
    let mut groups: std::collections::HashMap<usize, Vec<&GraphSegment>> =
        std::collections::HashMap::new();
    for segment in strip {
        // Virtual cells are one column wide and always have one edge per side.
        if own_rank.cells[own_cell(segment)].cell.is_node() {
            let key = own_cell(segment);
            if !groups.contains_key(&key) {
                group_order.push(key);
            }
            groups.entry(key).or_default().push(segment);
        }
    }
    for cell_index in group_order {
        let group = &groups[&cell_index];
        if group.len() < 2 {
            continue;
        }
        let cell = &own_rank.cells[cell_index];
        let max_offset = 1.max(cell.width / 2 - 1);
        let mut ordered: Vec<&&GraphSegment> = group.iter().collect();
        ordered.sort_by_key(|segment| far_rank.centers[far_cell(segment)]);
        let count = ordered.len() as i64;
        for (index, segment) in ordered.into_iter().enumerate() {
            let offset = -2 * (count - 1 - index as i64);
            offsets.insert(segment.edge_id.clone(), offset.max(-max_offset));
        }
    }
    offsets
}

struct BoxChars {
    tl: char,
    tr: char,
    ml: char,
    mr: char,
    bl: char,
    br: char,
    h: char,
    v: char,
}

const BOX_LIGHT: BoxChars = BoxChars {
    tl: '┌',
    tr: '┐',
    ml: '├',
    mr: '┤',
    bl: '└',
    br: '┘',
    h: '─',
    v: '│',
};

const BOX_HEAVY: BoxChars = BoxChars {
    tl: '┏',
    tr: '┓',
    ml: '┣',
    mr: '┫',
    bl: '┗',
    br: '┛',
    h: '━',
    v: '┃',
};

fn draw_nodes(
    canvas: &mut CharCanvas,
    placed: &[PlacedRank],
    layout: &GraphLayout,
    transitions: &HashSet<String>,
    node_style: GraphNodeStyle,
) {
    for rank in placed {
        for (index, rendered) in rank.cells.iter().enumerate() {
            let center = rank.centers[index];
            match &rendered.cell {
                GraphCell::Virtual { edge_id } => {
                    let edge = layout
                        .edges
                        .iter()
                        .find(|candidate| candidate.edge_id == *edge_id);
                    let taken = edge.is_some_and(|edge| {
                        transitions.contains(&format!("{}->{}", edge.from, edge.to))
                    });
                    // Pass-through cells span the full cell height so the
                    // edge stays visually continuous across the rank row(s).
                    canvas.vline(
                        center,
                        rank.y,
                        rank.y + rank.height - 1,
                        if taken {
                            CanvasStyle::Taken
                        } else {
                            CanvasStyle::Dim
                        },
                    );
                }
                GraphCell::Node { .. } => {
                    let status = rendered.status.unwrap_or(NodeStatus::Queued);
                    let start_x = center - rendered.width / 2;
                    if node_style == GraphNodeStyle::Box {
                        draw_node_box(canvas, start_x, rank.y, rendered, status);
                    } else if node_style == GraphNodeStyle::Small {
                        draw_small_box(canvas, start_x, rank.y, rendered, status);
                    } else {
                        if rendered.is_start {
                            canvas.put(start_x - 2, rank.y, '▶', status.border_style());
                        }
                        canvas.put(start_x, rank.y, status.glyph(), status.border_style());
                        canvas.text(
                            start_x + 2,
                            rank.y,
                            &rendered.text,
                            if status == NodeStatus::Queued {
                                CanvasStyle::Dim
                            } else {
                                CanvasStyle::Plain
                            },
                        );
                        if rendered.is_end {
                            canvas.put(
                                start_x + rendered.width + 1,
                                rank.y,
                                '■',
                                status.border_style(),
                            );
                        }
                    }
                }
            }
        }
    }
}

/// A three-row box: status glyph, name, and how often the node ran when
/// that is more than once.
fn draw_small_box(
    canvas: &mut CharCanvas,
    start_x: i64,
    y: i64,
    rendered: &RenderedCell,
    status: NodeStatus,
) {
    let chars = if status.is_focused() {
        &BOX_HEAVY
    } else {
        &BOX_LIGHT
    };
    let border_style = status.border_style();
    let content_style = if status == NodeStatus::Queued {
        CanvasStyle::Dim
    } else {
        CanvasStyle::Plain
    };
    let right_x = start_x + rendered.width - 1;
    let horizontal: String = std::iter::repeat_n(chars.h, (rendered.width - 2) as usize).collect();
    canvas.text(
        start_x,
        y,
        &format!("{}{horizontal}{}", chars.tl, chars.tr),
        border_style,
    );
    canvas.put(start_x, y + 1, chars.v, border_style);
    let glyph = if rendered.never_ran {
        NEVER_RAN_GLYPH
    } else {
        status.glyph()
    };
    canvas.put(start_x + 2, y + 1, glyph, border_style);
    canvas.text(start_x + 4, y + 1, &rendered.node_id, content_style);
    if rendered.attempts > 1 {
        let repeats = format!("{}×", rendered.attempts.min(999));
        canvas.text(
            right_x - 1 - display_width(&repeats),
            y + 1,
            &repeats,
            CanvasStyle::Dim,
        );
    }
    canvas.put(right_x, y + 1, chars.v, border_style);
    canvas.text(
        start_x,
        y + 2,
        &format!("{}{horizontal}{}", chars.bl, chars.br),
        border_style,
    );
    if rendered.is_start {
        canvas.put(start_x - 2, y + 1, '▶', border_style);
    }
    if rendered.is_end {
        canvas.put(right_x + 2, y + 1, '■', border_style);
    }
}

/// A bordered node cell; the active node gets a heavy border.
fn draw_node_box(
    canvas: &mut CharCanvas,
    start_x: i64,
    y: i64,
    rendered: &RenderedCell,
    status: NodeStatus,
) {
    let chars = if status.is_focused() {
        &BOX_HEAVY
    } else {
        &BOX_LIGHT
    };
    let border_style = status.border_style();
    let status_style = status.style();
    let type_style = node_type_style(&rendered.node_type, status.is_focused());
    let branch_style = if status.is_focused() {
        CanvasStyle::BranchFocus
    } else {
        CanvasStyle::Branch
    };
    let content_style = if status.is_focused() {
        CanvasStyle::NodeFocusText
    } else if status == NodeStatus::Queued {
        CanvasStyle::NodeDim
    } else {
        CanvasStyle::NodeText
    };
    let height = 7 + rendered.branch_lines.len() as i64;
    let inner_width = (rendered.width - 2) as usize;
    let right_x = start_x + rendered.width - 1;
    canvas.fill_rect(
        start_x + 1,
        y + 1,
        rendered.width - 2,
        1,
        CanvasStyle::NodeHeader,
    );
    canvas.fill_rect(
        start_x + 1,
        y + 3,
        rendered.width - 2,
        height - 4,
        content_style,
    );
    let horizontal: String = std::iter::repeat_n(chars.h, inner_width).collect();

    canvas.text(
        start_x,
        y,
        &format!("{}{horizontal}{}", chars.tl, chars.tr),
        border_style,
    );
    canvas.text(start_x, y + 1, &chars.v.to_string(), border_style);
    canvas.text(right_x, y + 1, &chars.v.to_string(), border_style);
    canvas.text(
        start_x + 1,
        y + 1,
        &centered_text(&rendered.node_id, inner_width),
        CanvasStyle::NodeHeader,
    );
    canvas.text(
        start_x,
        y + 2,
        &format!("{}{horizontal}{}", chars.ml, chars.mr),
        border_style,
    );

    let paired_width = inner_width.saturating_sub(2);
    let status_text = format!("{} {}", status.glyph(), status.label());
    let (type_badge, status_badge, status_offset) =
        paired_text(&rendered.type_badge, &status_text, paired_width);
    canvas.text(start_x, y + 3, &chars.v.to_string(), border_style);
    canvas.text(right_x, y + 3, &chars.v.to_string(), border_style);
    canvas.text(start_x + 2, y + 3, &type_badge, type_style);
    canvas.text(
        start_x + 2 + status_offset,
        y + 3,
        &status_badge,
        status_style,
    );

    let attempts = format!("↻ {}", rendered.attempts);
    let elapsed = format!("◷ {}", rendered.elapsed);
    let (attempts, elapsed, elapsed_offset) = paired_text(&attempts, &elapsed, paired_width);
    canvas.text(start_x, y + 4, &chars.v.to_string(), border_style);
    canvas.text(right_x, y + 4, &chars.v.to_string(), border_style);
    canvas.text(start_x + 2, y + 4, &attempts, content_style);
    canvas.text(start_x + 2 + elapsed_offset, y + 4, &elapsed, content_style);

    for (index, branch) in rendered.branch_lines.iter().enumerate() {
        let row = y + 5 + index as i64;
        canvas.text(start_x, row, &chars.v.to_string(), border_style);
        canvas.text(right_x, row, &chars.v.to_string(), border_style);
        canvas.text(
            start_x + 2,
            row,
            &fit_text(branch, inner_width - 2),
            branch_style,
        );
    }
    let detail_row = y + 5 + rendered.branch_lines.len() as i64;
    canvas.text(start_x, detail_row, &chars.v.to_string(), border_style);
    canvas.text(right_x, detail_row, &chars.v.to_string(), border_style);
    if !rendered.detail.is_empty() {
        canvas.text(
            start_x + 2,
            detail_row,
            &fit_text(&format!("… {}", rendered.detail), inner_width - 2),
            content_style,
        );
    }
    canvas.text(
        start_x,
        y + height - 1,
        &format!("{}{horizontal}{}", chars.bl, chars.br),
        border_style,
    );
    if rendered.is_start {
        canvas.put(start_x - 2, y + 1, '▶', border_style);
    }
    if rendered.is_end {
        canvas.put(start_x + rendered.width + 1, y + 1, '■', border_style);
    }
}

fn edge_style(
    pair_key: &str,
    transitions: &HashSet<String>,
    active_pair: Option<&str>,
) -> CanvasStyle {
    if active_pair == Some(pair_key) {
        return CanvasStyle::ActiveEdge;
    }
    if transitions.contains(pair_key) {
        return CanvasStyle::Taken;
    }
    CanvasStyle::Dim
}

struct PendingLabel {
    text: String,
    style: CanvasStyle,
    from_x: i64,
    to_x: i64,
    track_y: i64,
    label_row: i64,
    graph_width: i64,
    /// Column of the label on the track row, when it fits beside the line.
    label_x: Option<i64>,
}

#[allow(clippy::too_many_arguments)]
fn draw_segments(
    canvas: &mut CharCanvas,
    placed: &[PlacedRank],
    strips: &[StripGeometry],
    layout: &GraphLayout,
    transitions: &HashSet<String>,
    active_pair: Option<&str>,
    graph_width: i64,
    node_style: GraphNodeStyle,
    lanes: &BackEdgeLanes,
) -> Vec<PendingLabel> {
    let mut labels = Vec::new();
    for rank in 0..placed.len().saturating_sub(1) {
        let strip = &strips[rank];
        if strip.segments.is_empty() {
            continue;
        }
        let top = &placed[rank];
        let bottom = &placed[rank + 1];
        // Forward lines start right below the source cell, cross any
        // back-edge lane rows (as ┼ crossings), run their strip tracks, then
        // cross the entry lanes to the arrow row directly above the target.
        // (on its top border for small boxes).
        let arrow_y = bottom.y - arrow_rows(node_style);
        let strip_bottom = arrow_y - 1 - lanes.above(rank + 1).len() as i64;
        for segment in &strip.segments {
            let source_height = top
                .cells
                .get(segment.from_cell)
                .map(|cell| match cell.cell {
                    GraphCell::Node { .. } => cell_height(node_style, cell),
                    GraphCell::Virtual { .. } => top.height,
                })
                .unwrap_or(top.height);
            let stub_top = top.y + source_height;
            let strip_top = top.y + top.height + lanes.below(rank).len() as i64;
            let Some(edge) = layout
                .edges
                .iter()
                .find(|candidate| candidate.edge_id == segment.edge_id)
            else {
                continue;
            };
            let style = edge_style(
                &format!("{}->{}", edge.from, edge.to),
                transitions,
                active_pair,
            );
            let (from_x, to_x) = (segment.from_x, segment.to_x);
            let track_y = strip_top + segment.track;
            // The arrowhead replaces the last cell of the line; on a border
            // the line must stop above it.
            let line_end = if segment.target_is_node {
                bottom.y - 1
            } else {
                arrow_y
            };
            if from_x == to_x {
                canvas.vline(from_x, stub_top, line_end, style);
            } else {
                if track_y > stub_top {
                    canvas.vline(from_x, stub_top, track_y - 1, style);
                }
                canvas.put(
                    from_x,
                    track_y,
                    if to_x > from_x { '└' } else { '┘' },
                    style,
                );
                canvas.hline(track_y, from_x.min(to_x) + 1, from_x.max(to_x) - 1, style);
                canvas.put(to_x, track_y, if to_x > from_x { '┐' } else { '┌' }, style);
                if line_end > track_y {
                    canvas.vline(to_x, track_y + 1, line_end, style);
                }
            }
            if segment.target_is_node {
                canvas.put(to_x, arrow_y, '▼', style);
            }
            if let Some(label) = &segment.label {
                labels.push(PendingLabel {
                    text: label.clone(),
                    style,
                    from_x,
                    to_x,
                    track_y,
                    label_row: (strip_top + strip.track_count).min(strip_bottom),
                    graph_width,
                    label_x: segment.label_x,
                });
            }
        }
    }
    labels
}

/// Place a branch label: first over the segment's own horizontal run, then
/// the strip's reserved label row beside the descending line (side facing
/// the graph center first), then beside the source corner.
fn draw_segment_label(canvas: &mut CharCanvas, label: &PendingLabel) {
    if let Some(x) = label.label_x {
        if canvas.text_if_empty(x, label.track_y, &label.text, label.style) {
            return;
        }
    }
    let padded = format!(" {} ", label.text);
    let padded_len = display_width(&padded);
    let text_len = display_width(&label.text);
    if label.from_x != label.to_x {
        let run_start = label.from_x.min(label.to_x) + 1;
        let run_end = label.from_x.max(label.to_x) - 1;
        let center = (run_start + run_end) / 2 - padded_len / 2;
        if run_end - run_start + 1 >= padded_len + 2
            && canvas.text_over_run(center, label.track_y, &padded, label.style)
        {
            return;
        }
    }
    let left = (label.to_x - text_len - 1, label.label_row);
    let right = (label.to_x + 2, label.label_row);
    let candidates = if label.to_x >= label.graph_width / 2 {
        [left, right]
    } else {
        [right, left]
    };
    for (x, y) in candidates {
        if canvas.text_if_empty(x, y, &label.text, label.style) {
            return;
        }
    }
    // Last resort: beside the source corner on the track row.
    canvas.text_if_empty(label.from_x + 2, label.track_y, &label.text, label.style);
}

/// Each back edge leaves its source cell downward into its own lane row,
/// runs right to a private gutter column, climbs the gutter, and re-enters
/// through its target's entry lane and arrow row from above.
fn draw_back_edges(
    canvas: &mut CharCanvas,
    placed: &[PlacedRank],
    layout: &GraphLayout,
    transitions: &HashSet<String>,
    graph_width: i64,
    node_style: GraphNodeStyle,
    lanes: &BackEdgeLanes,
) {
    let mut gutter_x = graph_width + GUTTER_GAP;
    for edge in &lanes.edges {
        let (Some(&from_rank), Some(&to_rank)) = (
            layout.rank_of_node.get(&edge.from),
            layout.rank_of_node.get(&edge.to),
        ) else {
            continue;
        };
        let from = &placed[from_rank];
        let to = &placed[to_rank];
        let below = lanes.below(from_rank);
        let above = lanes.above(to_rank);
        let (Some(exit), Some(entry)) = (
            cell_anchor(from, &edge.from, &below, edge),
            cell_anchor(to, &edge.to, &above, edge),
        ) else {
            continue;
        };
        let style = if transitions.contains(&format!("{}->{}", edge.from, edge.to)) {
            CanvasStyle::Taken
        } else {
            CanvasStyle::Back
        };
        let exit_lane_y = from.y + from.height + exit.lane;
        let above_count = above.len() as i64;
        let arrow_y = to.y - arrow_rows(node_style);
        let entry_lane_y = arrow_y - above_count + entry.lane;

        // Continue below the tallest card before turning. A short card must
        // not route an edge through a taller card in the same rank.
        if exit_lane_y > from.y + exit.height {
            canvas.vline(exit.x, from.y + exit.height, exit_lane_y - 1, style);
        }
        canvas.put(exit.x, exit_lane_y, '└', style);
        canvas.hline(exit_lane_y, exit.x + 1, gutter_x - 1, style);
        canvas.put(gutter_x, exit_lane_y, '┘', style);
        // Up the gutter, then left along the entry lane into the target.
        canvas.put(gutter_x, entry_lane_y, '┐', style);
        if exit_lane_y - entry_lane_y > 1 {
            canvas.vline(gutter_x, entry_lane_y + 1, exit_lane_y - 1, style);
        }
        canvas.hline(entry_lane_y, entry.x + 1, gutter_x - 1, style);
        canvas.put(entry.x, entry_lane_y, '┌', style);
        if arrow_y - entry_lane_y > 1 {
            canvas.vline(entry.x, entry_lane_y + 1, arrow_y - 1, style);
        }
        canvas.put(entry.x, arrow_y, '▼', style);
        if let Some(label) = &edge.label {
            canvas.text(gutter_x + 2, entry_lane_y, label, style);
        }
        // Reserve horizontal room for this gutter and its label before the next.
        gutter_x += 2 + edge
            .label
            .as_deref()
            .map_or(0, |label| display_width(label) + 1);
    }
}

struct Anchor {
    x: i64,
    lane: i64,
    height: i64,
}

/// Where a back edge touches a node cell: offset right of center so the
/// stub can never collide with forward-edge lines at the center column,
/// clamped inside the cell.
fn cell_anchor(
    rank: &PlacedRank,
    node_id: &str,
    lane_edges: &[&GraphEdge],
    edge: &GraphEdge,
) -> Option<Anchor> {
    let index = rank
        .cells
        .iter()
        .position(|cell| matches!(&cell.cell, GraphCell::Node { node_id: id } if id == node_id))?;
    let lane = lane_edges
        .iter()
        .position(|candidate| candidate.edge_id == edge.edge_id)? as i64;
    let cell = &rank.cells[index];
    let center = rank.centers[index];
    let rightmost = center + cell.width / 2 - 1;
    Some(Anchor {
        x: (center + 2 + lane * 2).min(rightmost),
        lane,
        height: cell.height,
    })
}
