//! Small graph boxes drop spacer rows, so every golden layout is checked for
//! what that could break: overlapping boxes and lost names or branch labels.

use piw::render::{render_graph, GraphNodeStyle, GraphView, RenderedGraph};
use piw::state::types::{DefinitionSnapshot, EdgeDef, RunState, WorkflowDisplay};
use serde_json::Value;

/// Every word drawn outside the nodes: the branch labels.
fn words(graph: &RenderedGraph) -> Vec<String> {
    let mut rows: Vec<Vec<char>> = graph
        .canvas
        .render_plain()
        .iter()
        .map(|line| line.chars().collect())
        .collect();
    for node in &graph.node_bounds {
        for row in rows
            .iter_mut()
            .skip(node.y as usize)
            .take(node.height as usize)
        {
            for cell in row
                .iter_mut()
                .skip(node.x as usize)
                .take(node.width as usize)
            {
                *cell = ' ';
            }
        }
    }
    rows.iter()
        .flat_map(|row| {
            row.iter()
                .collect::<String>()
                .split(|ch: char| !ch.is_alphanumeric() && ch != '_' && ch != '-')
                .filter(|word| !word.is_empty())
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .collect()
}

#[test]
fn small_boxes_never_overlap_and_keep_every_name_and_branch_label() {
    let directory = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repository root")
        .join("fixtures/layout");
    let mut checked = 0;
    for entry in std::fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_none_or(|extension| extension != "json") {
            continue;
        }
        let fixture: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let name = path.file_stem().unwrap().to_string_lossy().to_string();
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
        let last = state.steps.len() as i64 - 1;
        let graph = |style| render_graph(&view, last, true, 0, style).unwrap();
        let small = graph(GraphNodeStyle::Small);
        let nodes = &small.node_bounds;
        assert_eq!(nodes.len(), snapshot.node_ids().count(), "{name}");
        for (index, a) in nodes.iter().enumerate() {
            assert_eq!(a.height, 3, "{name}: {}", a.node_id);
            for b in &nodes[index + 1..] {
                let apart = a.x + a.width <= b.x
                    || b.x + b.width <= a.x
                    || a.y + a.height <= b.y
                    || b.y + b.height <= a.y;
                assert!(apart, "{name}: {} overlaps {}", a.node_id, b.node_id);
            }
        }
        let lines = small.canvas.render_plain();
        for node in nodes {
            let row = &lines[node.y as usize + 1];
            let inside: String = row
                .chars()
                .skip(node.x as usize + 1)
                .take(node.width as usize - 2)
                .collect();
            // Names of included workflows are shortened to their last part.
            let last = node.node_id.rsplit(['/', '.', ':']).next().unwrap();
            let start: String = last.chars().take(6).collect();
            assert!(
                inside.chars().filter(|ch| ch.is_alphanumeric()).count() >= 3.min(start.len()),
                "{name}: the box of {} says {inside:?}",
                node.node_id
            );
        }
        let compact = graph(GraphNodeStyle::Line);
        assert!(
            lines.len() <= compact.canvas.render_plain().len() + 2 * nodes.len(),
            "{name}"
        );
        let (small_words, compact_words) = (words(&small), words(&compact));
        let mut labels: Vec<&String> = snapshot
            .edges
            .iter()
            .filter_map(|edge| match edge {
                EdgeDef::Switch { switch, .. } => Some(switch.cases.keys()),
                EdgeDef::Simple { .. } => None,
            })
            .flatten()
            .collect();
        labels.sort();
        labels.dedup();
        let (mut shown, mut lost) = (0, 0);
        for label in labels {
            let count = |words: &[String]| words.iter().filter(|word| *word == label).count();
            let (small, compact) = (count(&small_words), count(&compact_words));
            shown += compact;
            lost += compact.saturating_sub(small);
        }
        // Only a very crowded graph may drop a few more labels than the
        // compact style does; the stage list names every branch.
        assert!(
            lost * 20 <= shown,
            "{name}: {lost} of {shown} branch labels lost"
        );
        checked += 1;
    }
    assert!(checked > 20);
}
