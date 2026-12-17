//! The step details column of the run screen: one step's status, timing,
//! routing and content (output, error, prompt, definition) as styled lines.

use super::rich_text::{markdown_lines, value_lines};
use crate::format::sanitize_text;
use crate::theme::Palette;
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use serde_json::Value;
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Neutral,
    Running,
    Success,
    Warning,
    Error,
}

impl Level {
    pub fn color(self, palette: &Palette) -> Color {
        match self {
            Level::Neutral => palette.subtext,
            Level::Running => palette.running,
            Level::Success => palette.success,
            Level::Warning => palette.warning,
            Level::Error => palette.error,
        }
    }
}

/// How a section body is drawn.
#[derive(Debug, Clone, PartialEq)]
pub enum SectionBody {
    /// Free text, rendered as markdown (prompts, errors, agent replies).
    Markdown(String),
    /// A structured value (step output), rendered with `rich_text::value_lines`.
    Value(Value),
    /// Preformatted text kept verbatim (the JSON definition).
    Code(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Section {
    pub title: String,
    pub body: SectionBody,
}

/// Everything the details column shows for one step at the replay position.
#[derive(Debug, Clone, PartialEq)]
pub struct StepDetail {
    pub node_id: String,
    /// "completed", "failed", "running", "not reached yet", "never ran", ...
    pub status: String,
    pub level: Level,
    /// Short facts shown as an aligned table under the status, in order.
    pub fields: Vec<(String, String)>,
    /// Content blocks in display order.
    pub sections: Vec<Section>,
}

fn clean(text: &str) -> String {
    sanitize_text(text)
        .chars()
        .filter(|ch| *ch != '\u{fe0f}')
        .collect()
}

fn wrap_plain(text: &str, max_width: usize) -> Vec<String> {
    if max_width == 0 {
        return Vec::new();
    }
    if text.is_empty() {
        return vec![String::new()];
    }

    let mut result = Vec::new();
    let mut current = String::new();
    let mut current_w = 0;

    for word in text.split_inclusive(' ') {
        let word_w = UnicodeWidthStr::width(word);
        if current_w == 0 && word_w <= max_width {
            current.push_str(word);
            current_w = word_w;
        } else if current_w > 0 && current_w + word_w <= max_width {
            current.push_str(word);
            current_w += word_w;
        } else {
            let trimmed_word = word.trim_end_matches(' ');
            let trimmed_w = UnicodeWidthStr::width(trimmed_word);
            if current_w > 0 && current_w + trimmed_w <= max_width {
                current.push_str(trimmed_word);
                result.push(std::mem::take(&mut current));
                current_w = 0;
                continue;
            }

            if current_w > 0 {
                result.push(current.trim_end_matches(' ').to_string());
                current.clear();
                current_w = 0;
            }

            let target = if word_w <= max_width {
                word
            } else {
                trimmed_word
            };
            for ch in target.chars() {
                let cw = UnicodeWidthChar::width(ch).unwrap_or(0);
                if cw > max_width {
                    if current_w > 0 {
                        result.push(std::mem::take(&mut current));
                        current_w = 0;
                    }
                    result.push(".".repeat(max_width));
                    continue;
                }
                if current_w + cw > max_width && current_w > 0 {
                    result.push(std::mem::take(&mut current));
                    current_w = 0;
                }
                current.push(ch);
                current_w += cw;
            }
        }
    }

    if !current.is_empty() || result.is_empty() {
        result.push(current);
    }
    result
}

/// Cut `text` to `width` cells, ending in `…` when something was dropped.
fn cut_to_width(text: &str, width: usize) -> String {
    if UnicodeWidthStr::width(text) <= width {
        return text.to_string();
    }
    if width == 0 {
        return String::new();
    }
    let mut out = String::new();
    let mut used = 0;
    for ch in text.chars() {
        let cw = UnicodeWidthChar::width(ch).unwrap_or(0);
        if used + cw > width - 1 {
            break;
        }
        out.push(ch);
        used += cw;
    }
    out.push('…');
    out
}

fn truncate_to_width(text: &str, max_width: usize) -> String {
    let mut out = String::new();
    let mut used = 0;
    for ch in text.chars() {
        let cw = UnicodeWidthChar::width(ch).unwrap_or(0);
        if used + cw > max_width {
            break;
        }
        out.push(ch);
        used += cw;
    }
    out
}

/// The details as lines `width` cells wide: a bold node id line, the
/// status row coloured by `level`, the fields table, then each section as a
/// `── title ──` heading followed by its body.
pub fn lines(detail: &StepDetail, width: usize, palette: &Palette) -> Vec<Line<'static>> {
    if width == 0 {
        return Vec::new();
    }
    let mut out: Vec<Line<'static>> = Vec::new();

    let id_style = Style::default()
        .fg(palette.text)
        .add_modifier(Modifier::BOLD);
    for line in wrap_plain(&clean(&detail.node_id), width) {
        out.push(Line::from(Span::styled(line, id_style)));
    }

    let mut rows: Vec<(String, String, Style)> = vec![(
        "status".to_string(),
        clean(&detail.status),
        Style::default()
            .fg(detail.level.color(palette))
            .add_modifier(Modifier::BOLD),
    )];
    for (key, value) in &detail.fields {
        rows.push((clean(key), clean(value), Style::default().fg(palette.text)));
    }

    let max_label_w = rows
        .iter()
        .map(|(k, _, _)| UnicodeWidthStr::width(k.as_str()))
        .max()
        .unwrap_or(6)
        .max(6);
    let label_style = Style::default().fg(palette.muted);
    let side_by_side = max_label_w + 2 < width;
    let label_col_w = if side_by_side { max_label_w + 2 } else { 0 };
    let val_col_w = if side_by_side {
        width - label_col_w
    } else {
        width
    };

    for (label, value, val_style) in rows {
        if side_by_side {
            let pad =
                " ".repeat(label_col_w.saturating_sub(UnicodeWidthStr::width(label.as_str())));
            for (idx, vline) in wrap_plain(&value, val_col_w).into_iter().enumerate() {
                let prefix = if idx == 0 {
                    format!("{label}{pad}")
                } else {
                    " ".repeat(label_col_w)
                };
                out.push(Line::from(vec![
                    Span::styled(prefix, label_style),
                    Span::styled(vline, val_style),
                ]));
            }
        } else {
            let combined = if value.is_empty() {
                label
            } else {
                format!("{label}  {value}")
            };
            for line in wrap_plain(&combined, width) {
                out.push(Line::from(Span::styled(line, val_style)));
            }
        }
    }

    let heading_style = Style::default()
        .fg(palette.accent)
        .add_modifier(Modifier::BOLD);
    for section in &detail.sections {
        out.push(Line::default());

        let full_heading = format!("── {} ──", clean(&section.title));
        let heading = truncate_to_width(&full_heading, width);
        for line in wrap_plain(&heading, width) {
            out.push(Line::from(Span::styled(line, heading_style)));
        }

        let body = match &section.body {
            SectionBody::Markdown(text) => markdown_lines(text, width, palette),
            SectionBody::Value(value) => value_lines(value, width, palette),
            SectionBody::Code(text) => code_lines(text, width, palette),
        };
        if body.is_empty() {
            out.push(Line::from(Span::styled(
                "—".to_string(),
                Style::default().fg(palette.muted),
            )));
        } else {
            out.extend(body);
        }
    }

    out
}

/// Preformatted text: lines kept verbatim and cut to the width.
fn code_lines(text: &str, width: usize, palette: &Palette) -> Vec<Line<'static>> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut raw: Vec<&str> = normalized.split('\n').collect();
    if raw.last().is_some_and(|l| l.is_empty()) {
        raw.pop();
    }
    raw.into_iter()
        .map(|line| {
            let line = clean(&line.replace('\t', "    "));
            Line::from(Span::styled(
                cut_to_width(&line, width),
                Style::default().fg(palette.text),
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn text(line: &Line<'_>) -> String {
        line.spans.iter().map(|s| s.content.as_ref()).collect()
    }

    fn sample(sections: Vec<Section>) -> StepDetail {
        StepDetail {
            node_id: "plan_slices".to_string(),
            status: "completed".to_string(),
            level: Level::Success,
            fields: vec![
                ("attempt".to_string(), "2 of 3".to_string()),
                ("duration".to_string(), "1m 4s".to_string()),
                (
                    "routes to".to_string(),
                    "build_store, build_parse".to_string(),
                ),
            ],
            sections,
        }
    }

    fn full_sample() -> StepDetail {
        sample(vec![
            Section {
                title: "reply".to_string(),
                body: SectionBody::Markdown("# Plan\n\nStore first, then **parse**.".to_string()),
            },
            Section {
                title: "output".to_string(),
                body: SectionBody::Value(json!({"reason": "ok", "count": 2, "items": ["a", "b"]})),
            },
            Section {
                title: "definition".to_string(),
                body: SectionBody::Code(
                    "{\"kind\": \"agent\"}\n  \"prompt\": \"a very long line that is wider than twenty cells\"".to_string(),
                ),
            },
            Section {
                title: "error".to_string(),
                body: SectionBody::Markdown(String::new()),
            },
        ])
    }

    #[test]
    fn lines_follow_the_documented_order() {
        let palette = Palette::catppuccin();
        let rendered = lines(&full_sample(), 60, &palette);
        let all: Vec<String> = rendered.iter().map(text).collect();

        assert_eq!(all[0], "plan_slices");
        assert!(rendered[0].spans[0]
            .style
            .add_modifier
            .contains(Modifier::BOLD));
        assert_eq!(rendered[0].spans[0].style.fg, Some(palette.text));

        assert!(all[1].starts_with("status"));
        let status = &rendered[1].spans[1];
        assert_eq!(status.content.as_ref(), "completed");
        assert_eq!(status.style.fg, Some(palette.success));
        assert!(status.style.add_modifier.contains(Modifier::BOLD));
        assert_eq!(rendered[1].spans[0].style.fg, Some(palette.muted));

        // Label column is shared by the status row and the fields.
        assert_eq!(all[2], "attempt    2 of 3");
        assert_eq!(all[3], "duration   1m 4s");
        assert_eq!(all[4], "routes to  build_store, build_parse");
        assert_eq!(all[1], "status     completed");

        let pos = |needle: &str| all.iter().position(|l| l == needle).expect(needle);
        let reply = pos("── reply ──");
        let output = pos("── output ──");
        let definition = pos("── definition ──");
        let error = pos("── error ──");
        assert!(4 < reply && reply < output && output < definition && definition < error);
        for at in [reply, output, definition, error] {
            assert_eq!(all[at - 1], "", "blank line before heading");
            let heading = &rendered[at].spans[0];
            assert_eq!(heading.style.fg, Some(palette.accent));
            assert!(heading.style.add_modifier.contains(Modifier::BOLD));
        }
    }

    #[test]
    fn each_section_kind_uses_its_own_renderer() {
        let palette = Palette::catppuccin();
        let rendered = lines(&full_sample(), 60, &palette);
        let all: Vec<String> = rendered.iter().map(text).collect();
        let pos = |needle: &str| all.iter().position(|l| l == needle).expect(needle);

        // Markdown: heading is styled, `**parse**` is bold.
        let reply = pos("── reply ──");
        assert_eq!(all[reply + 1], "Plan");
        assert_eq!(rendered[reply + 1].spans[0].style.fg, Some(palette.accent));
        let bold = rendered
            .iter()
            .flat_map(|l| l.spans.iter())
            .find(|s| s.content.as_ref() == "parse.")
            .or_else(|| {
                rendered
                    .iter()
                    .flat_map(|l| l.spans.iter())
                    .find(|s| s.content.as_ref() == "parse")
            })
            .expect("bold word");
        assert!(bold.style.add_modifier.contains(Modifier::BOLD));

        // Value: aligned table, no JSON punctuation.
        let output = pos("── output ──");
        assert_eq!(all[output + 1], "reason  ok");
        assert_eq!(all[output + 2], "count   2");
        assert_eq!(all[output + 3], "items");
        assert_eq!(all[output + 4], "  - a");
        for line in &all {
            assert!(!line.contains("{\"") || line.contains("kind"), "{line:?}");
        }

        // Code: verbatim, so JSON punctuation survives and indentation is kept.
        let definition = pos("── definition ──");
        assert_eq!(all[definition + 1], "{\"kind\": \"agent\"}");
        assert!(all[definition + 2].starts_with("  \"prompt\": "));

        // Empty body prints an em dash in the muted colour.
        let error = pos("── error ──");
        assert_eq!(all[error + 1], "—");
        assert_eq!(rendered[error + 1].spans[0].style.fg, Some(palette.muted));
    }

    #[test]
    fn code_sections_are_cut_with_an_ellipsis() {
        let palette = Palette::catppuccin();
        let rendered = lines(&full_sample(), 20, &palette);
        let all: Vec<String> = rendered.iter().map(text).collect();
        let line = all
            .iter()
            .find(|l| l.starts_with("  \"prompt\""))
            .expect("cut line");
        assert!(line.ends_with('…'));
        assert_eq!(UnicodeWidthStr::width(line.as_str()), 20);
    }

    #[test]
    fn lines_never_exceed_width() {
        let palette = Palette::catppuccin();
        let mut detail = full_sample();
        detail.node_id = "node_with_a_very_long_identifier_that_must_wrap_somewhere".to_string();
        detail.fields.push((
            "日本語のラベル".to_string(),
            "日本語のテスト文字列です。".to_string(),
        ));
        detail.fields.push((
            "url".to_string(),
            "https://example.com/a/very/long/path/that/keeps/going/and/going/index.html"
                .to_string(),
        ));
        detail.sections.push(Section {
            title: "long title 日本語 that does not fit in a narrow column".to_string(),
            body: SectionBody::Markdown(format!(
                "{} [link](https://example.com/{})\n\n```\n{}\n```",
                "word ".repeat(30),
                "p".repeat(200),
                "c".repeat(150)
            )),
        });
        detail.sections.push(Section {
            title: "300".to_string(),
            body: SectionBody::Value(
                json!({"w": "x".repeat(300), "漢字": "日本語のテスト文字列です。".repeat(5)}),
            ),
        });
        for width in [1usize, 5, 20, 40, 100] {
            let rendered = lines(&detail, width, &palette);
            assert!(!rendered.is_empty());
            for line in &rendered {
                assert!(
                    UnicodeWidthStr::width(text(line).as_str()) <= width,
                    "width {width}: {:?}",
                    text(line)
                );
            }
        }
    }

    #[test]
    fn zero_width_and_empty_details_are_safe() {
        let palette = Palette::catppuccin();
        assert!(lines(&full_sample(), 0, &palette).is_empty());
        let empty = StepDetail {
            node_id: String::new(),
            status: String::new(),
            level: Level::Neutral,
            fields: Vec::new(),
            sections: vec![
                Section {
                    title: String::new(),
                    body: SectionBody::Code(String::new()),
                },
                Section {
                    title: "v".to_string(),
                    body: SectionBody::Value(json!("")),
                },
            ],
        };
        let rendered = lines(&empty, 30, &palette);
        let all: Vec<String> = rendered.iter().map(text).collect();
        assert!(all.iter().filter(|l| *l == "—").count() == 2, "{all:?}");
    }

    #[test]
    fn status_colour_follows_the_level_and_ansi_is_stripped() {
        let palette = Palette::catppuccin();
        let mut detail = sample(Vec::new());
        detail.level = Level::Error;
        detail.status = "failed \x1b[31mred\x1b[0m".to_string();
        let rendered = lines(&detail, 40, &palette);
        assert_eq!(rendered[1].spans[1].style.fg, Some(palette.error));
        assert_eq!(text(&rendered[1]), "status     failed red");
    }
}
