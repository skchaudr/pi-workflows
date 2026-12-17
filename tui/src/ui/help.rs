use crate::theme::Palette;
use crossterm::event::{KeyCode, KeyEvent};
use ratatui::layout::Rect;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Clear, Paragraph};
use ratatui::Frame;

/// Key hints on the run screen's bottom line.
pub const FOOTER_KEYS: &str = "?: help  Esc: back  [ ]: rewind / forward  q: quit";
/// Key hints on the run list screen's bottom line.
pub const FOOTER_KEYS_EMPTY: &str =
    " Enter: open run  j/k: select  /: filter  a: active only  ,: theme  ?: help  q: quit";

pub const GROUP_ORDER: &[&str] = &[
    "Run list",
    "Run screen",
    "Stages",
    "Graph",
    "Details",
    "Replay",
    "Symbols",
    "Run control",
    "Traces and source",
    "Theme",
    "General",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Binding {
    pub group: &'static str,
    pub keys: &'static str,
    pub action: &'static str,
}

pub const BINDINGS: &[Binding] = &[
    // Run list
    Binding {
        group: "Run list",
        keys: "j / k / Up / Down",
        action: "select the next / previous run",
    },
    Binding {
        group: "Run list",
        keys: "PgUp / PgDn",
        action: "move 10 runs up / down",
    },
    Binding {
        group: "Run list",
        keys: "Home / End",
        action: "first / last run",
    },
    Binding {
        group: "Run list",
        keys: "Enter",
        action: "open the selected run",
    },
    Binding {
        group: "Run list",
        keys: "/",
        action: "filter runs (type to narrow; space = AND)",
    },
    Binding {
        group: "Run list",
        keys: "a",
        action: "toggle active-only runs",
    },
    // Run screen
    Binding {
        group: "Run screen",
        keys: "Enter",
        action: "open the selected stage's details, under the stages",
    },
    Binding {
        group: "Run screen",
        keys: "Esc",
        action: "go back one level: maximized panel, details, then the run list",
    },
    Binding {
        group: "Run screen",
        keys: "Tab / Shift+Tab",
        action: "move focus to the next / previous panel",
    },
    Binding {
        group: "Run screen",
        keys: "M",
        action: "maximize the focused panel, or restore it",
    },
    Binding {
        group: "Run screen",
        keys: "Ctrl+1 / 2 / 3",
        action: "maximize or restore the stages / graph / details",
    },
    Binding {
        group: "Run screen",
        keys: "z",
        action: "maximize or restore the graph",
    },
    Binding {
        group: "Run screen",
        keys: "n / N",
        action: "next / previous stage in the order the run took them",
    },
    Binding {
        group: "Run screen",
        keys: "/",
        action: "jump to a stage by name (Enter keeps it, Esc closes)",
    },
    Binding {
        group: "Run screen",
        keys: "t / 1 2 3 4",
        action: "next tab / Details, Trace, Conversation, Info",
    },
    Binding {
        group: "Run screen",
        keys: "r",
        action: "replay to the moment the selected stage finished",
    },
    // Stages
    Binding {
        group: "Stages",
        keys: "j / k",
        action: "select the next / previous stage in the list",
    },
    Binding {
        group: "Stages",
        keys: "Left / Right",
        action: "previous / next stage in the order the run took them",
    },
    Binding {
        group: "Stages",
        keys: "PgUp / PgDn",
        action: "move 10 stages up / down",
    },
    // Graph
    Binding {
        group: "Graph",
        keys: "arrows or hjkl",
        action: "select the nearest box that way",
    },
    Binding {
        group: "Graph",
        keys: "+ / -",
        action: "bigger / smaller boxes",
    },
    Binding {
        group: "Graph",
        keys: "0",
        action: "the biggest boxes that show the whole graph",
    },
    Binding {
        group: "Graph",
        keys: "Shift+arrows",
        action: "pan a graph that is bigger than its panel",
    },
    // Details
    Binding {
        group: "Details",
        keys: "Left / Right",
        action: "previous / next stage in the order the run took them",
    },
    Binding {
        group: "Details",
        keys: "j / k",
        action: "scroll one line (Trace and Conversation: select an item)",
    },
    Binding {
        group: "Details",
        keys: "PgUp / PgDn",
        action: "scroll 10 lines",
    },
    Binding {
        group: "Details",
        keys: "Ctrl-u / Ctrl-d",
        action: "scroll half a page",
    },
    Binding {
        group: "Details",
        keys: "Enter",
        action: "Details, Info: close the panel; Trace, Conversation: expand the item",
    },
    Binding {
        group: "Details",
        keys: "v",
        action: "cycle the trace scope (Trace tab)",
    },
    Binding {
        group: "Details",
        keys: "< / >",
        action: "previous / next page (Info tab)",
    },
    // Replay
    Binding {
        group: "Replay",
        keys: "[ / ]",
        action: "rewind / forward one step (one step run)",
    },
    Binding {
        group: "Replay",
        keys: "( / )",
        action: "one recorded event back / forward (finer than a step)",
    },
    Binding {
        group: "Replay",
        keys: "Space",
        action: "play / pause",
    },
    Binding {
        group: "Replay",
        keys: "Home / g",
        action: "move to the start",
    },
    Binding {
        group: "Replay",
        keys: "End / G / L",
        action: "jump to the latest step / rejoin live",
    },
    Binding {
        group: "Replay",
        keys: "{ / }",
        action: "slower / faster playback",
    },
    Binding {
        group: "Replay",
        keys: "f",
        action: "keep the selection on the replay position (follow)",
    },
    // Symbols
    Binding {
        group: "Symbols",
        keys: "✓  ✗",
        action: "step done / failed",
    },
    Binding {
        group: "Symbols",
        keys: "◆",
        action: "the replay position: the step the timeline points at",
    },
    Binding {
        group: "Symbols",
        keys: "◐",
        action: "running now",
    },
    Binding {
        group: "Symbols",
        keys: "·",
        action: "not reached yet at the replay position",
    },
    Binding {
        group: "Symbols",
        keys: "⊘",
        action: "never ran (the run finished without it)",
    },
    Binding {
        group: "Symbols",
        keys: "[case] → x ✓",
        action: "the branch the run took (dim: not taken)",
    },
    Binding {
        group: "Symbols",
        keys: "↺",
        action: "a loop back to an earlier step",
    },
    Binding {
        group: "Symbols",
        keys: "2×",
        action: "the stage ran twice; n / N visits each time",
    },
    Binding {
        group: "Symbols",
        keys: "┌ │ └",
        action: "alternative branches at the same depth",
    },
    // Run control
    Binding {
        group: "Run control",
        keys: "p",
        action: "pause or resume the selected run",
    },
    Binding {
        group: "Run control",
        keys: "x",
        action: "cancel the selected run (asks y/N)",
    },
    // Traces and source
    Binding {
        group: "Traces and source",
        keys: "o",
        action: "open the run's agent traces",
    },
    Binding {
        group: "Traces and source",
        keys: "e",
        action: "edit the run's workflow source in $VISUAL/$EDITOR",
    },
    Binding {
        group: "Traces and source",
        keys: "y",
        action: "copy the run id to the clipboard",
    },
    // Theme
    Binding {
        group: "Theme",
        keys: ",",
        action: "open the theme picker",
    },
    Binding {
        group: "Theme",
        keys: "Up / Down / j / k",
        action: "preview the previous / next theme (in the picker)",
    },
    Binding {
        group: "Theme",
        keys: "Enter / Esc",
        action: "apply / cancel the theme (in the picker)",
    },
    // General
    Binding {
        group: "General",
        keys: "?",
        action: "this help",
    },
    Binding {
        group: "General",
        keys: "q / Ctrl-C",
        action: "quit",
    },
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HelpOutcome {
    Continue,
    Close,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HelpState {
    pub scroll: usize,
}

impl HelpState {
    pub fn new() -> Self {
        Self { scroll: 0 }
    }

    pub fn handle_key(
        &mut self,
        key: KeyEvent,
        visible_rows: usize,
        total_rows: usize,
    ) -> HelpOutcome {
        let max_scroll = total_rows.saturating_sub(visible_rows);
        match key.code {
            KeyCode::Char('?') | KeyCode::Esc | KeyCode::Char('q') => HelpOutcome::Close,
            KeyCode::Down | KeyCode::Char('j') => {
                self.scroll = self.scroll.saturating_add(1).min(max_scroll);
                HelpOutcome::Continue
            }
            KeyCode::Up | KeyCode::Char('k') => {
                self.scroll = self.scroll.saturating_sub(1);
                HelpOutcome::Continue
            }
            KeyCode::PageDown => {
                let step = visible_rows.max(1);
                self.scroll = self.scroll.saturating_add(step).min(max_scroll);
                HelpOutcome::Continue
            }
            KeyCode::PageUp => {
                let step = visible_rows.max(1);
                self.scroll = self.scroll.saturating_sub(step);
                HelpOutcome::Continue
            }
            _ => HelpOutcome::Continue,
        }
    }
}

fn truncate_to_width(text: &str, width: usize) -> String {
    text.chars().take(width).collect()
}

fn wrap_words(text: &str, max_width: usize) -> Vec<String> {
    if max_width == 0 {
        return Vec::new();
    }
    let mut result = Vec::new();
    let mut current = String::new();

    for word in text.split_whitespace() {
        let word_len = word.chars().count();
        if current.is_empty() {
            if word_len <= max_width {
                current.push_str(word);
            } else {
                let mut chars = word.chars();
                while chars.as_str().chars().count() > max_width {
                    let chunk: String = chars.by_ref().take(max_width).collect();
                    result.push(chunk);
                }
                current = chars.collect();
            }
        } else {
            let cur_len = current.chars().count();
            if cur_len + 1 + word_len <= max_width {
                current.push(' ');
                current.push_str(word);
            } else {
                result.push(current);
                current = String::new();
                if word_len <= max_width {
                    current.push_str(word);
                } else {
                    let mut chars = word.chars();
                    while chars.as_str().chars().count() > max_width {
                        let chunk: String = chars.by_ref().take(max_width).collect();
                        result.push(chunk);
                    }
                    current = chars.collect();
                }
            }
        }
    }

    if !current.is_empty() {
        result.push(current);
    }
    if result.is_empty() {
        result.push(String::new());
    }
    result
}

pub fn lines(width: usize) -> Vec<String> {
    if width == 0 {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut current_group: Option<&str> = None;

    for binding in BINDINGS {
        if current_group != Some(binding.group) {
            if current_group.is_some() {
                out.push(String::new());
            }
            current_group = Some(binding.group);
            out.push(truncate_to_width(binding.group, width));
        }

        if width >= 44 {
            let key_col = 20usize;
            let prefix = format!("  {:<width$}", binding.keys, width = key_col - 2);
            let prefix_len = prefix.chars().count();
            if prefix_len < width {
                let avail = width - prefix_len;
                let wrapped = wrap_words(binding.action, avail);
                for (i, part) in wrapped.into_iter().enumerate() {
                    if i == 0 {
                        out.push(truncate_to_width(&format!("{prefix}{part}"), width));
                    } else {
                        let indent = " ".repeat(prefix_len);
                        out.push(truncate_to_width(&format!("{indent}{part}"), width));
                    }
                }
            } else {
                out.push(truncate_to_width(&prefix, width));
            }
        } else {
            let combined = format!("  {} - {}", binding.keys, binding.action);
            let sub_avail = width.saturating_sub(2);
            if sub_avail == 0 {
                out.push(truncate_to_width(&combined, width));
            } else {
                let body = format!("{} - {}", binding.keys, binding.action);
                for part in wrap_words(&body, sub_avail) {
                    out.push(truncate_to_width(&format!("  {part}"), width));
                }
            }
        }
    }

    out
}

pub fn popup_rect(area: Rect) -> Rect {
    let available_width = area.width.saturating_sub(4);
    let width = if available_width < 24 {
        area.width
    } else {
        available_width.min(72)
    };
    let available_height = area.height.saturating_sub(2);
    let height = if available_height < 10 {
        area.height
    } else {
        available_height.min(32)
    };
    Rect::new(
        area.x + area.width.saturating_sub(width) / 2,
        area.y + area.height.saturating_sub(height) / 2,
        width,
        height,
    )
}

pub fn render(frame: &mut Frame, area: Rect, state: &HelpState, palette: &Palette) {
    let popup = popup_rect(area);
    frame.render_widget(Clear, popup);

    let block = Block::default()
        .borders(Borders::ALL)
        .title(" Help (? / Esc / q to close) ")
        .style(Style::default().fg(palette.text).bg(palette.panel_bg))
        .border_style(Style::default().fg(palette.border_focused));
    let inner = block.inner(popup);
    frame.render_widget(block, popup);

    if inner.width == 0 || inner.height == 0 {
        return;
    }

    let formatted = lines(inner.width as usize);
    let total_rows = formatted.len();
    let visible_rows = inner.height as usize;
    let max_scroll = total_rows.saturating_sub(visible_rows);
    let scroll = state.scroll.min(max_scroll);

    let styled_lines: Vec<Line> = formatted
        .into_iter()
        .skip(scroll)
        .take(visible_rows)
        .map(|line| {
            let is_heading = GROUP_ORDER.contains(&line.as_str());
            if is_heading {
                Line::from(Span::styled(
                    line,
                    Style::default()
                        .fg(palette.accent)
                        .add_modifier(Modifier::BOLD),
                ))
            } else {
                Line::from(Span::styled(line, Style::default().fg(palette.text)))
            }
        })
        .collect();

    frame.render_widget(
        Paragraph::new(styled_lines).style(Style::default().bg(palette.panel_bg)),
        inner,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crossterm::event::KeyModifiers;
    use std::collections::HashSet;

    #[test]
    fn no_duplicate_group_and_keys_pairs() {
        let mut seen = HashSet::new();
        for b in BINDINGS {
            assert!(
                seen.insert((b.group, b.keys)),
                "duplicate (group, keys) pair: ({}, {})",
                b.group,
                b.keys
            );
        }
    }

    #[test]
    fn groups_match_required_order_and_are_non_empty() {
        let mut observed_groups: Vec<&str> = Vec::new();
        for b in BINDINGS {
            if observed_groups.last().copied() != Some(b.group) {
                observed_groups.push(b.group);
            }
        }
        assert_eq!(observed_groups, GROUP_ORDER);
        for group in GROUP_ORDER {
            assert!(
                BINDINGS.iter().any(|b| b.group == *group),
                "group {group} has no rows"
            );
        }
    }

    #[test]
    fn every_new_binding_is_present() {
        let expected = [
            ("Run list", "Enter", "open the selected run"),
            ("Run list", "/", "filter runs (type to narrow; space = AND)"),
            (
                "Run screen",
                "Enter",
                "open the selected stage's details, under the stages",
            ),
            (
                "Run screen",
                "M",
                "maximize the focused panel, or restore it",
            ),
            (
                "Run screen",
                "n / N",
                "next / previous stage in the order the run took them",
            ),
            ("Details", "Ctrl-u / Ctrl-d", "scroll half a page"),
            ("Run control", "p", "pause or resume the selected run"),
            ("Run control", "x", "cancel the selected run (asks y/N)"),
            ("Traces and source", "o", "open the run's agent traces"),
            ("Traces and source", "y", "copy the run id to the clipboard"),
            ("General", "?", "this help"),
        ];

        for (group, keys, action) in expected {
            assert!(
                BINDINGS
                    .iter()
                    .any(|b| b.group == group && b.keys == keys && b.action == action),
                "missing expected binding: ({group}, {keys}, {action})"
            );
        }
    }

    #[test]
    fn lines_never_exceed_width() {
        for width in [1, 5, 12, 20, 35, 44, 60, 80] {
            let rendered = lines(width);
            assert!(!rendered.is_empty());
            for line in &rendered {
                assert!(
                    line.chars().count() <= width,
                    "line {:?} ({} chars) exceeds width {}",
                    line,
                    line.chars().count(),
                    width
                );
            }
        }
        assert!(lines(0).is_empty());
    }

    #[test]
    fn scrolling_clamps_at_both_ends() {
        let mut state = HelpState::new();
        let visible = 10;
        let total = 25;

        assert_eq!(
            state.handle_key(
                KeyEvent::new(KeyCode::Up, KeyModifiers::NONE),
                visible,
                total
            ),
            HelpOutcome::Continue
        );
        assert_eq!(state.scroll, 0);

        assert_eq!(
            state.handle_key(
                KeyEvent::new(KeyCode::Char('k'), KeyModifiers::NONE),
                visible,
                total
            ),
            HelpOutcome::Continue
        );
        assert_eq!(state.scroll, 0);

        assert_eq!(
            state.handle_key(
                KeyEvent::new(KeyCode::Down, KeyModifiers::NONE),
                visible,
                total
            ),
            HelpOutcome::Continue
        );
        assert_eq!(state.scroll, 1);

        assert_eq!(
            state.handle_key(
                KeyEvent::new(KeyCode::PageDown, KeyModifiers::NONE),
                visible,
                total
            ),
            HelpOutcome::Continue
        );
        assert_eq!(state.scroll, 11);

        assert_eq!(
            state.handle_key(
                KeyEvent::new(KeyCode::PageDown, KeyModifiers::NONE),
                visible,
                total
            ),
            HelpOutcome::Continue
        );
        assert_eq!(state.scroll, 15);

        assert_eq!(
            state.handle_key(
                KeyEvent::new(KeyCode::Char('j'), KeyModifiers::NONE),
                visible,
                total
            ),
            HelpOutcome::Continue
        );
        assert_eq!(state.scroll, 15);

        assert_eq!(
            state.handle_key(
                KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE),
                visible,
                total
            ),
            HelpOutcome::Continue
        );
        assert_eq!(state.scroll, 5);

        assert_eq!(
            state.handle_key(
                KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE),
                visible,
                total
            ),
            HelpOutcome::Continue
        );
        assert_eq!(state.scroll, 0);
    }

    #[test]
    fn close_keys_return_close() {
        let mut state = HelpState::new();
        for code in [KeyCode::Char('?'), KeyCode::Esc, KeyCode::Char('q')] {
            assert_eq!(
                state.handle_key(KeyEvent::new(code, KeyModifiers::NONE), 10, 30),
                HelpOutcome::Close
            );
        }
    }

    #[test]
    fn footer_constants_match_exact_text() {
        assert_eq!(
            FOOTER_KEYS,
            "?: help  Esc: back  [ ]: rewind / forward  q: quit"
        );
        assert_eq!(
            FOOTER_KEYS_EMPTY,
            " Enter: open run  j/k: select  /: filter  a: active only  ,: theme  ?: help  q: quit"
        );
    }
}
