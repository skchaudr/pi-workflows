//! Graph pane, list view: the workflow DAG as one row per node in
//! topological order (layout rank, then the order inside the rank). Branch
//! labels, fan-out, and loop edges show as indented edge rows under their
//! source node, so the whole graph scrolls on one axis and never needs a
//! two-dimensional camera. Row order depends only on the immutable
//! definition; replay and live updates change row content, never row order.

use super::graph::style_for;
use crate::format::sanitize_text;
use crate::render::{GraphRow, GraphRowEdge, NodeBounds, NodeStatus};
use crate::theme::Palette;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use unicode_width::UnicodeWidthStr;

/// Rank number, branch connector, status glyph, and their separators.
const PREFIX_WIDTH: usize = 7;
const NOT_RUN_GLYPH: char = '⊘';

/// Symbol key for the list, shown in the graph pane's title bar.
pub fn legend(palette: &Palette) -> Line<'static> {
    let muted = Style::default().fg(palette.muted);
    let mut spans = Vec::new();
    for (glyph, status, text) in [
        (
            NodeStatus::Completed.glyph(),
            Some(NodeStatus::Completed),
            "done",
        ),
        (
            NodeStatus::ReplayFocus.glyph(),
            Some(NodeStatus::ReplayFocus),
            "replay position",
        ),
        (
            NodeStatus::Active.glyph(),
            Some(NodeStatus::Active),
            "running",
        ),
        (
            NodeStatus::Queued.glyph(),
            Some(NodeStatus::Queued),
            "not reached yet",
        ),
        (NOT_RUN_GLYPH, None, "never ran"),
    ] {
        let style = status.map_or(muted, |status| {
            fg(style_for(status.style(), palette), palette)
        });
        spans.push(Span::styled(format!(" {glyph}"), style));
        spans.push(Span::styled(format!(" {text} "), muted));
    }
    spans.push(Span::styled(
        " [case] → next ✓",
        Style::default().fg(palette.success),
    ));
    spans.push(Span::styled(" branch taken ", muted));
    Line::from(spans)
}

/// The list as drawable lines plus one hit/scroll target per node, in list
/// coordinates (`y` = first line of the node, `height` = its line count).
pub struct ListView {
    pub lines: Vec<Line<'static>>,
    pub bounds: Vec<NodeBounds>,
}

fn fg(style: Style, palette: &Palette) -> Style {
    Style::default().fg(style.fg.unwrap_or(palette.text))
}

fn pad(text: &str, width: usize) -> String {
    let used = UnicodeWidthStr::width(text);
    if used >= width {
        text.to_string()
    } else {
        format!("{text}{}", " ".repeat(width - used))
    }
}

fn fit(text: &str, width: usize) -> String {
    if UnicodeWidthStr::width(text) <= width {
        return text.to_string();
    }
    let mut out = String::new();
    let mut used = 0;
    for ch in text.chars() {
        let w = unicode_width::UnicodeWidthChar::width(ch).unwrap_or(0);
        if used + w + 1 > width {
            break;
        }
        out.push(ch);
        used += w;
    }
    out.push('…');
    out
}

/// Edges that get their own line under the node. A single unlabeled forward
/// edge to the very next row is implied by the order and stays hidden.
pub fn shown_edges<'a>(row: &'a GraphRow, next_node: Option<&str>) -> Vec<&'a GraphRowEdge> {
    let implied = row.outgoing.len() == 1
        && row.outgoing[0].label.is_none()
        && !row.outgoing[0].is_back_edge
        && next_node == Some(row.outgoing[0].node_id.as_str());
    if implied {
        Vec::new()
    } else {
        row.outgoing.iter().collect()
    }
}

fn branch_glyph(row: &GraphRow) -> &'static str {
    match (row.rank_size, row.rank_position) {
        (0 | 1, _) => "  ",
        (_, 0) => "┌ ",
        (size, position) if position + 1 == size => "└ ",
        _ => "├ ",
    }
}

fn continuation_glyph(row: &GraphRow) -> &'static str {
    if row.rank_size > 1 && row.rank_position + 1 < row.rank_size {
        "│ "
    } else {
        "  "
    }
}

fn edge_text(edge: &GraphRowEdge) -> String {
    let mut text = String::new();
    if edge.is_back_edge {
        text.push_str("↺ ");
    }
    if let Some(label) = &edge.label {
        text.push_str(&format!("[{label}] "));
    }
    text.push_str(&format!("→ {}", sanitize_text(&edge.node_id)));
    if edge.taken {
        text.push_str(" ✓");
    }
    text
}

fn edge_style(edge: &GraphRowEdge, palette: &Palette) -> Style {
    if edge.taken {
        Style::default().fg(palette.success)
    } else if edge.is_back_edge {
        Style::default().fg(palette.warning)
    } else {
        Style::default().fg(palette.muted)
    }
}

/// `run_finished` marks nodes that never ran in a finished run as "not run"
/// instead of pending.
pub fn build(rows: &[GraphRow], width: usize, run_finished: bool, palette: &Palette) -> ListView {
    let label_width = rows
        .iter()
        .map(|row| UnicodeWidthStr::width(row.label.as_str()))
        .max()
        .unwrap_or(0)
        .min((width / 2).max(8));
    let badge_width = rows
        .iter()
        .map(|row| UnicodeWidthStr::width(row.type_badge.as_str()))
        .max()
        .unwrap_or(0);
    let muted = Style::default().fg(palette.muted);
    let mut lines = Vec::new();
    let mut bounds = Vec::new();
    for (index, row) in rows.iter().enumerate() {
        let top = lines.len();
        let status_style = fg(style_for(row.status.style(), palette), palette);
        let not_run = run_finished && row.status == NodeStatus::Queued;
        let focused = matches!(row.status, NodeStatus::Active | NodeStatus::ReplayFocus);
        let label_style = match row.status {
            NodeStatus::Queued => muted,
            _ if focused => Style::default()
                .fg(palette.text)
                .add_modifier(Modifier::BOLD),
            _ => Style::default().fg(palette.text),
        };
        let rank = "   ".to_string();
        // Only repeats are worth a column entry.
        let attempts = match row.attempts {
            0 | 1 => String::new(),
            count => format!("{count}×"),
        };
        let mut spans = vec![
            Span::styled(rank, muted),
            Span::styled(branch_glyph(row), muted),
            Span::styled(
                format!(
                    "{} ",
                    if not_run {
                        NOT_RUN_GLYPH
                    } else {
                        row.status.glyph()
                    }
                ),
                status_style,
            ),
            Span::styled(pad(&fit(&row.label, label_width), label_width), label_style),
            Span::raw("  "),
            Span::styled(
                pad(&row.type_badge, badge_width),
                fg(style_for(row.type_style, palette), palette),
            ),
            Span::styled(format!("  {:>3}", attempts), muted),
            Span::styled(format!("  {:>7}", row.elapsed), status_style),
        ];
        // The glyph legend explains completed, pending and the replay
        // position; spell out only the states that need attention.
        if !not_run
            && !matches!(
                row.status,
                NodeStatus::Completed | NodeStatus::Queued | NodeStatus::ReplayFocus
            )
        {
            spans.push(Span::styled(
                format!("  {}", row.status.label()),
                status_style,
            ));
        }

        let next = rows.get(index + 1).map(|next| next.node_id.as_str());
        let edges: Vec<(String, Style)> = shown_edges(row, next)
            .into_iter()
            .map(|edge| (edge_text(edge), edge_style(edge, palette)))
            .collect();
        let switch = row
            .switch_on
            .as_deref()
            .filter(|_| !edges.is_empty())
            .map(|on| format!("  if {}:", sanitize_text(on)));
        if let Some(switch) = &switch {
            spans.push(Span::styled(switch.clone(), muted));
        }
        let used: usize = spans.iter().map(|span| span.width()).sum();
        let inline: usize = edges
            .iter()
            .map(|(text, _)| 2 + UnicodeWidthStr::width(text.as_str()))
            .sum();
        // Edges ride on the node line when they fit; otherwise they get
        // their own indented rows so nothing is cut off.
        let edges_inline = used + inline <= width;
        if edges_inline {
            for (text, style) in &edges {
                spans.push(Span::styled(format!("  {text}"), *style));
            }
        }
        // A switch row already says which way it went.
        for (key, value) in row.verdicts.iter().filter(|_| row.switch_on.is_none()) {
            let color = if *value {
                palette.success
            } else {
                palette.warning
            };
            spans.push(Span::styled(
                format!("  {}: {value}", sanitize_text(key)),
                Style::default().fg(color).add_modifier(Modifier::BOLD),
            ));
        }
        if !row.detail.is_empty() {
            spans.push(Span::styled(format!("  {}", row.detail), muted));
        }
        lines.push(Line::from(spans));
        if !edges_inline {
            for (edge_index, (text, style)) in edges.iter().enumerate() {
                let last = edge_index + 1 == edges.len();
                lines.push(Line::from(vec![
                    Span::styled(format!("   {}", continuation_glyph(row)), muted),
                    Span::styled(if last { "  └ " } else { "  ├ " }, muted),
                    Span::styled(text.clone(), *style),
                ]));
            }
        }
        bounds.push(NodeBounds {
            node_id: row.node_id.clone(),
            x: 0,
            y: top as i64,
            width: width.max(PREFIX_WIDTH) as i64,
            height: (lines.len() - top) as i64,
        });
    }
    ListView { lines, bounds }
}

fn index_of(rows: &[GraphRow], node_id: Option<&str>) -> Option<usize> {
    node_id.and_then(|id| rows.iter().position(|row| row.node_id == id))
}

/// Next or previous node in list order. With nothing selected, `j` starts at
/// the top and `k` at the bottom. Stops at the ends instead of wrapping.
pub fn step(rows: &[GraphRow], current: Option<&str>, forward: bool) -> Option<String> {
    let next = match index_of(rows, current) {
        None if forward => 0,
        None => rows.len().saturating_sub(1),
        Some(index) if forward => (index + 1).min(rows.len().saturating_sub(1)),
        Some(index) => index.saturating_sub(1),
    };
    rows.get(next).map(|row| row.node_id.clone())
}

/// Move `delta` rows (PageUp/PageDown), stopping at the ends.
pub fn step_by(rows: &[GraphRow], current: Option<&str>, delta: isize) -> Option<String> {
    let last = rows.len().checked_sub(1)?;
    let index = index_of(rows, current).unwrap_or(if delta > 0 { 0 } else { last });
    let next = index.saturating_add_signed(delta).min(last);
    rows.get(next).map(|row| row.node_id.clone())
}

/// `/`: the first node whose id contains `query`, ignoring case. An exact
/// match wins over a partial one.
pub fn find(rows: &[GraphRow], query: &str) -> Option<String> {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return None;
    }
    rows.iter()
        .find(|row| row.node_id.to_lowercase() == query)
        .or_else(|| {
            rows.iter()
                .find(|row| row.node_id.to_lowercase().contains(&query))
        })
        .map(|row| row.node_id.clone())
}

/// Pick the edge to follow: the one the run took, else the first forward
/// edge, else any edge (a loop).
fn primary(edges: &[GraphRowEdge]) -> Option<&GraphRowEdge> {
    edges
        .iter()
        .find(|edge| edge.taken && !edge.is_back_edge)
        .or_else(|| edges.iter().find(|edge| !edge.is_back_edge))
        .or_else(|| edges.first())
}

/// `h`: the primary upstream dependency of the current node.
pub fn upstream(rows: &[GraphRow], current: Option<&str>) -> Option<String> {
    let Some(index) = index_of(rows, current) else {
        return step(rows, None, true);
    };
    primary(&rows[index].incoming).map(|edge| edge.node_id.clone())
}

/// `l`: the primary downstream consumer of the current node.
pub fn downstream(rows: &[GraphRow], current: Option<&str>) -> Option<String> {
    let Some(index) = index_of(rows, current) else {
        return step(rows, None, true);
    };
    primary(&rows[index].outgoing).map(|edge| edge.node_id.clone())
}

/// Scroll origin that keeps `node` inside the viewport (with one row of
/// context when there is room), or centers it when `center` is set. The
/// origin never goes above the first line or past the last page.
pub fn scroll_to(
    node: Option<&NodeBounds>,
    origin: i64,
    content: usize,
    viewport: usize,
    center: bool,
) -> i64 {
    let max_origin = content.saturating_sub(viewport) as i64;
    let Some(node) = node else {
        return origin.clamp(0, max_origin);
    };
    let wanted = if center {
        node.y + node.height / 2 - viewport as i64 / 2
    } else if node.y - 1 < origin {
        node.y - 1
    } else if node.y + node.height + 1 > origin + viewport as i64 {
        node.y + node.height + 1 - viewport as i64
    } else {
        origin
    };
    wanted.clamp(0, max_origin)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas::CanvasStyle;

    fn edge(node_id: &str, label: Option<&str>, back: bool, taken: bool) -> GraphRowEdge {
        GraphRowEdge {
            node_id: node_id.to_string(),
            label: label.map(str::to_string),
            is_back_edge: back,
            taken,
        }
    }

    fn row(node_id: &str, rank: usize, position: usize, size: usize) -> GraphRow {
        GraphRow {
            node_id: node_id.to_string(),
            label: node_id.to_string(),
            rank,
            rank_position: position,
            rank_size: size,
            type_badge: "● agent".to_string(),
            type_style: CanvasStyle::Agent,
            status: NodeStatus::Queued,
            attempts: 0,
            elapsed: "—".to_string(),
            detail: String::new(),
            switch_on: None,
            verdicts: Vec::new(),
            is_start: rank == 0,
            is_end: false,
            incoming: Vec::new(),
            outgoing: Vec::new(),
        }
    }

    /// start → {a, b}; a → end; b → end; end ↺ start [retry]
    fn diamond() -> Vec<GraphRow> {
        let mut start = row("start", 0, 0, 1);
        start.outgoing = vec![
            edge("a", Some("left"), false, true),
            edge("b", Some("right"), false, false),
        ];
        start.incoming = vec![edge("end", Some("retry"), true, false)];
        let mut a = row("a", 1, 0, 2);
        a.incoming = vec![edge("start", Some("left"), false, true)];
        a.outgoing = vec![edge("end", None, false, true)];
        let mut b = row("b", 1, 1, 2);
        b.incoming = vec![edge("start", Some("right"), false, false)];
        b.outgoing = vec![edge("end", None, false, false)];
        let mut end = row("end", 2, 0, 1);
        end.incoming = vec![edge("a", None, false, true), edge("b", None, false, false)];
        end.outgoing = vec![edge("start", Some("retry"), true, false)];
        vec![start, a, b, end]
    }

    fn text(line: &Line) -> String {
        line.spans
            .iter()
            .map(|span| span.content.as_ref())
            .collect()
    }

    #[test]
    fn every_node_gets_exactly_one_bounds_entry_in_order() {
        let rows = diamond();
        let view = build(&rows, 80, false, &Palette::catppuccin());
        let ids: Vec<_> = view.bounds.iter().map(|b| b.node_id.as_str()).collect();
        assert_eq!(ids, ["start", "a", "b", "end"]);
        let covered: i64 = view.bounds.iter().map(|b| b.height).sum();
        assert_eq!(covered as usize, view.lines.len());
        for pair in view.bounds.windows(2) {
            assert_eq!(pair[0].y + pair[0].height, pair[1].y);
        }
    }

    #[test]
    fn unrun_nodes_show_the_never_ran_glyph_only_once_the_run_has_finished() {
        let mut rows = diamond();
        rows[0].status = NodeStatus::Completed;
        rows[0].attempts = 1;
        rows[1].status = NodeStatus::Completed;
        rows[1].attempts = 3;
        let finished = build(&rows, 160, true, &Palette::catppuccin());
        let running = build(&rows, 160, false, &Palette::catppuccin());
        let line = |view: &ListView, id: &str| {
            let bounds = view.bounds.iter().find(|b| b.node_id == id).unwrap();
            text(&view.lines[bounds.y as usize])
        };
        assert!(line(&finished, "b").contains("⊘ b"));
        assert!(line(&running, "b").contains("· b"));
        // A single attempt adds no noise; repeats are counted.
        assert!(!line(&finished, "start").contains("1×"));
        assert!(line(&finished, "a").contains("3×"));
    }

    #[test]
    fn boolean_outputs_show_on_the_row_except_for_switches() {
        let mut rows = diamond();
        rows[1].verdicts = vec![("accepted".into(), false)];
        rows[0].verdicts = vec![("pass".into(), true)];
        rows[0].switch_on = Some("$.pass".into());
        let view = build(&rows, 160, false, &Palette::catppuccin());
        let line = |id: &str| {
            let bounds = view.bounds.iter().find(|b| b.node_id == id).unwrap();
            text(&view.lines[bounds.y as usize])
        };
        assert!(line("a").contains("accepted: false"), "{}", line("a"));
        assert!(line("start").contains("if $.pass:"), "{}", line("start"));
        assert!(!line("start").contains("pass: true"), "{}", line("start"));
    }

    #[test]
    fn branch_labels_and_loops_render_as_edge_rows() {
        let rows = diamond();
        let view = build(&rows, 80, false, &Palette::catppuccin());
        let all: Vec<String> = view.lines.iter().map(text).collect();
        assert!(
            all.iter().any(|line| line.contains("[left] → a ✓")),
            "{all:#?}"
        );
        assert!(
            all.iter().any(|line| line.contains("[right] → b")),
            "{all:#?}"
        );
        assert!(
            all.iter().any(|line| line.contains("↺ [retry] → start")),
            "{all:#?}"
        );
        // a → end is not adjacent (b sits between), so it is shown.
        assert!(all.iter().any(|line| line.contains("→ end")), "{all:#?}");
        // b → end is adjacent and unlabeled, so it is implied.
        let b_bounds = &view.bounds[2];
        assert_eq!(b_bounds.height, 1);
    }

    #[test]
    fn edges_go_inline_when_they_fit_and_below_when_they_do_not() {
        let rows = diamond();
        let wide = build(&rows, 160, false, &Palette::catppuccin());
        assert_eq!(
            wide.lines.len(),
            rows.len(),
            "all edges inline at 160 columns"
        );
        let narrow = build(&rows, 40, false, &Palette::catppuccin());
        assert!(
            narrow.lines.len() > rows.len(),
            "edges wrap to rows at 40 columns"
        );
        let all: Vec<String> = narrow.lines.iter().map(text).collect();
        assert!(
            all.iter().any(|line| line.contains("└ ↺ [retry] → start")),
            "{all:#?}"
        );
    }

    #[test]
    fn page_keys_and_find_pick_the_expected_rows() {
        let rows: Vec<GraphRow> = (0..25)
            .map(|i| row(&format!("node_{i}"), i, 0, 1))
            .collect();
        assert_eq!(
            step_by(&rows, Some("node_3"), 10).as_deref(),
            Some("node_13")
        );
        assert_eq!(
            step_by(&rows, Some("node_20"), 10).as_deref(),
            Some("node_24")
        );
        assert_eq!(
            step_by(&rows, Some("node_4"), -10).as_deref(),
            Some("node_0")
        );
        assert_eq!(step_by(&[], None, 10), None);
        assert_eq!(find(&rows, "NODE_1").as_deref(), Some("node_1"));
        assert_eq!(find(&rows, "e_2").as_deref(), Some("node_2"));
        assert_eq!(find(&rows, "  "), None);
        assert_eq!(find(&rows, "missing"), None);
    }

    #[test]
    fn fan_out_uses_connectors_without_rank_numbers() {
        let rows = diamond();
        let view = build(&rows, 80, false, &Palette::catppuccin());
        let a = text(&view.lines[view.bounds[1].y as usize]);
        let b = text(&view.lines[view.bounds[2].y as usize]);
        assert!(a.starts_with("   ┌ "), "{a}");
        assert!(b.starts_with("   └ "), "{b}");
    }

    #[test]
    fn linear_steps_stop_at_the_ends() {
        let rows = diamond();
        assert_eq!(step(&rows, None, true).as_deref(), Some("start"));
        assert_eq!(step(&rows, None, false).as_deref(), Some("end"));
        assert_eq!(step(&rows, Some("start"), false).as_deref(), Some("start"));
        assert_eq!(step(&rows, Some("b"), true).as_deref(), Some("end"));
        assert_eq!(step(&rows, Some("end"), true).as_deref(), Some("end"));
    }

    #[test]
    fn edge_jumps_prefer_the_taken_forward_path() {
        let rows = diamond();
        assert_eq!(downstream(&rows, Some("start")).as_deref(), Some("a"));
        assert_eq!(upstream(&rows, Some("end")).as_deref(), Some("a"));
        assert_eq!(upstream(&rows, Some("b")).as_deref(), Some("start"));
        // Start only has a loop edge coming in; h follows it.
        assert_eq!(upstream(&rows, Some("start")).as_deref(), Some("end"));
        // End only has a loop edge going out; l follows it.
        assert_eq!(downstream(&rows, Some("end")).as_deref(), Some("start"));
    }

    /// Every golden layout fixture: each definition node gets exactly one row,
    /// row order never changes across replay positions, and h/l only land
    /// on real edge neighbours.
    #[test]
    fn fixture_rows_are_complete_stable_and_edge_navigable() {
        use crate::layout::layout_graph;
        use crate::render::{graph_rows, GraphView};
        use crate::state::types::{DefinitionSnapshot, RunState, WorkflowDisplay};
        use serde_json::Value;

        let directory = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("repository root")
            .join("fixtures/layout");
        let mut paths: Vec<_> = std::fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
            .collect();
        paths.sort();
        assert!(!paths.is_empty());
        for path in paths {
            let fixture: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            let name = fixture["name"].as_str().unwrap_or_default().to_string();
            let snapshot: DefinitionSnapshot =
                serde_json::from_value(fixture["snapshot"].clone()).unwrap();
            let state: RunState = serde_json::from_value(fixture["state"].clone()).unwrap();
            let display = WorkflowDisplay {
                status: state.status,
                activity: None,
                controls: Vec::new(),
                reason: None,
                reason_content: None,
            };
            let view = GraphView {
                state: &state,
                display: &display,
                snapshot: Some(&snapshot),
                graph_steps: None,
                taken_transitions: None,
                attempt_counts: None,
            };
            let layout = layout_graph(&snapshot);
            let mut expected_order: Option<Vec<String>> = None;
            for index in -1..state.steps.len() as i64 {
                let at_latest = index == state.steps.len() as i64 - 1;
                let rows = graph_rows(&view, &layout, index, at_latest, 0).unwrap();
                let order: Vec<String> = rows.iter().map(|row| row.node_id.clone()).collect();
                match &expected_order {
                    None => {
                        let mut sorted = order.clone();
                        sorted.sort();
                        let mut nodes: Vec<String> =
                            snapshot.node_ids().map(str::to_string).collect();
                        nodes.sort();
                        assert_eq!(sorted, nodes, "fixture {name}: one row per node");
                        expected_order = Some(order);
                    }
                    Some(expected) => {
                        assert_eq!(&order, expected, "fixture {name}: order at step {index}")
                    }
                }
                for row in &rows {
                    if let Some(up) = upstream(&rows, Some(&row.node_id)) {
                        assert!(
                            row.incoming.iter().any(|edge| edge.node_id == up),
                            "fixture {name}: h from {} went to {up}",
                            row.node_id
                        );
                    }
                    if let Some(down) = downstream(&rows, Some(&row.node_id)) {
                        assert!(
                            row.outgoing.iter().any(|edge| edge.node_id == down),
                            "fixture {name}: l from {} went to {down}",
                            row.node_id
                        );
                    }
                }
                let view = build(&rows, 60, false, &Palette::catppuccin());
                assert_eq!(view.bounds.len(), rows.len(), "fixture {name}");
            }
        }
    }

    #[test]
    fn scrolling_reveals_without_leaving_the_content() {
        let node = NodeBounds {
            node_id: "n".into(),
            x: 0,
            y: 30,
            width: 10,
            height: 2,
        };
        assert_eq!(scroll_to(Some(&node), 0, 40, 10, false), 23);
        assert_eq!(scroll_to(Some(&node), 25, 40, 10, false), 25);
        assert_eq!(scroll_to(Some(&node), 0, 40, 10, true), 26);
        assert_eq!(scroll_to(Some(&node), 0, 5, 10, true), 0);
        assert_eq!(scroll_to(None, 99, 40, 10, false), 30);
    }
}
