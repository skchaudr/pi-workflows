//! The run's own order: every time a stage ran, oldest first. `n`/`N` and
//! the left/right arrows walk this list, so a loop visits its stages again.

/// One stop on the walk: a stage and which of its runs to show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stop {
    pub node_id: String,
    /// `None` for a stage that runs now and has no finished run yet.
    pub attempt_id: Option<String>,
}

/// Where the selection stands: the shown run of the stage, else the stage's
/// latest run. `None` when the stage has not run.
pub fn position(stops: &[Stop], node_id: Option<&str>, attempt_id: Option<&str>) -> Option<usize> {
    let exact = attempt_id.and_then(|id| {
        stops
            .iter()
            .position(|stop| stop.attempt_id.as_deref() == Some(id))
    });
    exact.or_else(|| {
        stops
            .iter()
            .rposition(|stop| Some(stop.node_id.as_str()) == node_id)
    })
}

/// The next or previous stop, or `None` past either end. A stage that has
/// not run starts the walk at the first stop, or the last one going back.
pub fn step(len: usize, current: Option<usize>, forward: bool) -> Option<usize> {
    match current {
        _ if len == 0 => None,
        None if forward => Some(0),
        None => Some(len - 1),
        Some(index) if forward => (index + 1 < len).then_some(index + 1),
        Some(index) => index.checked_sub(1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stops() -> Vec<Stop> {
        [("plan", "a1"), ("build", "a2"), ("plan", "a3")]
            .iter()
            .map(|(node_id, attempt_id)| Stop {
                node_id: node_id.to_string(),
                attempt_id: Some(attempt_id.to_string()),
            })
            .chain([Stop {
                node_id: "build".to_string(),
                attempt_id: None,
            }])
            .collect()
    }

    #[test]
    fn position_prefers_the_shown_run_then_the_latest_one() {
        let stops = stops();
        assert_eq!(position(&stops, Some("plan"), Some("a1")), Some(0));
        assert_eq!(position(&stops, Some("plan"), None), Some(2));
        // Running now: the stop without a finished run is the latest one.
        assert_eq!(position(&stops, Some("build"), None), Some(3));
        assert_eq!(position(&stops, Some("never-ran"), None), None);
        assert_eq!(position(&stops, None, None), None);
    }

    #[test]
    fn steps_stop_at_both_ends() {
        assert_eq!(step(0, None, true), None);
        assert_eq!(step(3, None, true), Some(0));
        assert_eq!(step(3, None, false), Some(2));
        assert_eq!(step(3, Some(0), true), Some(1));
        assert_eq!(step(3, Some(2), true), None);
        assert_eq!(step(3, Some(2), false), Some(1));
        assert_eq!(step(3, Some(0), false), None);
    }
}
