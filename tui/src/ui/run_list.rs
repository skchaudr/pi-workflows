//! The run list screen: every run, full width, one row each.
//!
//! The screen is a bordered block with a header row and one row per run.
//! Columns drop on narrow areas: run id first, then "ago", then started.

use super::RunSummary;
use crate::format::{format_duration, parse_timestamp_ms, sanitize_text};
use crate::state::types::RunStatus;
use crate::theme::Palette;
use chrono::{Local, TimeZone};
use ratatui::layout::Rect;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Paragraph};
use ratatui::Frame;
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

/// Width of the `▶ ` selection marker.
const MARKER_WIDTH: usize = 2;
/// Width of a local start time such as `Dec 16 03:06`.
const STARTED_WIDTH: usize = 12;
/// The workflow column needs at least this much room before a column drops.
const MIN_WORKFLOW_WIDTH: usize = 8;
/// Shown in place of the rows when there are no runs.
const EMPTY_MESSAGE: &str = "No runs yet. Start a workflow, then it appears here.";

/// Styled text pieces that make up one cell or one row.
type Parts = Vec<(String, Style)>;

/// One run, formatted for display.
struct RowCells {
    status: Parts,
    name: Parts,
    started: String,
    ago: String,
    duration: String,
    run_id: String,
}

/// Which optional columns fit.
#[derive(Clone, Copy)]
struct Layout {
    started: bool,
    ago: bool,
    run_id: bool,
}

/// Draw `runs` (already filtered, newest first) into `area`, with a header
/// row and the row at `selected` highlighted. `scroll` is the first visible
/// run; it is adjusted so `selected` stays visible. `now_ms` is the wall
/// clock used for running durations and "ago" times. `title` is the block
/// title, for example "Runs (46)" or the filter state.
#[allow(clippy::too_many_arguments)]
pub fn render(
    frame: &mut Frame,
    area: Rect,
    runs: &[&RunSummary],
    selected: usize,
    scroll: &mut usize,
    now_ms: i64,
    title: &str,
    palette: &Palette,
) {
    let area = area.intersection(frame.area());
    if area.width == 0 || area.height == 0 {
        return;
    }
    let base = Style::default().fg(palette.text).bg(palette.panel_bg);
    let title_style = Style::default()
        .fg(palette.text)
        .add_modifier(Modifier::BOLD);
    let block = Block::bordered()
        .border_style(Style::default().fg(palette.border_focused))
        .style(base)
        .title(Line::styled(
            format!(" {} ", sanitize_text(title).trim()),
            title_style,
        ));
    let inner = block.inner(area);
    frame.render_widget(block, area);
    if inner.width == 0 || inner.height == 0 {
        return;
    }

    let visible = usize::from(inner.height).saturating_sub(1);
    adjust_scroll(scroll, selected, runs.len(), visible);
    let width = usize::from(inner.width);
    let muted = Style::default().fg(palette.muted);

    let cells: Vec<RowCells> = runs
        .iter()
        .skip(*scroll)
        .take(visible)
        .map(|run| row_cells(run, now_ms, palette))
        .collect();
    let status_width = cells
        .iter()
        .map(|c| parts_width(&c.status))
        .max()
        .unwrap_or(0)
        .max("status".width());
    let ago_width = cells.iter().map(|c| c.ago.width()).max().unwrap_or(0);
    let duration_width = cells
        .iter()
        .map(|c| c.duration.width())
        .max()
        .unwrap_or(0)
        .max("duration".width());
    let id_width = cells
        .iter()
        .map(|c| c.run_id.width())
        .max()
        .unwrap_or(0)
        .max("run id".width());
    let widths = Widths {
        status: status_width,
        ago: ago_width,
        duration: duration_width,
        run_id: id_width,
    };
    let (mut layout, workflow_width) = choose_layout(width, &widths);
    layout.ago &= widths.ago > 0;

    // Header row.
    let header_style = muted.add_modifier(Modifier::BOLD);
    let header = |text: &str| -> Parts { vec![(text.to_string(), header_style)] };
    let mut segments: Vec<Parts> = vec![
        vec![("  ".to_string(), header_style)],
        cell(header("status"), widths.status, false),
        gap(),
        cell(header("workflow"), workflow_width, false),
    ];
    if layout.started {
        segments.push(gap());
        let started_total = STARTED_WIDTH + if layout.ago { 1 + widths.ago } else { 0 };
        segments.push(cell(header("started"), started_total, false));
    }
    segments.push(gap());
    segments.push(cell(header("duration"), widths.duration, true));
    if layout.run_id {
        segments.push(gap());
        segments.push(cell(header("run id"), widths.run_id, false));
    }
    draw_row(frame, inner, 0, segments, Style::default(), width);

    if runs.is_empty() {
        if inner.height >= 2 {
            let parts = vec![(EMPTY_MESSAGE.to_string(), muted)];
            draw_row(frame, inner, 1, vec![parts], Style::default(), width);
        }
        return;
    }

    let selected_style = Style::default()
        .bg(palette.selection_bg)
        .add_modifier(Modifier::BOLD);
    for (offset, row) in cells.into_iter().enumerate() {
        let index = *scroll + offset;
        let is_selected = index == selected;
        let marker = if is_selected { "▶ " } else { "  " };
        let marker_style = Style::default().fg(palette.accent);
        let mut segments: Vec<Parts> = vec![
            vec![(marker.to_string(), marker_style)],
            cell(row.status, widths.status, false),
            gap(),
            cell(row.name, workflow_width, false),
        ];
        if layout.started {
            segments.push(gap());
            let mut parts: Parts = vec![(pad_text(&row.started, STARTED_WIDTH), plain(palette))];
            if layout.ago {
                parts.push((" ".to_string(), plain(palette)));
                let ago = cell(vec![(row.ago.clone(), muted)], widths.ago, false);
                parts.extend(ago);
            }
            segments.push(parts);
        }
        segments.push(gap());
        segments.push(cell(
            vec![(row.duration, plain(palette))],
            widths.duration,
            true,
        ));
        if layout.run_id {
            segments.push(gap());
            segments.push(cell(vec![(row.run_id, muted)], widths.run_id, false));
        }
        let style = if is_selected {
            selected_style
        } else {
            Style::default()
        };
        draw_row(frame, inner, 1 + offset, segments, style, width);
    }
}

/// The index into `runs` of the row drawn at terminal row `y`, for mouse
/// clicks, given the same `area` and `scroll` passed to `render`.
pub fn row_at(area: Rect, scroll: usize, run_count: usize, y: u16) -> Option<usize> {
    let inner = Block::bordered().inner(area);
    if inner.width == 0 || inner.height < 2 {
        return None;
    }
    let first_row = inner.y.saturating_add(1);
    if y < first_row || y >= inner.bottom() {
        return None;
    }
    let index = scroll.saturating_add(usize::from(y - first_row));
    (index < run_count).then_some(index)
}

struct Widths {
    status: usize,
    ago: usize,
    duration: usize,
    run_id: usize,
}

/// Pick the widest column set that leaves the workflow column enough room.
fn choose_layout(width: usize, widths: &Widths) -> (Layout, usize) {
    let candidates = [
        Layout {
            started: true,
            ago: true,
            run_id: true,
        },
        Layout {
            started: true,
            ago: true,
            run_id: false,
        },
        Layout {
            started: true,
            ago: false,
            run_id: false,
        },
        Layout {
            started: false,
            ago: false,
            run_id: false,
        },
    ];
    let mut last = (candidates[3], 0);
    for layout in candidates {
        // Marker, status, gap, [workflow], then a gap and a width per later column.
        let mut fixed = MARKER_WIDTH + widths.status + 1 + 1 + widths.duration;
        if layout.started {
            fixed += 1 + STARTED_WIDTH;
        }
        if layout.ago && widths.ago > 0 {
            fixed += 1 + widths.ago;
        }
        if layout.run_id {
            fixed += 1 + widths.run_id;
        }
        let workflow = width.saturating_sub(fixed);
        last = (layout, workflow);
        if workflow >= MIN_WORKFLOW_WIDTH {
            return (layout, workflow);
        }
    }
    last
}

fn adjust_scroll(scroll: &mut usize, selected: usize, count: usize, visible: usize) {
    if count == 0 {
        *scroll = 0;
        return;
    }
    let selected = selected.min(count - 1);
    if visible > 0 {
        *scroll = (*scroll).min(count.saturating_sub(visible));
    }
    if selected < *scroll {
        *scroll = selected;
    } else if visible > 0 && selected >= *scroll + visible {
        *scroll = selected + 1 - visible;
    }
}

fn row_cells(run: &RunSummary, now_ms: i64, palette: &Palette) -> RowCells {
    let status = run.display.status;
    let mut status_parts: Parts = vec![(
        format!("{} {}", super::status_glyph(status), status_word(status)),
        super::status_style(status, palette),
    )];
    if run.possibly_interrupted {
        status_parts.push((" ?".to_string(), Style::default().fg(palette.timed_out)));
    }

    let workflow = sanitize_text(&run.workflow_name);
    let name = match run.run_title.as_deref() {
        Some(title) => vec![
            (sanitize_text(title), plain(palette)),
            (format!(" {workflow}"), Style::default().fg(palette.muted)),
        ],
        None => vec![(workflow, plain(palette))],
    };

    let start = parse_timestamp_ms(&run.started_at);
    let end = super::display_end_ms(status, run.finished_at.as_deref(), now_ms);
    let duration = start
        .map(|start| format_duration((end - start).max(0)))
        .unwrap_or_else(|| "-".to_string());
    let started = start.map(local_time).unwrap_or_else(|| "-".to_string());
    let ago = start
        .map(|start| ago_text((now_ms - start).max(0) / 1_000))
        .unwrap_or_default();
    let run_id = sanitize_text(run.run_id.rsplit('-').next().unwrap_or(&run.run_id));

    RowCells {
        status: status_parts,
        name,
        started,
        ago,
        duration,
        run_id,
    }
}

fn status_word(status: RunStatus) -> &'static str {
    match status {
        RunStatus::Completed => "completed",
        RunStatus::Running => "running",
        RunStatus::Failed => "failed",
        RunStatus::Cancelled => "cancelled",
        RunStatus::Waiting => "waiting",
        RunStatus::Paused => "paused",
        RunStatus::Queued => "queued",
        RunStatus::TimedOut => "timed out",
        RunStatus::Ambiguous => "unknown",
    }
}

/// Local time such as `Dec 16 03:06`.
fn local_time(ms: i64) -> String {
    match Local.timestamp_millis_opt(ms).single() {
        Some(time) => time.format("%b %d %H:%M").to_string(),
        None => "-".to_string(),
    }
}

/// Elapsed time such as `· 2h ago`, in units s, m, h or d.
fn ago_text(seconds: i64) -> String {
    let (value, unit) = if seconds < 60 {
        (seconds, 's')
    } else if seconds < 3_600 {
        (seconds / 60, 'm')
    } else if seconds < 86_400 {
        (seconds / 3_600, 'h')
    } else {
        (seconds / 86_400, 'd')
    };
    format!("· {value}{unit} ago")
}

fn plain(palette: &Palette) -> Style {
    Style::default().fg(palette.text)
}

fn gap() -> Parts {
    vec![(" ".to_string(), Style::default())]
}

fn parts_width(parts: &Parts) -> usize {
    parts.iter().map(|(text, _)| text.width()).sum()
}

fn pad_text(text: &str, width: usize) -> String {
    let used = text.width();
    if used >= width {
        text.to_string()
    } else {
        format!("{text}{}", " ".repeat(width - used))
    }
}

/// Cut `parts` to `width` columns. With `ellipsis`, the cut ends in `…`.
fn truncate(parts: Parts, width: usize, ellipsis: bool) -> Parts {
    if parts_width(&parts) <= width {
        return parts;
    }
    let budget = if ellipsis {
        width.saturating_sub(1)
    } else {
        width
    };
    let mut out: Parts = Vec::new();
    let mut used = 0;
    let mut last_style = Style::default();
    'outer: for (text, style) in parts {
        last_style = style;
        let mut kept = String::new();
        for ch in text.chars() {
            let char_width = ch.width().unwrap_or(0);
            if used + char_width > budget {
                if !kept.is_empty() {
                    out.push((kept, style));
                }
                break 'outer;
            }
            kept.push(ch);
            used += char_width;
        }
        if !kept.is_empty() {
            out.push((kept, style));
        }
    }
    if ellipsis && width > 0 {
        out.push(("…".to_string(), last_style));
    }
    out
}

/// Fit `parts` to exactly `width` columns, with `…` on a cut and spaces to pad.
fn cell(parts: Parts, width: usize, align_right: bool) -> Parts {
    let mut parts = truncate(parts, width, true);
    let used = parts_width(&parts);
    if used < width {
        let spaces = (" ".repeat(width - used), Style::default());
        if align_right {
            parts.insert(0, spaces);
        } else {
            parts.push(spaces);
        }
    }
    parts
}

/// Draw one row of `inner` (row 0 is the header line) and fill it with `style`.
fn draw_row(
    frame: &mut Frame,
    inner: Rect,
    row: usize,
    segments: Vec<Parts>,
    style: Style,
    width: usize,
) {
    let Ok(offset) = u16::try_from(row) else {
        return;
    };
    if offset >= inner.height {
        return;
    }
    let rect = Rect::new(inner.x, inner.y + offset, inner.width, 1);
    let parts = truncate(segments.into_iter().flatten().collect(), width, false);
    let spans: Vec<Span> = parts
        .into_iter()
        .map(|(text, style)| Span::styled(text, style))
        .collect();
    frame.render_widget(Paragraph::new(Line::from(spans)).style(style), rect);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::types::WorkflowDisplay;
    use ratatui::backend::TestBackend;
    use ratatui::buffer::Buffer;
    use ratatui::Terminal;

    const T0: &str = "2026-12-16T03:06:00Z";

    fn ms(text: &str) -> i64 {
        parse_timestamp_ms(text).expect("valid timestamp")
    }

    fn now() -> i64 {
        ms("2026-12-16T05:06:00Z")
    }

    fn run(
        id: &str,
        status: RunStatus,
        started: &str,
        finished: Option<&str>,
        title: Option<&str>,
    ) -> RunSummary {
        RunSummary {
            run_id: id.to_string(),
            workflow_name: "build-check".to_string(),
            run_title: title.map(str::to_string),
            display: WorkflowDisplay {
                status,
                activity: None,
                controls: vec![],
                reason: None,
                reason_content: None,
            },
            started_at: started.to_string(),
            finished_at: finished.map(str::to_string),
            live: false,
            possibly_interrupted: false,
        }
    }

    fn three_runs() -> Vec<RunSummary> {
        vec![
            run(
                "run-20261216-e80ed338",
                RunStatus::Completed,
                T0,
                Some("2026-12-16T03:08:05Z"),
                Some("Fix login"),
            ),
            run(
                "run-20261216-aaaa1111",
                RunStatus::Failed,
                "2026-12-16T04:00:00Z",
                Some("2026-12-16T04:00:45Z"),
                None,
            ),
            run(
                "run-20261216-bbbb2222",
                RunStatus::Running,
                "2026-12-16T05:00:00Z",
                None,
                None,
            ),
        ]
    }

    fn many_runs(count: usize) -> Vec<RunSummary> {
        (0..count)
            .map(|i| {
                run(
                    &format!("wf-{i:08x}"),
                    RunStatus::Completed,
                    T0,
                    Some("2026-12-16T03:07:00Z"),
                    None,
                )
            })
            .collect()
    }

    fn draw(
        width: u16,
        height: u16,
        area: Rect,
        runs: &[RunSummary],
        selected: usize,
        scroll: &mut usize,
    ) -> Buffer {
        let palette = Palette::catppuccin();
        let refs: Vec<&RunSummary> = runs.iter().collect();
        let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("terminal");
        terminal
            .draw(|frame| {
                render(
                    frame,
                    area,
                    &refs,
                    selected,
                    scroll,
                    now(),
                    "Runs (3)",
                    &palette,
                );
            })
            .expect("draw");
        terminal.backend().buffer().clone()
    }

    fn line(buffer: &Buffer, y: u16) -> String {
        (0..buffer.area.width)
            .map(|x| buffer[(x, y)].symbol().to_string())
            .collect()
    }

    fn full(buffer: &Buffer) -> String {
        (0..buffer.area.height)
            .map(|y| line(buffer, y))
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn find_row(buffer: &Buffer, needle: &str) -> Option<u16> {
        (0..buffer.area.height).find(|&y| line(buffer, y).contains(needle))
    }

    #[test]
    fn wide_area_shows_header_rows_words_and_durations() {
        let runs = three_runs();
        let mut scroll = 0;
        let buffer = draw(160, 12, Rect::new(0, 0, 160, 12), &runs, 1, &mut scroll);
        let header = line(&buffer, 1);
        for label in ["status", "workflow", "started", "duration", "run id"] {
            assert!(header.contains(label), "header misses {label}: {header}");
        }
        assert!(line(&buffer, 0).contains("Runs (3)"));
        let done = find_row(&buffer, "e80ed338").expect("done row");
        let failed = find_row(&buffer, "aaaa1111").expect("failed row");
        let running = find_row(&buffer, "bbbb2222").expect("running row");
        assert_eq!((done, failed, running), (2, 3, 4));
        let done_text = line(&buffer, done);
        assert!(done_text.contains("✓ completed"), "{done_text}");
        assert!(done_text.contains("Fix login"), "{done_text}");
        assert!(done_text.contains("build-check"), "{done_text}");
        assert!(done_text.contains("2m05s"), "{done_text}");
        assert!(done_text.contains("· 2h ago"), "{done_text}");
        let expected_start = Local
            .timestamp_millis_opt(ms(T0))
            .single()
            .expect("local time")
            .format("%b %d %H:%M")
            .to_string();
        assert!(done_text.contains(&expected_start), "{done_text}");
        let failed_text = line(&buffer, failed);
        assert!(failed_text.contains("✗ failed"), "{failed_text}");
        assert!(failed_text.contains("45s"), "{failed_text}");
        let running_text = line(&buffer, running);
        assert!(running_text.contains("◐ running"), "{running_text}");
        assert!(running_text.contains("6m00s"), "{running_text}");

        let palette = Palette::catppuccin();
        assert!(line(&buffer, failed).contains("▶ "));
        for x in 1..159 {
            assert_eq!(buffer[(x, failed)].bg, palette.selection_bg, "x={x}");
            assert_ne!(buffer[(x, done)].bg, palette.selection_bg, "x={x}");
        }
        assert!(!line(&buffer, done).contains('▶'));
        assert!(!line(&buffer, running).contains('▶'));
    }

    #[test]
    fn interrupted_run_gets_a_question_mark_in_timed_out_colour() {
        let mut runs = three_runs();
        runs[2].possibly_interrupted = true;
        let mut scroll = 0;
        let buffer = draw(120, 8, Rect::new(0, 0, 120, 8), &runs, 0, &mut scroll);
        let y = find_row(&buffer, "bbbb2222").expect("row");
        let text = line(&buffer, y);
        let x = text.find("running ?").expect("marker") + "running ".len();
        let column = text[..x].chars().count() as u16;
        assert_eq!(buffer[(column, y)].fg, Palette::catppuccin().timed_out);
    }

    #[test]
    fn selected_row_scrolls_into_view() {
        let runs = many_runs(20);
        let mut scroll = 0;
        let buffer = draw(160, 6, Rect::new(0, 0, 160, 6), &runs, 15, &mut scroll);
        assert_eq!(scroll, 13);
        let y = find_row(&buffer, "0000000f").expect("selected row visible");
        assert!(line(&buffer, y).contains('▶'));
        // Moving back up scrolls up again.
        let buffer = draw(160, 6, Rect::new(0, 0, 160, 6), &runs, 2, &mut scroll);
        assert_eq!(scroll, 2);
        assert!(find_row(&buffer, "00000002").is_some());
    }

    #[test]
    fn narrow_area_drops_run_id_and_ago_and_fits() {
        let runs = three_runs();
        let mut scroll = 0;
        let buffer = draw(50, 10, Rect::new(0, 0, 50, 10), &runs, 0, &mut scroll);
        let text = full(&buffer);
        assert!(!text.contains("e80ed338"), "{text}");
        assert!(!text.contains("run id"), "{text}");
        assert!(!text.contains("ago"), "{text}");
        assert!(text.contains("started"), "{text}");
        assert!(text.contains("duration"), "{text}");
        for y in 0..10 {
            let row = line(&buffer, y);
            assert!(row.width() <= 50, "row {y} is {} wide", row.width());
        }
        // Every drawn row keeps its right border, so nothing overflowed.
        for y in 1..5 {
            assert_eq!(buffer[(49, y)].symbol(), "│", "row {y}");
        }
    }

    #[test]
    fn long_names_are_cut_with_an_ellipsis() {
        let mut runs = three_runs();
        runs[0].run_title = Some("An extremely long run title that cannot possibly fit".into());
        let mut scroll = 0;
        let buffer = draw(70, 8, Rect::new(0, 0, 70, 8), &runs, 0, &mut scroll);
        let text = line(&buffer, 2);
        assert!(text.contains('…'), "{text}");
        assert_eq!(buffer[(69, 2)].symbol(), "│");
    }

    #[test]
    fn tiny_areas_do_not_panic() {
        let runs = three_runs();
        let mut scroll = 0;
        draw(0, 0, Rect::new(0, 0, 0, 0), &runs, 0, &mut scroll);
        draw(10, 3, Rect::new(0, 0, 10, 3), &runs, 2, &mut scroll);
        for width in 0..30 {
            for height in 0..9 {
                for selected in [0, 2, 9] {
                    let mut scroll = 5;
                    draw(
                        width,
                        height,
                        Rect::new(0, 0, width, height),
                        &runs,
                        selected,
                        &mut scroll,
                    );
                    draw(
                        width,
                        height,
                        Rect::new(0, 0, width, height),
                        &[],
                        0,
                        &mut scroll,
                    );
                }
            }
        }
        // An area larger than the frame is clamped, not drawn out of bounds.
        draw(20, 5, Rect::new(3, 1, 200, 90), &runs, 0, &mut scroll);
    }

    #[test]
    fn row_at_matches_the_drawn_rows() {
        let runs = many_runs(20);
        let area = Rect::new(2, 1, 100, 9);
        let mut scroll = 3;
        let buffer = draw(110, 12, area, &runs, 5, &mut scroll);
        assert_eq!(scroll, 3);
        for y in 0..12 {
            match row_at(area, scroll, runs.len(), y) {
                Some(index) => {
                    let id = format!("{index:08x}");
                    assert!(line(&buffer, y).contains(&id), "y={y} index={index}");
                }
                None => {
                    let text = line(&buffer, y);
                    let is_run_row = (0..20).any(|i| text.contains(&format!("{i:08x}")));
                    assert!(!is_run_row, "y={y} drew a run but row_at gave None: {text}");
                }
            }
        }
        // Top border, header, bottom border and out-of-area rows are None.
        assert_eq!(row_at(area, scroll, runs.len(), 1), None);
        assert_eq!(row_at(area, scroll, runs.len(), 2), None);
        assert_eq!(row_at(area, scroll, runs.len(), 9), None);
        assert_eq!(row_at(area, scroll, runs.len(), 0), None);
        assert_eq!(row_at(area, scroll, runs.len(), 10), None);
        assert_eq!(row_at(area, scroll, runs.len(), 3), Some(3));
        assert_eq!(row_at(area, scroll, runs.len(), 8), Some(8));
    }

    #[test]
    fn row_at_stops_at_the_last_run() {
        let area = Rect::new(0, 0, 80, 10);
        assert_eq!(row_at(area, 0, 2, 2), Some(0));
        assert_eq!(row_at(area, 0, 2, 3), Some(1));
        assert_eq!(row_at(area, 0, 2, 4), None);
        assert_eq!(row_at(Rect::new(0, 0, 0, 0), 0, 5, 0), None);
        assert_eq!(row_at(Rect::new(0, 0, 10, 3), 0, 5, 1), None);
        assert_eq!(row_at(Rect::new(0, 0, 2, 10), 0, 5, 3), None);
    }

    #[test]
    fn empty_list_shows_the_message() {
        let mut scroll = 4;
        let buffer = draw(80, 6, Rect::new(0, 0, 80, 6), &[], 0, &mut scroll);
        assert_eq!(scroll, 0);
        assert!(line(&buffer, 1).contains("status"));
        assert!(line(&buffer, 2).contains(EMPTY_MESSAGE));
        assert_eq!(
            buffer[(2, 2)].fg,
            Palette::catppuccin().muted,
            "message is muted"
        );
    }

    #[test]
    fn ago_units() {
        assert_eq!(ago_text(5), "· 5s ago");
        assert_eq!(ago_text(120), "· 2m ago");
        assert_eq!(ago_text(7_200), "· 2h ago");
        assert_eq!(ago_text(3 * 86_400), "· 3d ago");
    }
}
