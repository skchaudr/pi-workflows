use super::controls;
use crate::state::types::RunStatus;
use crate::theme::Palette;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;

pub const PLAYBACK_SPEEDS: &[u16] = &[1, 2, 5, 10];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimelineAction {
    Start,
    Previous,
    TogglePlayback,
    Next,
    Live,
    Slower,
    Faster,
}

#[derive(Debug, Clone, Copy)]
pub struct TimelineHit {
    pub rect: Rect,
    pub action: TimelineAction,
}

#[derive(Debug, Clone, Default)]
pub struct TimelineGeometry {
    pub track: Rect,
    pub hits: Vec<TimelineHit>,
}

pub struct TimelineView<'a> {
    pub status: RunStatus,
    pub paused: bool,
    pub elapsed: &'a str,
    pub steps: usize,
    /// `-1` means before the first step.
    pub position: i64,
    /// Workflow step at the replay position (`-1` before the first) and the
    /// run's step count; the label always names the step.
    pub step: i64,
    pub step_total: usize,
    pub temporal: bool,
    pub at_latest: bool,
    pub live: bool,
    pub playing: bool,
    pub speed: u16,
    pub diagnostic: Option<&'a str>,
}

pub fn render(
    frame: &mut Frame,
    area: Rect,
    view: Option<TimelineView<'_>>,
    palette: &Palette,
) -> TimelineGeometry {
    frame.render_widget(
        Paragraph::new("").style(Style::default().fg(palette.text).bg(palette.app_bg)),
        area,
    );
    let Some(view) = view else {
        frame.render_widget(
            Paragraph::new(Line::from(Span::styled(
                super::help::FOOTER_KEYS_EMPTY,
                Style::default().fg(palette.muted),
            )))
            .style(Style::default().bg(palette.app_bg)),
            area,
        );
        return TimelineGeometry::default();
    };

    if area.height < 2 || area.width < 72 {
        render_compact(frame, area, &view, palette);
        return TimelineGeometry::default();
    }

    let rows = Layout::vertical([Constraint::Length(1), Constraint::Length(1)]).split(area);
    let status_width = if view.at_latest { 24 } else { 34 }.min(area.width.saturating_sub(24));
    let position_width = 32.min(area.width.saturating_sub(status_width));
    let top = Layout::horizontal([
        Constraint::Length(status_width),
        Constraint::Min(8),
        Constraint::Length(position_width),
    ])
    .split(rows[0]);
    render_status(frame, top[0], &view, palette);
    render_track(frame, top[1], &view, palette);
    render_position(frame, top[2], &view, palette);

    let mut specs = vec![
        (
            TimelineAction::Start,
            controls::button_label("⌂", "Home"),
            false,
        ),
        (
            TimelineAction::Previous,
            controls::button_label("◂", "Prev"),
            false,
        ),
        (
            TimelineAction::TogglePlayback,
            controls::button_label(
                if view.playing { "⏸" } else { "▶" },
                if view.playing { "Pause" } else { "Play" },
            ),
            view.playing,
        ),
        (
            TimelineAction::Next,
            controls::button_label("▸", "Next"),
            false,
        ),
    ];
    if view.status == RunStatus::Running {
        specs.push((
            TimelineAction::Live,
            controls::button_label("●", "Live"),
            view.at_latest,
        ));
    }
    // Below 100 columns the speed buttons would push the key hints off
    // screen; `{` and `}` still change speed.
    if area.width >= 100 {
        specs.extend([
            (
                TimelineAction::Slower,
                controls::button_label("−", "Slow"),
                false,
            ),
            (
                TimelineAction::Faster,
                controls::button_label("+", "Fast"),
                false,
            ),
        ]);
    }
    let button_count = specs.len();
    let mut constraints: Vec<Constraint> = specs
        .iter()
        .map(|(_, label, _)| Constraint::Length(label.chars().count() as u16 + 1))
        .collect();
    constraints.push(Constraint::Min(0));
    let bottom = Layout::horizontal(constraints).split(rows[1]);
    let mut hits = Vec::with_capacity(specs.len());
    for (index, (action, label, active)) in specs.into_iter().enumerate() {
        let slot = bottom[index];
        let hit_rect = Rect::new(slot.x, slot.y, label.chars().count() as u16, slot.height);
        frame.render_widget(
            Paragraph::new(Line::from(Span::styled(
                label,
                controls::button_style(palette, active),
            )))
            .style(Style::default().bg(palette.app_bg)),
            slot,
        );
        hits.push(TimelineHit {
            rect: hit_rect,
            action,
        });
    }
    let hint = if let Some(diagnostic) = view.diagnostic {
        Span::styled(
            format!(" {diagnostic}"),
            Style::default().fg(palette.warning),
        )
    } else {
        Span::styled(
            format!(" {}  {}x speed", super::help::FOOTER_KEYS, view.speed),
            Style::default().fg(palette.muted),
        )
    };
    frame.render_widget(
        Paragraph::new(Line::from(hint)).style(Style::default().bg(palette.app_bg)),
        bottom[button_count],
    );

    TimelineGeometry {
        track: top[1],
        hits,
    }
}

fn render_compact(frame: &mut Frame, area: Rect, view: &TimelineView<'_>, palette: &Palette) {
    let position = position_label(view);
    let diagnostic = view
        .diagnostic
        .map(|value| format!("  {value}"))
        .unwrap_or_default();
    let mut spans = status_spans(view, palette);
    spans.push(Span::raw("  "));
    spans.push(Span::styled(
        position,
        Style::default()
            .fg(position_color(view, palette))
            .add_modifier(Modifier::BOLD),
    ));
    spans.push(Span::styled(
        format!(
            "  ?: help  q: quit  [ ]: rewind / forward  {}x speed{diagnostic}",
            view.speed
        ),
        Style::default().fg(palette.muted),
    ));
    frame.render_widget(
        Paragraph::new(Line::from(spans)).style(Style::default().bg(palette.app_bg)),
        area,
    );
}

/// Run status and elapsed time. During replay the label leads with the
/// replay, so the final status does not read as the state at the cursor.
fn status_spans(view: &TimelineView<'_>, palette: &Palette) -> Vec<Span<'static>> {
    let label = status_label(view.status, view.paused);
    let elapsed = view.elapsed.to_string();
    if view.at_latest {
        return vec![
            Span::styled(
                format!(" {} {label} ", status_glyph(view.status)),
                Style::default()
                    .fg(status_color(view.status, palette))
                    .add_modifier(Modifier::BOLD),
            ),
            Span::styled(elapsed, Style::default().fg(palette.subtext)),
        ];
    }
    vec![
        Span::styled(
            " ◆ replay ",
            Style::default()
                .fg(palette.replay_focus)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled(
            format!("· run {label} {elapsed}"),
            Style::default().fg(palette.subtext),
        ),
    ]
}

fn render_status(frame: &mut Frame, area: Rect, view: &TimelineView<'_>, palette: &Palette) {
    frame.render_widget(
        Paragraph::new(Line::from(status_spans(view, palette)))
            .style(Style::default().bg(palette.app_bg)),
        area,
    );
}

fn render_track(frame: &mut Frame, area: Rect, view: &TimelineView<'_>, palette: &Palette) {
    if area.width == 0 {
        return;
    }
    let width = area.width as usize;
    let cursor = timeline_column(view.steps, view.position, view.at_latest, width);
    let mut spans = Vec::with_capacity(width);
    for column in 0..width {
        let (glyph, color) = if column == cursor {
            ("●", palette.timeline_thumb)
        } else if column < cursor {
            ("━", palette.timeline_fill)
        } else {
            ("─", palette.timeline_track)
        };
        spans.push(Span::styled(glyph, Style::default().fg(color)));
    }
    frame.render_widget(
        Paragraph::new(Line::from(spans)).style(Style::default().bg(palette.app_bg)),
        area,
    );
}

fn render_position(frame: &mut Frame, area: Rect, view: &TimelineView<'_>, palette: &Palette) {
    frame.render_widget(
        Paragraph::new(Line::from(Span::styled(
            format!(" {:>15}", position_label(view)),
            Style::default()
                .fg(position_color(view, palette))
                .add_modifier(Modifier::BOLD),
        )))
        .style(Style::default().bg(palette.app_bg)),
        area,
    );
}

pub fn timeline_column(steps: usize, position: i64, at_latest: bool, width: usize) -> usize {
    if width <= 1 || steps == 0 {
        return 0;
    }
    let completed = if at_latest {
        steps
    } else {
        (position + 1).clamp(0, steps as i64) as usize
    };
    ((completed * (width - 1)) + steps / 2) / steps
}

pub fn position_from_column(steps: usize, column: usize, width: usize) -> Option<i64> {
    if steps == 0 || width <= 1 {
        return None;
    }
    let completed = ((column.min(width - 1) * steps) + (width - 1) / 2) / (width - 1);
    if completed >= steps {
        None
    } else {
        Some(completed as i64 - 1)
    }
}

fn position_label(view: &TimelineView<'_>) -> String {
    if view.at_latest && view.live {
        return "LIVE".to_string();
    }
    let total = view.step_total;
    let step = if view.at_latest {
        format!("step {total}/{total}")
    } else if view.step < 0 {
        format!("before step 1/{total}")
    } else {
        format!("step {}/{total}", (view.step + 1).min(total as i64))
    };
    if view.temporal && !view.at_latest {
        format!(
            "{step} · event {}/{}",
            (view.position + 1).max(0),
            view.steps
        )
    } else {
        step
    }
}

fn position_color(view: &TimelineView<'_>, palette: &Palette) -> ratatui::style::Color {
    if view.at_latest && view.live {
        palette.running
    } else if !view.at_latest {
        palette.replay_focus
    } else {
        palette.text
    }
}

fn status_label(status: RunStatus, paused: bool) -> &'static str {
    if paused {
        "paused"
    } else {
        status.label()
    }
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

fn status_color(status: RunStatus, palette: &Palette) -> ratatui::style::Color {
    match status {
        RunStatus::Queued => palette.muted,
        RunStatus::Running => palette.running,
        RunStatus::Waiting | RunStatus::Paused => palette.warning,
        RunStatus::Completed => palette.success,
        RunStatus::Failed => palette.error,
        RunStatus::TimedOut => palette.timed_out,
        RunStatus::Cancelled => palette.cancelled,
        RunStatus::Ambiguous => palette.error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waiting_and_paused_have_distinct_glyphs() {
        assert_eq!(status_glyph(RunStatus::Waiting), "○");
        assert_eq!(status_glyph(RunStatus::Paused), "⏸");
        assert_eq!(super::super::status_glyph(RunStatus::Waiting), "○");
        assert_eq!(super::super::status_glyph(RunStatus::Paused), "⏸");
    }
    use ratatui::backend::TestBackend;
    use ratatui::Terminal;

    #[test]
    fn timeline_maps_before_middle_and_latest() {
        assert_eq!(timeline_column(4, -1, false, 9), 0);
        assert_eq!(timeline_column(4, 1, false, 9), 4);
        assert_eq!(timeline_column(4, 3, true, 9), 8);
        assert_eq!(position_from_column(4, 0, 9), Some(-1));
        assert_eq!(position_from_column(4, 4, 9), Some(1));
        assert_eq!(position_from_column(4, 8, 9), None);
    }

    #[test]
    fn transport_renders_separate_symbol_buttons_with_exact_hitboxes() {
        let backend = TestBackend::new(120, 2);
        let mut terminal = Terminal::new(backend).unwrap();
        let mut geometry = TimelineGeometry::default();
        terminal
            .draw(|frame| {
                geometry = render(
                    frame,
                    frame.area(),
                    Some(TimelineView {
                        status: RunStatus::Running,
                        paused: false,
                        elapsed: "1s",
                        steps: 8,
                        position: 7,
                        step: 3,
                        step_total: 4,
                        temporal: true,
                        at_latest: true,
                        live: true,
                        playing: false,
                        speed: 1,
                        diagnostic: None,
                    }),
                    &Palette::catppuccin(),
                );
            })
            .unwrap();
        let rendered: String = terminal
            .backend()
            .buffer()
            .content
            .iter()
            .map(|cell| cell.symbol())
            .collect();
        for label in [
            "[⌂ Home]",
            "[◂ Prev]",
            "[▶ Play]",
            "[▸ Next]",
            "[● Live]",
            "[− Slow]",
            "[+ Fast]",
        ] {
            assert!(
                rendered.contains(label),
                "missing {label:?} in {rendered:?}"
            );
        }
        assert_eq!(geometry.hits.len(), 7);
        for pair in geometry.hits.windows(2) {
            assert_eq!(pair[1].rect.x, pair[0].rect.right() + 1);
        }
    }

    #[test]
    fn finished_runs_do_not_render_a_live_action() {
        let backend = TestBackend::new(120, 2);
        let mut terminal = Terminal::new(backend).unwrap();
        let mut geometry = TimelineGeometry::default();
        terminal
            .draw(|frame| {
                geometry = render(
                    frame,
                    frame.area(),
                    Some(TimelineView {
                        status: RunStatus::Completed,
                        paused: false,
                        elapsed: "1s",
                        steps: 8,
                        position: 3,
                        step: 1,
                        step_total: 4,
                        temporal: true,
                        at_latest: false,
                        live: false,
                        playing: false,
                        speed: 1,
                        diagnostic: None,
                    }),
                    &Palette::catppuccin(),
                );
            })
            .unwrap();
        let rendered: String = terminal
            .backend()
            .buffer()
            .content
            .iter()
            .map(|cell| cell.symbol())
            .collect();
        assert!(!rendered.contains("[● Live]"));
        assert_eq!(geometry.hits.len(), 6);
        assert!(geometry
            .hits
            .iter()
            .all(|hit| hit.action != TimelineAction::Live));
    }

    #[test]
    fn position_label_always_names_the_step() {
        let view = |step: i64, position: i64, temporal: bool, at_latest: bool, live: bool| {
            position_label(&TimelineView {
                status: RunStatus::Completed,
                paused: false,
                elapsed: "1s",
                steps: 210,
                position,
                step,
                step_total: 18,
                temporal,
                at_latest,
                live,
                playing: false,
                speed: 1,
                diagnostic: None,
            })
        };
        assert_eq!(view(3, 40, true, false, false), "step 4/18 · event 41/210");
        assert_eq!(view(3, 0, false, false, false), "step 4/18");
        assert_eq!(
            view(-1, -1, true, false, false),
            "before step 1/18 · event 0/210"
        );
        assert_eq!(view(17, 209, true, true, false), "step 18/18");
        assert_eq!(view(17, 209, true, true, true), "LIVE");
    }
}
