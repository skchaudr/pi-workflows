use crate::render::NodeBounds;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Left,
    Right,
    Up,
    Down,
}

fn reading_key(node: &NodeBounds) -> (i64, i64, &str) {
    (node.y, node.x, node.node_id.as_str())
}

fn center_2x(node: &NodeBounds) -> (i64, i64) {
    (
        node.x.saturating_mul(2).saturating_add(node.width),
        node.y.saturating_mul(2).saturating_add(node.height),
    )
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Visibility {
    Full,
    Partial,
    Outside,
}

fn visibility(node: &NodeBounds, offset: (i64, i64), viewport: (usize, usize)) -> Visibility {
    let (right, bottom) = (offset.0 + viewport.0 as i64, offset.1 + viewport.1 as i64);
    let (node_right, node_bottom) = (node.x + node.width, node.y + node.height);
    if viewport.0 == 0 || viewport.1 == 0 {
        Visibility::Outside
    } else if node.x >= offset.0
        && node.y >= offset.1
        && node_right <= right
        && node_bottom <= bottom
    {
        Visibility::Full
    } else if node.x < right && node.y < bottom && node_right > offset.0 && node_bottom > offset.1 {
        Visibility::Partial
    } else {
        Visibility::Outside
    }
}

pub fn focus_anchor<'a>(
    nodes: &'a [NodeBounds],
    current: Option<&str>,
    offset: (i64, i64),
    viewport: (usize, usize),
) -> Option<&'a NodeBounds> {
    nodes
        .iter()
        .find(|node| {
            current == Some(node.node_id.as_str())
                && visibility(node, offset, viewport) != Visibility::Outside
        })
        .or_else(|| {
            let center = (
                2 * offset.0 + viewport.0 as i64,
                2 * offset.1 + viewport.1 as i64,
            );
            nodes.iter().min_by_key(|node| {
                let (x, y) = center_2x(node);
                (
                    visibility(node, offset, viewport),
                    x.abs_diff(center.0) + y.abs_diff(center.1),
                    reading_key(node),
                )
            })
        })
}

pub fn cycle(nodes: &[NodeBounds], current: Option<&str>, forward: bool) -> Option<String> {
    if nodes.is_empty() {
        return None;
    }

    let mut sorted: Vec<&NodeBounds> = nodes.iter().collect();
    sorted.sort_by(|a, b| reading_key(a).cmp(&reading_key(b)));

    if let Some(curr_id) = current {
        if let Some(idx) = sorted.iter().position(|n| n.node_id == curr_id) {
            let next_idx = if forward {
                (idx + 1) % sorted.len()
            } else {
                (idx + sorted.len() - 1) % sorted.len()
            };
            return Some(sorted[next_idx].node_id.clone());
        }
    }

    if forward {
        Some(sorted[0].node_id.clone())
    } else {
        Some(sorted[sorted.len() - 1].node_id.clone())
    }
}

pub fn directional_target<'a>(
    nodes: &'a [NodeBounds],
    current: Option<&str>,
    direction: Direction,
    offset: (i64, i64),
    viewport: (usize, usize),
) -> Option<&'a NodeBounds> {
    let anchor = focus_anchor(nodes, current, offset, viewport)?;
    if current == Some(anchor.node_id.as_str())
        && visibility(anchor, offset, viewport) != Visibility::Outside
    {
        return neighbour(nodes.iter(), anchor, direction);
    }
    // With no visible selection, start in the current view before panning.
    let visible = nodes
        .iter()
        .filter(|node| visibility(node, offset, viewport) == Visibility::Full);
    neighbour(visible, anchor, direction).or(Some(anchor))
}

fn neighbour<'a>(
    nodes: impl Iterator<Item = &'a NodeBounds>,
    current: &NodeBounds,
    direction: Direction,
) -> Option<&'a NodeBounds> {
    let (cx, cy) = center_2x(current);
    nodes
        .filter_map(|cand| {
            let (nx, ny) = center_2x(cand);
            let (ahead, along, across) = match direction {
                Direction::Left => (cand.x + cand.width <= current.x, cx - nx, ny.abs_diff(cy)),
                Direction::Right => (
                    current.x + current.width <= cand.x,
                    nx - cx,
                    ny.abs_diff(cy),
                ),
                Direction::Up => (cand.y + cand.height <= current.y, cy - ny, nx.abs_diff(cx)),
                Direction::Down => (
                    current.y + current.height <= cand.y,
                    ny - cy,
                    nx.abs_diff(cx),
                ),
            };
            // Terminal cells are roughly twice as tall as they are wide.
            let (forward, sideways) = match direction {
                Direction::Left | Direction::Right => (along, 2 * across),
                Direction::Up | Direction::Down => (2 * along, across),
            };
            (ahead && forward > 0 && sideways <= forward as u64)
                .then(|| (along as u64 + 2 * across, reading_key(cand), cand))
        })
        .min_by_key(|(score, order, _)| (*score, *order))
        .map(|(_, _, node)| node)
}

pub fn reveal_offset(
    node: &NodeBounds,
    offset: (i64, i64),
    viewport: (usize, usize),
) -> (i64, i64) {
    (
        reveal_axis(node.x, node.width, offset.0, viewport.0 as i64),
        reveal_axis(node.y, node.height, offset.1, viewport.1 as i64),
    )
}

fn reveal_axis(pos: i64, size: i64, offset: i64, view_size: i64) -> i64 {
    if view_size == 0 {
        return offset;
    }
    let far_edge = pos + size - view_size;
    // Use the closest offset that shows the whole node, or as much as fits.
    offset.clamp(pos.min(far_edge), pos.max(far_edge))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(id: &str, x: i64, y: i64, width: i64, height: i64) -> NodeBounds {
        NodeBounds {
            node_id: id.to_string(),
            x,
            y,
            width,
            height,
        }
    }

    fn grid_3x3() -> Vec<NodeBounds> {
        vec![
            node("tl", 0, 0, 10, 4),
            node("tc", 20, 0, 10, 4),
            node("tr", 40, 0, 10, 4),
            node("ml", 0, 10, 10, 4),
            node("mc", 20, 10, 10, 4),
            node("mr", 40, 10, 10, 4),
            node("bl", 0, 20, 10, 4),
            node("bc", 20, 20, 10, 4),
            node("br", 40, 20, 10, 4),
        ]
    }

    fn neighbour_id<'a>(
        nodes: &'a [NodeBounds],
        id: &str,
        direction: Direction,
    ) -> Option<&'a str> {
        let current = nodes.iter().find(|node| node.node_id == id).unwrap();
        neighbour(nodes.iter(), current, direction).map(|node| node.node_id.as_str())
    }

    #[test]
    fn grid_from_centre_and_corners() {
        let g = grid_3x3();

        assert_eq!(neighbour_id(&g, "mc", Direction::Left), Some("ml"));
        assert_eq!(neighbour_id(&g, "mc", Direction::Right), Some("mr"));
        assert_eq!(neighbour_id(&g, "mc", Direction::Up), Some("tc"));
        assert_eq!(neighbour_id(&g, "mc", Direction::Down), Some("bc"));

        assert_eq!(neighbour_id(&g, "tl", Direction::Left), None);
        assert_eq!(neighbour_id(&g, "tl", Direction::Up), None);
        assert_eq!(neighbour_id(&g, "tl", Direction::Right), Some("tc"));
        assert_eq!(neighbour_id(&g, "tl", Direction::Down), Some("ml"));

        assert_eq!(neighbour_id(&g, "br", Direction::Right), None);
        assert_eq!(neighbour_id(&g, "br", Direction::Down), None);
        assert_eq!(neighbour_id(&g, "br", Direction::Left), Some("bc"));
        assert_eq!(neighbour_id(&g, "br", Direction::Up), Some("mr"));
    }

    #[test]
    fn off_axis_vs_far_on_axis_scoring() {
        let origin = node("origin", 0, 10, 10, 4);
        let near_off = node("near_off", 10, 13, 10, 4); // dx=10, dy=3 -> score_2x = 20 + 2*6 = 32
        let far_on_win = node("far_on", 15, 10, 10, 4); // dx=15, dy=0 -> score_2x = 30
        let far_on_lose = node("very_far_on", 20, 10, 10, 4); // dx=20, dy=0 -> score_2x = 40

        let nodes1 = vec![origin.clone(), near_off.clone(), far_on_lose];
        assert_eq!(
            neighbour_id(&nodes1, "origin", Direction::Right),
            Some("near_off")
        );

        let nodes2 = vec![origin, near_off, far_on_win];
        assert_eq!(
            neighbour_id(&nodes2, "origin", Direction::Right),
            Some("far_on")
        );
    }

    #[test]
    fn neighbour_tie_break_order() {
        let origin = node("o", 0, 10, 10, 4);
        // Symmetric above and below: both have dx=20, dy=4 -> equal score
        let lower = node("lower", 20, 14, 10, 4);
        let upper = node("upper", 20, 6, 10, 4);
        let nodes = vec![origin.clone(), lower, upper];
        // Upper has smaller y, so it wins tie-break
        assert_eq!(neighbour_id(&nodes, "o", Direction::Right), Some("upper"));

        // Same position (y and x equal), break tie by node_id
        let b = node("b_node", 20, 10, 10, 4);
        let a = node("a_node", 20, 10, 10, 4);
        let nodes_id_tie = vec![origin, b, a];
        assert_eq!(
            neighbour_id(&nodes_id_tie, "o", Direction::Right),
            Some("a_node")
        );
    }

    #[test]
    fn cycle_forward_and_backward_with_wrap() {
        let nodes = vec![
            node("c", 20, 10, 5, 2),
            node("a", 0, 0, 5, 2),
            node("b", 10, 0, 5, 2),
            node("d", 0, 10, 5, 2),
        ];
        // Reading order: a (0,0), b (10,0), d (0,10), c (20,10)
        assert_eq!(cycle(&nodes, Some("a"), true), Some("b".to_string()));
        assert_eq!(cycle(&nodes, Some("b"), true), Some("d".to_string()));
        assert_eq!(cycle(&nodes, Some("d"), true), Some("c".to_string()));
        assert_eq!(cycle(&nodes, Some("c"), true), Some("a".to_string()));

        assert_eq!(cycle(&nodes, Some("a"), false), Some("c".to_string()));
        assert_eq!(cycle(&nodes, Some("c"), false), Some("d".to_string()));
        assert_eq!(cycle(&nodes, Some("d"), false), Some("b".to_string()));
        assert_eq!(cycle(&nodes, Some("b"), false), Some("a".to_string()));
    }

    #[test]
    fn cycle_with_unknown_or_no_current() {
        let g = grid_3x3();
        assert_eq!(cycle(&g, None, true), Some("tl".to_string()));
        assert_eq!(cycle(&g, Some("missing"), true), Some("tl".to_string()));
        assert_eq!(cycle(&g, None, false), Some("br".to_string()));
        assert_eq!(cycle(&g, Some("missing"), false), Some("br".to_string()));
    }

    #[test]
    fn empty_slice() {
        let empty: Vec<NodeBounds> = vec![];
        assert_eq!(cycle(&empty, None, true), None);
        assert_eq!(cycle(&empty, Some("a"), false), None);
        assert!(focus_anchor(&empty, None, (0, 0), (80, 24)).is_none());
    }

    #[test]
    fn arrows_ignore_almost_perpendicular_nodes_and_taller_siblings() {
        let nodes = vec![
            node("origin", 20, 20, 10, 4),
            node("taller_sibling", 0, 20, 10, 7),
            node("above_left", 18, 0, 10, 4),
            node("below", 20, 40, 10, 4),
        ];
        assert_eq!(
            neighbour_id(&nodes, "origin", Direction::Up),
            Some("above_left")
        );
        assert_eq!(
            neighbour_id(&nodes, "origin", Direction::Down),
            Some("below")
        );
        assert_eq!(
            neighbour_id(&nodes, "origin", Direction::Left),
            Some("taller_sibling")
        );
        assert_eq!(
            neighbour_id(&nodes, "taller_sibling", Direction::Down),
            Some("below")
        );
        assert_eq!(
            neighbour_id(
                &[nodes[0].clone(), nodes[2].clone()],
                "origin",
                Direction::Left
            ),
            None,
        );
    }

    #[test]
    fn focus_starts_in_the_viewport_and_ignores_old_offscreen_selection() {
        let g = grid_3x3();
        let anchor = |current| {
            focus_anchor(&g, current, (-4, 5), (58, 24)).map(|node| node.node_id.as_str())
        };
        assert_eq!(anchor(None), Some("mc"));
        assert_eq!(anchor(Some("tl")), Some("mc"));
        assert_eq!(anchor(Some("ml")), Some("ml"));
    }

    #[test]
    fn first_arrow_moves_within_view_before_panning_to_offscreen_nodes() {
        let g = grid_3x3();
        let step = |current, direction, viewport| {
            directional_target(&g, current, direction, (0, 0), viewport)
                .map(|node| node.node_id.as_str())
        };
        assert_eq!(step(None, Direction::Left, (50, 24)), Some("ml"));
        assert_eq!(step(None, Direction::Down, (50, 24)), Some("bc"));
        assert_eq!(step(Some("tl"), Direction::Left, (50, 24)), None);
        assert_eq!(step(None, Direction::Down, (50, 8)), Some("tc"));
        assert_eq!(step(Some("tc"), Direction::Down, (50, 8)), Some("mc"));
        assert_eq!(
            directional_target(&g, Some("bc"), Direction::Down, (0, 25), (50, 8))
                .map(|node| node.node_id.as_str()),
            Some("bc"),
        );
    }

    #[test]
    fn reveal_offset_moves_only_for_clipped_axes() {
        let n = node("n", 20, 15, 10, 6);
        let vp = (50, 30);
        assert_eq!(reveal_offset(&n, (0, 0), vp), (0, 0));
        assert_eq!(reveal_offset(&n, (20, 15), (10, 6)), (20, 15));
        assert_eq!(reveal_offset(&n, (25, 0), vp), (20, 0));
        assert_eq!(reveal_offset(&n, (-30, 0), vp), (-20, 0));
        assert_eq!(reveal_offset(&n, (0, 20), vp), (0, 15));
        assert_eq!(reveal_offset(&n, (0, -20), vp), (0, -9));
        assert_eq!(reveal_offset(&n, (0, 0), (0, 0)), (0, 0));
    }

    #[test]
    fn reveal_offset_preserves_the_visible_part_of_an_oversized_node() {
        let n = node("large", 20, 15, 30, 10);
        assert_eq!(reveal_offset(&n, (25, 17), (12, 6)), (25, 17));
        assert_eq!(reveal_offset(&n, (15, 22), (12, 6)), (20, 19));
    }
}
