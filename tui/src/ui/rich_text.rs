//! Readable text for the step details column: markdown and structured JSON
//! values turned into styled, width-wrapped terminal lines.

use crate::format::sanitize_text;
use crate::theme::Palette;
use pulldown_cmark::{Alignment, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use serde_json::{Map, Value};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

/// Markdown rendered for a column `width` cells wide: headings, emphasis,
/// inline code, bullet and numbered lists (nested), block quotes, fenced and
/// indented code blocks, links, rules and tables. Text wraps at word
/// boundaries; code blocks keep their lines and are cut, never wrapped.
/// Plain text with no markdown comes back as wrapped paragraphs.
pub fn markdown_lines(text: &str, width: usize, palette: &Palette) -> Vec<Line<'static>> {
    if width == 0 {
        return Vec::new();
    }
    let clean = prepare(text);
    if clean.trim().is_empty() {
        return Vec::new();
    }
    let blocks = parse(&clean, palette);
    let mut lines = render_blocks(&blocks, width, palette, true);
    trim_blank(&mut lines);
    clamp_all(lines, width)
}

/// A structured value for people to read, `width` cells wide.
/// - Objects: scalar fields as an aligned `key  value` table; long or
///   multi-line strings as the key on its own line with the text rendered
///   as markdown below it, indented two cells; nested objects and arrays
///   indented below their key.
/// - Arrays of scalars as `- item` lines; arrays of objects as numbered
///   blocks (`1.`, `2.`) with the object's fields indented below.
/// - Empty objects and arrays print as `none`; a bare string renders as
///   markdown.
pub fn value_lines(value: &Value, width: usize, palette: &Palette) -> Vec<Line<'static>> {
    if width == 0 {
        return Vec::new();
    }
    let lines = match value {
        Value::String(s) => markdown_lines(s, width, palette),
        Value::Object(map) if !map.is_empty() => render_object(map, width, palette),
        Value::Array(items) if !items.is_empty() => render_array(items, width, palette),
        other => match inline_scalar(other, palette) {
            Some((text, style)) => plain_lines(&text, style, width),
            None => Vec::new(),
        },
    };
    clamp_all(lines, width)
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

fn w(text: &str) -> usize {
    UnicodeWidthStr::width(text)
}

fn fg(color: Color) -> Style {
    Style::default().fg(color)
}

/// Single-line text with ANSI and control characters removed. U+FE0F is
/// dropped because it widens the preceding character after the fact.
fn clean_inline(text: &str) -> String {
    sanitize_text(text)
        .chars()
        .filter(|ch| *ch != '\u{fe0f}')
        .collect()
}

/// Multi-line text cleaned line by line, so newlines survive.
fn prepare(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .map(|line| clean_inline(&line.replace('\t', "    ")))
        .collect::<Vec<_>>()
        .join("\n")
}

fn line_text(line: &Line<'_>) -> String {
    line.spans.iter().map(|s| s.content.as_ref()).collect()
}

fn trim_blank(lines: &mut Vec<Line<'static>>) {
    while lines.last().is_some_and(|l| line_text(l).is_empty()) {
        lines.pop();
    }
    let lead = lines.iter().take_while(|l| line_text(l).is_empty()).count();
    lines.drain(..lead);
}

fn clamp_line(line: Line<'static>, width: usize) -> Line<'static> {
    let total: usize = line.spans.iter().map(|s| w(&s.content)).sum();
    if total <= width {
        return line;
    }
    let mut used = 0;
    let mut spans: Vec<Span<'static>> = Vec::new();
    'outer: for span in line.spans {
        let mut text = String::new();
        for ch in span.content.chars() {
            let cw = UnicodeWidthChar::width(ch).unwrap_or(0);
            if used + cw > width {
                if !text.is_empty() {
                    spans.push(Span::styled(text, span.style));
                }
                break 'outer;
            }
            text.push(ch);
            used += cw;
        }
        spans.push(Span::styled(text, span.style));
    }
    Line::from(spans)
}

fn clamp_all(lines: Vec<Line<'static>>, width: usize) -> Vec<Line<'static>> {
    lines.into_iter().map(|l| clamp_line(l, width)).collect()
}

/// Cut `text` to `width` cells, ending in `…` when something was dropped.
fn cut_to_width(text: &str, width: usize) -> String {
    if w(text) <= width {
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

fn push_str(cur: &mut Vec<Span<'static>>, text: &str, style: Style) {
    if let Some(last) = cur.last_mut() {
        if last.style == style {
            last.content.to_mut().push_str(text);
            return;
        }
    }
    cur.push(Span::styled(text.to_string(), style));
}

fn with_prefix(
    lines: Vec<Line<'static>>,
    first: Span<'static>,
    rest: Span<'static>,
) -> Vec<Line<'static>> {
    lines
        .into_iter()
        .enumerate()
        .map(|(i, line)| {
            let mut spans = vec![if i == 0 { first.clone() } else { rest.clone() }];
            spans.extend(line.spans);
            Line::from(spans)
        })
        .collect()
}

fn indent_lines(lines: Vec<Line<'static>>, n: usize) -> Vec<Line<'static>> {
    if n == 0 {
        return lines;
    }
    lines
        .into_iter()
        .map(|line| {
            if line_text(&line).is_empty() {
                line
            } else {
                let mut spans = vec![Span::raw(" ".repeat(n))];
                spans.extend(line.spans);
                Line::from(spans)
            }
        })
        .collect()
}

/// Width left for children below an `n`-cell prefix, and the prefix width to
/// use. Very narrow columns drop the prefix so the text keeps some room.
fn child_width(width: usize, n: usize) -> (usize, usize) {
    if width >= n + 4 {
        (width - n, n)
    } else {
        (width, 0)
    }
}

// ---------------------------------------------------------------------------
// Inline tokens and word wrapping
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
enum Tok {
    Text(String, Style),
    Break,
}

enum Item {
    Word(Vec<(String, Style)>, usize),
    Space(Style),
    Break,
}

fn flush_word(word: &mut Vec<(String, Style)>, items: &mut Vec<Item>) {
    if word.is_empty() {
        return;
    }
    let joined: String = word.iter().map(|(s, _)| s.as_str()).collect();
    let ww = w(&joined);
    items.push(Item::Word(std::mem::take(word), ww));
}

fn tokenize(toks: &[Tok]) -> Vec<Item> {
    let mut items: Vec<Item> = Vec::new();
    let mut word: Vec<(String, Style)> = Vec::new();
    for tok in toks {
        match tok {
            Tok::Break => {
                flush_word(&mut word, &mut items);
                items.push(Item::Break);
            }
            Tok::Text(text, style) => {
                for ch in text.chars() {
                    if ch == '\u{fe0f}' {
                        continue;
                    }
                    if ch.is_whitespace() {
                        flush_word(&mut word, &mut items);
                        if !matches!(items.last(), Some(Item::Space(_))) {
                            items.push(Item::Space(*style));
                        }
                    } else {
                        match word.last_mut() {
                            Some((txt, st)) if *st == *style => txt.push(ch),
                            _ => word.push((ch.to_string(), *style)),
                        }
                    }
                }
            }
        }
    }
    flush_word(&mut word, &mut items);
    items
}

/// Wrap tokens at word boundaries by display width. A word is broken only
/// when it alone is wider than `width`.
fn wrap_tokens(toks: &[Tok], width: usize) -> Vec<Vec<Span<'static>>> {
    if width == 0 {
        return Vec::new();
    }
    let mut lines: Vec<Vec<Span<'static>>> = Vec::new();
    let mut cur: Vec<Span<'static>> = Vec::new();
    let mut cw = 0usize;
    let mut space: Option<Style> = None;

    for item in tokenize(toks) {
        match item {
            Item::Break => {
                lines.push(std::mem::take(&mut cur));
                cw = 0;
                space = None;
            }
            Item::Space(style) => {
                if cw > 0 {
                    space = Some(style);
                }
            }
            Item::Word(frags, ww) => {
                if ww > width {
                    if cw > 0 {
                        lines.push(std::mem::take(&mut cur));
                        cw = 0;
                    }
                    space = None;
                    for (txt, style) in frags {
                        for ch in txt.chars() {
                            let mut c = ch;
                            let mut chw = UnicodeWidthChar::width(ch).unwrap_or(0);
                            if chw > width {
                                c = '…';
                                chw = 1;
                            }
                            if cw + chw > width {
                                lines.push(std::mem::take(&mut cur));
                                cw = 0;
                            }
                            let mut buf = [0u8; 4];
                            push_str(&mut cur, c.encode_utf8(&mut buf), style);
                            cw += chw;
                        }
                    }
                } else {
                    let gap = if cw > 0 { space } else { None };
                    let sp = usize::from(gap.is_some());
                    if cw + sp + ww <= width {
                        if let Some(style) = gap {
                            push_str(&mut cur, " ", style);
                        }
                        cw += sp + ww;
                    } else {
                        lines.push(std::mem::take(&mut cur));
                        cw = ww;
                    }
                    for (txt, style) in frags {
                        push_str(&mut cur, &txt, style);
                    }
                    space = None;
                }
            }
        }
    }
    if !cur.is_empty() || lines.is_empty() {
        lines.push(cur);
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines
}

fn token_lines(toks: &[Tok], width: usize) -> Vec<Line<'static>> {
    wrap_tokens(toks, width)
        .into_iter()
        .map(Line::from)
        .collect()
}

fn plain_lines(text: &str, style: Style, width: usize) -> Vec<Line<'static>> {
    token_lines(&[Tok::Text(text.to_string(), style)], width)
}

// ---------------------------------------------------------------------------
// Markdown: parse into blocks
// ---------------------------------------------------------------------------

#[derive(Debug)]
struct TableData {
    aligns: Vec<Alignment>,
    head: Vec<Vec<Tok>>,
    rows: Vec<Vec<Vec<Tok>>>,
}

#[derive(Debug)]
enum Block {
    Para(Vec<Tok>),
    Heading(u8, Vec<Tok>),
    Code(Vec<String>),
    Rule,
    Quote(Vec<Block>),
    List {
        start: Option<u64>,
        items: Vec<Vec<Block>>,
        loose: bool,
    },
    Table(TableData),
}

enum Frame {
    Root(Vec<Block>),
    Quote(Vec<Block>),
    List {
        start: Option<u64>,
        items: Vec<Vec<Block>>,
        loose: bool,
    },
    Item(Vec<Block>),
}

struct TableBuild {
    aligns: Vec<Alignment>,
    head: Vec<Vec<Tok>>,
    rows: Vec<Vec<Vec<Tok>>>,
    cur: Vec<Vec<Tok>>,
}

struct Builder<'a> {
    pal: &'a Palette,
    frames: Vec<Frame>,
    inline: Vec<Tok>,
    base: Vec<Style>,
    bold: u32,
    italic: u32,
    strike: u32,
    links: Vec<(String, String)>,
    code_buf: Option<String>,
    table: Option<TableBuild>,
}

fn heading_number(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn toks_blank(toks: &[Tok]) -> bool {
    toks.iter().all(|t| match t {
        Tok::Text(s, _) => s.trim().is_empty(),
        Tok::Break => true,
    })
}

impl<'a> Builder<'a> {
    fn new(pal: &'a Palette) -> Self {
        Self {
            pal,
            frames: vec![Frame::Root(Vec::new())],
            inline: Vec::new(),
            base: vec![fg(pal.text)],
            bold: 0,
            italic: 0,
            strike: 0,
            links: Vec::new(),
            code_buf: None,
            table: None,
        }
    }

    fn style(&self) -> Style {
        let mut style = self.base.last().copied().unwrap_or_default();
        if self.bold > 0 {
            style = style.add_modifier(Modifier::BOLD);
        }
        if self.italic > 0 {
            style = style.add_modifier(Modifier::ITALIC);
        }
        if self.strike > 0 {
            style = style.add_modifier(Modifier::CROSSED_OUT);
        }
        if !self.links.is_empty() {
            style = style.fg(self.pal.accent).add_modifier(Modifier::UNDERLINED);
        }
        style
    }

    fn push_text(&mut self, text: &str, style: Style) {
        if let Some((_, acc)) = self.links.last_mut() {
            acc.push_str(text);
        }
        self.inline.push(Tok::Text(text.to_string(), style));
    }

    fn text(&mut self, text: &str) {
        let style = self.style();
        for (i, piece) in text.split('\n').enumerate() {
            if i > 0 {
                self.inline.push(Tok::Break);
            }
            if !piece.is_empty() {
                self.push_text(piece, style);
            }
        }
    }

    fn push_block(&mut self, block: Block) {
        if let Some(Frame::Root(v) | Frame::Quote(v) | Frame::Item(v)) = self.frames.last_mut() {
            v.push(block);
        }
    }

    fn flush(&mut self) {
        let toks = std::mem::take(&mut self.inline);
        if !toks_blank(&toks) {
            self.push_block(Block::Para(toks));
        }
    }

    fn event(&mut self, event: Event<'_>) {
        match event {
            Event::Start(tag) => self.start(tag),
            Event::End(end) => self.end(end),
            Event::Text(t) => {
                if let Some(buf) = self.code_buf.as_mut() {
                    buf.push_str(&t);
                } else {
                    self.text(&t);
                }
            }
            Event::Code(t) => {
                let style = self.style().fg(self.pal.branch);
                self.push_text(&t, style);
            }
            Event::Html(t) | Event::InlineHtml(t) => self.text(&t),
            Event::SoftBreak | Event::HardBreak => self.inline.push(Tok::Break),
            Event::Rule => {
                self.flush();
                self.push_block(Block::Rule);
            }
            Event::FootnoteReference(t) => self.text(&format!("[{t}]")),
            _ => {}
        }
    }

    fn start(&mut self, tag: Tag<'_>) {
        match tag {
            Tag::Paragraph => {
                self.flush();
                let n = self.frames.len();
                if n >= 2 && matches!(self.frames[n - 1], Frame::Item(_)) {
                    if let Frame::List { loose, .. } = &mut self.frames[n - 2] {
                        *loose = true;
                    }
                }
            }
            Tag::Heading { .. } => {
                self.flush();
                self.base
                    .push(fg(self.pal.accent).add_modifier(Modifier::BOLD));
            }
            Tag::BlockQuote(_) => {
                self.flush();
                self.frames.push(Frame::Quote(Vec::new()));
                self.base.push(fg(self.pal.subtext));
            }
            Tag::CodeBlock(_) => {
                self.flush();
                self.code_buf = Some(String::new());
            }
            Tag::HtmlBlock => self.flush(),
            Tag::List(start) => {
                self.flush();
                self.frames.push(Frame::List {
                    start,
                    items: Vec::new(),
                    loose: false,
                });
            }
            Tag::Item => {
                self.flush();
                self.frames.push(Frame::Item(Vec::new()));
            }
            Tag::Table(aligns) => {
                self.flush();
                self.table = Some(TableBuild {
                    aligns,
                    head: Vec::new(),
                    rows: Vec::new(),
                    cur: Vec::new(),
                });
            }
            Tag::TableHead | Tag::TableRow => {
                if let Some(t) = self.table.as_mut() {
                    t.cur.clear();
                }
            }
            Tag::TableCell => self.inline.clear(),
            Tag::Emphasis => self.italic += 1,
            Tag::Strong => self.bold += 1,
            Tag::Strikethrough => self.strike += 1,
            Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. } => {
                self.links.push((clean_inline(&dest_url), String::new()));
            }
            _ => {}
        }
    }

    fn end(&mut self, end: TagEnd) {
        match end {
            TagEnd::Paragraph | TagEnd::HtmlBlock => self.flush(),
            TagEnd::Heading(level) => {
                let toks = std::mem::take(&mut self.inline);
                self.base.pop();
                if !toks_blank(&toks) {
                    self.push_block(Block::Heading(heading_number(level), toks));
                }
            }
            TagEnd::BlockQuote(_) => {
                self.flush();
                self.base.pop();
                if let Some(Frame::Quote(blocks)) = self.frames.pop() {
                    self.push_block(Block::Quote(blocks));
                }
            }
            TagEnd::CodeBlock => {
                if let Some(buf) = self.code_buf.take() {
                    let mut lines: Vec<String> = buf.split('\n').map(String::from).collect();
                    if lines.last().is_some_and(|l| l.is_empty()) {
                        lines.pop();
                    }
                    self.push_block(Block::Code(lines));
                }
            }
            TagEnd::List(_) => {
                self.flush();
                if let Some(Frame::List {
                    start,
                    items,
                    loose,
                }) = self.frames.pop()
                {
                    self.push_block(Block::List {
                        start,
                        items,
                        loose,
                    });
                }
            }
            TagEnd::Item => {
                self.flush();
                if let Some(Frame::Item(blocks)) = self.frames.pop() {
                    if let Some(Frame::List { items, .. }) = self.frames.last_mut() {
                        items.push(blocks);
                    }
                }
            }
            TagEnd::Table => {
                if let Some(t) = self.table.take() {
                    self.push_block(Block::Table(TableData {
                        aligns: t.aligns,
                        head: t.head,
                        rows: t.rows,
                    }));
                }
            }
            TagEnd::TableHead => {
                if let Some(t) = self.table.as_mut() {
                    t.head = std::mem::take(&mut t.cur);
                }
            }
            TagEnd::TableRow => {
                if let Some(t) = self.table.as_mut() {
                    let row = std::mem::take(&mut t.cur);
                    t.rows.push(row);
                }
            }
            TagEnd::TableCell => {
                let cell = std::mem::take(&mut self.inline);
                if let Some(t) = self.table.as_mut() {
                    t.cur.push(cell);
                }
            }
            TagEnd::Emphasis => self.italic = self.italic.saturating_sub(1),
            TagEnd::Strong => self.bold = self.bold.saturating_sub(1),
            TagEnd::Strikethrough => self.strike = self.strike.saturating_sub(1),
            TagEnd::Link | TagEnd::Image => {
                if let Some((url, text)) = self.links.pop() {
                    let same = text.trim() == url.trim_start_matches("mailto:");
                    if !url.is_empty() && !same {
                        self.inline
                            .push(Tok::Text(format!(" ({url})"), fg(self.pal.muted)));
                    }
                }
            }
            _ => {}
        }
    }

    fn finish(mut self) -> Vec<Block> {
        self.flush();
        while self.frames.len() > 1 {
            match self.frames.pop() {
                Some(Frame::Quote(blocks)) => self.push_block(Block::Quote(blocks)),
                Some(Frame::Item(blocks)) => {
                    if let Some(Frame::List { items, .. }) = self.frames.last_mut() {
                        items.push(blocks);
                    }
                }
                Some(Frame::List {
                    start,
                    items,
                    loose,
                }) => self.push_block(Block::List {
                    start,
                    items,
                    loose,
                }),
                _ => {}
            }
        }
        match self.frames.pop() {
            Some(Frame::Root(blocks)) => blocks,
            _ => Vec::new(),
        }
    }
}

fn parse(text: &str, pal: &Palette) -> Vec<Block> {
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
    let mut builder = Builder::new(pal);
    for event in Parser::new_ext(text, options) {
        builder.event(event);
    }
    builder.finish()
}

// ---------------------------------------------------------------------------
// Markdown: render blocks
// ---------------------------------------------------------------------------

fn render_blocks(
    blocks: &[Block],
    width: usize,
    pal: &Palette,
    spaced: bool,
) -> Vec<Line<'static>> {
    let mut out: Vec<Line<'static>> = Vec::new();
    let mut prev_tight = false;
    for block in blocks {
        let lines = render_block(block, width, pal);
        if lines.is_empty() {
            continue;
        }
        if !out.is_empty() && spaced && !prev_tight {
            out.push(Line::default());
        }
        prev_tight = matches!(block, Block::Heading(level, _) if *level >= 3);
        out.extend(lines);
    }
    out
}

fn render_block(block: &Block, width: usize, pal: &Palette) -> Vec<Line<'static>> {
    match block {
        Block::Para(toks) | Block::Heading(_, toks) => token_lines(toks, width),
        Block::Code(lines) => lines.iter().map(|l| code_line(l, width, pal)).collect(),
        Block::Rule => vec![Line::from(Span::styled("─".repeat(width), fg(pal.muted)))],
        Block::Quote(children) => {
            let (inner, ind) = child_width(width, 2);
            let body = render_blocks(children, inner, pal, true);
            if ind == 0 {
                return body;
            }
            let gutter = Span::styled("▎ ", fg(pal.muted));
            with_prefix(body, gutter.clone(), gutter)
        }
        Block::List {
            start,
            items,
            loose,
        } => render_list(*start, items, *loose, width, pal),
        Block::Table(table) => render_table(table, width, pal),
    }
}

fn code_line(text: &str, width: usize, pal: &Palette) -> Line<'static> {
    if width < 3 {
        return Line::from(Span::styled(cut_to_width(text, width), fg(pal.subtext)));
    }
    Line::from(vec![
        Span::styled("│ ", fg(pal.muted)),
        Span::styled(cut_to_width(text, width - 2), fg(pal.subtext)),
    ])
}

fn render_list(
    start: Option<u64>,
    items: &[Vec<Block>],
    loose: bool,
    width: usize,
    pal: &Palette,
) -> Vec<Line<'static>> {
    let markers: Vec<String> = (0..items.len())
        .map(|i| match start {
            Some(n) => format!("{}. ", n.saturating_add(i as u64)),
            None => "• ".to_string(),
        })
        .collect();
    let marker_w = markers.iter().map(|m| w(m)).max().unwrap_or(2);
    let (inner, ind) = child_width(width, marker_w);

    let mut out: Vec<Line<'static>> = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let body = render_blocks(item, inner, pal, loose);
        if loose && !out.is_empty() {
            out.push(Line::default());
        }
        if ind == 0 {
            out.extend(body);
            continue;
        }
        let marker = format!(
            "{}{}",
            markers[i],
            " ".repeat(marker_w.saturating_sub(w(&markers[i])))
        );
        if body.is_empty() {
            out.push(Line::from(Span::styled(
                marker.trim_end().to_string(),
                fg(pal.muted),
            )));
        } else {
            out.extend(with_prefix(
                body,
                Span::styled(marker, fg(pal.muted)),
                Span::raw(" ".repeat(marker_w)),
            ));
        }
    }
    out
}

/// A table cell as one line of tokens: breaks become spaces.
fn cell_tokens(cell: &[Tok]) -> Vec<Tok> {
    let mut out: Vec<Tok> = cell
        .iter()
        .map(|t| match t {
            Tok::Break => Tok::Text(" ".to_string(), Style::default()),
            other => other.clone(),
        })
        .collect();
    if let Some(Tok::Text(s, _)) = out.first_mut() {
        *s = s.trim_start().to_string();
    }
    if let Some(Tok::Text(s, _)) = out.last_mut() {
        *s = s.trim_end().to_string();
    }
    out
}

fn cell_spans(cell: &[Tok], bold: bool) -> Vec<(String, Style)> {
    let mut spans: Vec<(String, Style)> = Vec::new();
    for tok in cell_tokens(cell) {
        if let Tok::Text(text, style) = tok {
            let style = if bold {
                style.add_modifier(Modifier::BOLD)
            } else {
                style
            };
            match spans.last_mut() {
                Some((t, s)) if *s == style => t.push_str(&text),
                _ => spans.push((text, style)),
            }
        }
    }
    spans
}

fn spans_width(spans: &[(String, Style)]) -> usize {
    spans.iter().map(|(t, _)| w(t)).sum()
}

fn render_table(table: &TableData, width: usize, pal: &Palette) -> Vec<Line<'static>> {
    let ncols = table
        .rows
        .iter()
        .map(Vec::len)
        .chain(std::iter::once(table.head.len()))
        .max()
        .unwrap_or(0);
    if ncols == 0 {
        return Vec::new();
    }

    let head: Vec<Vec<(String, Style)>> = table.head.iter().map(|c| cell_spans(c, true)).collect();
    let rows: Vec<Vec<Vec<(String, Style)>>> = table
        .rows
        .iter()
        .map(|r| r.iter().map(|c| cell_spans(c, false)).collect())
        .collect();

    let mut col_w = vec![1usize; ncols];
    for row in std::iter::once(&head).chain(rows.iter()) {
        for (c, cell) in row.iter().enumerate() {
            col_w[c] = col_w[c].max(spans_width(cell));
        }
    }
    let total = col_w.iter().sum::<usize>() + 2 * (ncols - 1);

    if total <= width {
        let mut out: Vec<Line<'static>> = Vec::new();
        let row_line = |row: &Vec<Vec<(String, Style)>>| -> Line<'static> {
            let mut spans: Vec<Span<'static>> = Vec::new();
            for (c, &cell_w) in col_w.iter().enumerate() {
                let empty = Vec::new();
                let cell = row.get(c).unwrap_or(&empty);
                let pad = cell_w - spans_width(cell);
                let align = table.aligns.get(c).copied().unwrap_or(Alignment::None);
                let (left, right) = match align {
                    Alignment::Right => (pad, 0),
                    Alignment::Center => (pad / 2, pad - pad / 2),
                    _ => (0, pad),
                };
                if left > 0 {
                    spans.push(Span::raw(" ".repeat(left)));
                }
                for (text, style) in cell {
                    spans.push(Span::styled(text.clone(), *style));
                }
                if right > 0 && c + 1 < ncols {
                    spans.push(Span::raw(" ".repeat(right)));
                }
                if c + 1 < ncols {
                    spans.push(Span::raw("  "));
                }
            }
            Line::from(spans)
        };
        out.push(row_line(&head));
        let rule: Vec<String> = col_w.iter().map(|n| "─".repeat(*n)).collect();
        out.push(Line::from(Span::styled(rule.join("  "), fg(pal.muted))));
        for row in &rows {
            out.push(row_line(row));
        }
        return out;
    }

    // Too wide: one `header: value` line per cell, a blank line between rows.
    let mut out: Vec<Line<'static>> = Vec::new();
    if table.rows.is_empty() {
        let mut toks: Vec<Tok> = Vec::new();
        for (i, cell) in table.head.iter().enumerate() {
            if i > 0 {
                toks.push(Tok::Text(", ".to_string(), fg(pal.muted)));
            }
            toks.extend(cell_tokens(cell));
        }
        return token_lines(&toks, width);
    }
    for (r, row) in table.rows.iter().enumerate() {
        if r > 0 {
            out.push(Line::default());
        }
        for (c, cell) in row.iter().enumerate() {
            let header = table
                .head
                .get(c)
                .map(|h| {
                    cell_tokens(h)
                        .iter()
                        .filter_map(|t| match t {
                            Tok::Text(s, _) => Some(s.as_str()),
                            Tok::Break => None,
                        })
                        .collect::<String>()
                })
                .unwrap_or_default();
            let mut toks: Vec<Tok> = Vec::new();
            if !header.is_empty() {
                toks.push(Tok::Text(
                    format!("{header}: "),
                    fg(pal.muted).add_modifier(Modifier::BOLD),
                ));
            }
            toks.extend(cell_tokens(cell));
            out.extend(token_lines(&toks, width));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Structured values
// ---------------------------------------------------------------------------

fn is_container(value: &Value) -> bool {
    match value {
        Value::Object(map) => !map.is_empty(),
        Value::Array(items) => !items.is_empty(),
        _ => false,
    }
}

/// Text and style for a value that can sit on one line, or `None` for
/// containers and multi-line strings.
fn inline_scalar(value: &Value, pal: &Palette) -> Option<(String, Style)> {
    let none = || Some(("none".to_string(), fg(pal.muted)));
    match value {
        Value::Null => none(),
        Value::Bool(true) => Some(("true".to_string(), fg(pal.success))),
        Value::Bool(false) => Some(("false".to_string(), fg(pal.warning))),
        Value::Number(n) => Some((n.to_string(), fg(pal.text))),
        Value::String(s) => {
            if s.contains('\n') || s.contains('\r') {
                return None;
            }
            let clean = clean_inline(s);
            if clean.trim().is_empty() {
                none()
            } else {
                Some((clean, fg(pal.text)))
            }
        }
        Value::Object(map) if map.is_empty() => none(),
        Value::Array(items) if items.is_empty() => none(),
        _ => None,
    }
}

/// The body of a value drawn below a key or inside a numbered block.
fn render_nested(value: &Value, width: usize, pal: &Palette) -> Vec<Line<'static>> {
    match value {
        Value::String(s) => {
            let lines = markdown_lines(s, width, pal);
            if lines.is_empty() {
                plain_lines("none", fg(pal.muted), width)
            } else {
                lines
            }
        }
        Value::Object(map) if !map.is_empty() => render_object(map, width, pal),
        Value::Array(items) if !items.is_empty() => render_array(items, width, pal),
        other => match inline_scalar(other, pal) {
            Some((text, style)) => plain_lines(&text, style, width),
            None => Vec::new(),
        },
    }
}

fn render_object(map: &Map<String, Value>, width: usize, pal: &Palette) -> Vec<Line<'static>> {
    let entries: Vec<(String, &Value)> = map.iter().map(|(k, v)| (clean_inline(k), v)).collect();
    let mut inline: Vec<Option<(String, Style)>> =
        entries.iter().map(|(_, v)| inline_scalar(v, pal)).collect();

    let label_width = |inline: &[Option<(String, Style)>]| -> usize {
        entries
            .iter()
            .zip(inline.iter())
            .filter(|(_, t)| t.is_some())
            .map(|((k, _), _)| w(k))
            .max()
            .unwrap_or(0)
    };

    let col = label_width(&inline) + 2;
    for slot in inline.iter_mut() {
        let too_wide = matches!(slot, Some((text, _)) if col + w(text) > width);
        if too_wide {
            *slot = None;
        }
    }
    let col = label_width(&inline) + 2;

    let (inner, ind) = child_width(width, 2);
    let mut out: Vec<Line<'static>> = Vec::new();
    for ((key, value), short) in entries.iter().zip(inline.iter()) {
        if let Some((text, style)) = short {
            let pad = " ".repeat(col.saturating_sub(w(key)));
            out.push(Line::from(vec![
                Span::styled(format!("{key}{pad}"), fg(pal.muted)),
                Span::styled(text.clone(), *style),
            ]));
            continue;
        }
        out.extend(plain_lines(key, fg(pal.muted), width));
        out.extend(indent_lines(render_nested(value, inner, pal), ind));
    }
    out
}

fn render_array(items: &[Value], width: usize, pal: &Palette) -> Vec<Line<'static>> {
    let mut out: Vec<Line<'static>> = Vec::new();
    let mut prev_block = false;
    for (i, item) in items.iter().enumerate() {
        if is_container(item) {
            if !out.is_empty() {
                out.push(Line::default());
            }
            out.push(Line::from(Span::styled(
                format!("{}.", i + 1),
                fg(pal.muted),
            )));
            let (inner, ind) = child_width(width, 3);
            out.extend(indent_lines(render_nested(item, inner, pal), ind));
            prev_block = true;
            continue;
        }
        if prev_block {
            out.push(Line::default());
        }
        prev_block = false;
        let (inner, ind) = child_width(width, 2);
        let body = match item {
            Value::String(s) if s.contains('\n') || w(&clean_inline(s)) > inner => {
                render_nested(item, inner, pal)
            }
            other => match inline_scalar(other, pal) {
                Some((text, style)) => plain_lines(&text, style, inner),
                None => Vec::new(),
            },
        };
        if ind == 0 {
            out.extend(body);
        } else {
            out.extend(with_prefix(
                body,
                Span::styled("- ", fg(pal.muted)),
                Span::raw("  "),
            ));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const LONG_URL: &str = "https://example.com/a/very/long/path/that/keeps/going/and/going/with-no-break-opportunity/index.html?query=1&other=2";

    fn pal() -> Palette {
        Palette::catppuccin()
    }

    fn text(line: &Line<'_>) -> String {
        line_text(line)
    }

    fn texts(lines: &[Line<'_>]) -> Vec<String> {
        lines.iter().map(text).collect()
    }

    fn line_width(line: &Line<'_>) -> usize {
        w(&text(line))
    }

    fn find_span<'a>(lines: &'a [Line<'static>], needle: &str) -> &'a Span<'static> {
        lines
            .iter()
            .flat_map(|l| l.spans.iter())
            .find(|s| s.content.contains(needle))
            .unwrap_or_else(|| panic!("no span containing {needle:?} in {:?}", texts(lines)))
    }

    fn markdown_samples() -> Vec<String> {
        vec![
            format!("# Title\n\nSee [docs]({LONG_URL}) and {LONG_URL} now."),
            "日本語のテスト文字列です。これは長い文章で、折り返しが必要になります。🚀🔥✨ mixed English words".to_string(),
            "x".repeat(300),
            "```\nlet value = compute(argument_one, argument_two, argument_three, argument_four);\n```".to_string(),
            "- one\n  - two with a long line that must wrap properly in narrow columns\n    - three\n\n1. first\n2. second item that is also fairly long to force wrapping".to_string(),
            "> quote text that is long enough to wrap around the narrow width of the test\n> second".to_string(),
            "| name | description |\n|---|---|\n| alpha | a rather long description cell |\n| beta | short |".to_string(),
            "---\n\n~~gone~~ and `inline code that is long enough to wrap` and **bold words go here** *em*".to_string(),
            "    indented code block that is wider than the narrow column on purpose".to_string(),
            "tabs\there\n\x1b[31mred\x1b[0m line\nlast".to_string(),
        ]
    }

    fn value_samples() -> Vec<Value> {
        vec![
            json!({"openQuestions": [], "rationale": "Store first.\nThen the CLI. A long second sentence that wraps around the narrow column.", "n": 3, "ok": true, "bad": false, "none": null}),
            json!({"日本語のキー": "日本語のテスト文字列です。これは長い文章です。", "url": LONG_URL, "word": "x".repeat(300)}),
            json!([{"a": "1", "b": ["p", "q"]}, {"c": {"d": {"e": "deep value that is rather long indeed"}}}, "tail", 7]),
            json!("# heading\n\ntext with `code`"),
            json!({"files": ["src/store.rs", "src/schema.rs"], "verifyCmd": "cargo test store -- --nocapture --test-threads=1"}),
        ]
    }

    #[test]
    fn markdown_lines_never_exceed_width() {
        let pal = pal();
        for sample in markdown_samples() {
            for width in [20usize, 40, 100] {
                let lines = markdown_lines(&sample, width, &pal);
                assert!(!lines.is_empty(), "no output for {sample:?}");
                for line in &lines {
                    assert!(
                        line_width(line) <= width,
                        "width {width}: {:?} is {} wide (sample {sample:?})",
                        text(line),
                        line_width(line)
                    );
                }
            }
        }
    }

    #[test]
    fn value_lines_never_exceed_width() {
        let pal = pal();
        for sample in value_samples() {
            for width in [20usize, 40, 100] {
                let lines = value_lines(&sample, width, &pal);
                assert!(!lines.is_empty(), "no output for {sample:?}");
                for line in &lines {
                    assert!(
                        line_width(line) <= width,
                        "width {width}: {:?} is {} wide (sample {sample:?})",
                        text(line),
                        line_width(line)
                    );
                }
            }
        }
    }

    #[test]
    fn tiny_widths_do_not_panic_or_overflow() {
        let pal = pal();
        for width in 1..=6usize {
            for sample in markdown_samples() {
                for line in markdown_lines(&sample, width, &pal) {
                    assert!(line_width(&line) <= width, "{:?}", text(&line));
                }
            }
            for sample in value_samples() {
                for line in value_lines(&sample, width, &pal) {
                    assert!(line_width(&line) <= width, "{:?}", text(&line));
                }
            }
        }
    }

    #[test]
    fn zero_width_and_empty_input_return_nothing() {
        let pal = pal();
        assert!(markdown_lines("# hi", 0, &pal).is_empty());
        assert!(markdown_lines("", 40, &pal).is_empty());
        assert!(markdown_lines("  \n\n ", 40, &pal).is_empty());
        assert!(value_lines(&json!({"a": 1}), 0, &pal).is_empty());
        assert!(value_lines(&json!(""), 40, &pal).is_empty());
        assert_eq!(texts(&value_lines(&json!({}), 40, &pal)), vec!["none"]);
        assert_eq!(texts(&value_lines(&json!([]), 40, &pal)), vec!["none"]);
        assert_eq!(texts(&value_lines(&Value::Null, 40, &pal)), vec!["none"]);
    }

    #[test]
    fn real_step_output_has_no_json_punctuation() {
        let pal = pal();
        let raw = r#"{"openQuestions":[],"rationale":"Store first so parsing can target the schema, then the CLI. Revision notes: Version the store ✓\nShow CLI changes.","slices":[{"files":["src/store.rs","src/schema.rs"],"id":"store","task":"Persist parsed commands to the local store, versioned by schema number.","verifyCmd":"cargo test store"},{"files":["src/parse.rs"],"id":"parse","task":"Parse the operator's request into a typed command.","verifyCmd":"cargo test parse"}]}"#;
        let value: Value = serde_json::from_str(raw).expect("valid json");
        for width in [20usize, 40, 100] {
            let lines = value_lines(&value, width, &pal);
            let all = texts(&lines);
            for line in &all {
                assert!(!line.contains("{\""), "width {width}: {line:?}");
                assert!(!line.contains("\":"), "width {width}: {line:?}");
                assert!(w(line) <= width);
            }
            assert!(
                all.iter().any(|l| l.trim() == "rationale"),
                "rationale key line missing: {all:?}"
            );
            assert!(all.iter().any(|l| l.trim() == "1."), "{all:?}");
            assert!(all.iter().any(|l| l.trim() == "2."), "{all:?}");
            assert!(
                all.iter()
                    .any(|l| l.starts_with("openQuestions") && l.ends_with("none")),
                "{all:?}"
            );
        }
        let lines = value_lines(&value, 100, &pal);
        let all = texts(&lines);
        // The rationale body is indented two cells and keeps its line break.
        let at = all.iter().position(|l| l == "rationale").unwrap();
        assert!(all[at + 1].starts_with("  Store first"));
        assert!(all[at + 2].starts_with("  Show CLI changes."));
        // Scalars form an aligned table with the key in the muted colour.
        let key = find_span(&lines, "openQuestions");
        assert_eq!(key.style.fg, Some(pal.muted));
        let task_line = all.iter().find(|l| l.contains("Persist parsed")).unwrap();
        let verify_line = all.iter().find(|l| l.contains("cargo test store")).unwrap();
        assert_eq!(
            task_line.find("Persist").unwrap(),
            verify_line.find("cargo").unwrap()
        );
    }

    #[test]
    fn scalar_values_are_coloured() {
        let pal = pal();
        let lines = value_lines(
            &json!({"yes": true, "no": false, "count": 12, "name": "abc", "nothing": null}),
            40,
            &pal,
        );
        assert_eq!(find_span(&lines, "true").style.fg, Some(pal.success));
        assert_eq!(find_span(&lines, "false").style.fg, Some(pal.warning));
        assert_eq!(find_span(&lines, "12").style.fg, Some(pal.text));
        assert_eq!(find_span(&lines, "abc").style.fg, Some(pal.text));
        assert_eq!(find_span(&lines, "none").style.fg, Some(pal.muted));
        assert_eq!(find_span(&lines, "yes").style.fg, Some(pal.muted));
    }

    #[test]
    fn arrays_of_scalars_use_dash_lines() {
        let pal = pal();
        let lines = value_lines(&json!({"files": ["a.rs", "b.rs"]}), 40, &pal);
        assert_eq!(texts(&lines), vec!["files", "  - a.rs", "  - b.rs"]);
        let top = value_lines(&json!(["x", 2, true]), 40, &pal);
        assert_eq!(texts(&top), vec!["- x", "- 2", "- true"]);
    }

    #[test]
    fn arrays_of_objects_become_numbered_blocks() {
        let pal = pal();
        let lines = value_lines(&json!([{"id": "a", "n": 1}, {"id": "b", "n": 2}]), 40, &pal);
        assert_eq!(
            texts(&lines),
            vec!["1.", "   id  a", "   n   1", "", "2.", "   id  b", "   n   2"]
        );
    }

    #[test]
    fn long_strings_move_below_their_key() {
        let pal = pal();
        let lines = value_lines(
            &json!({"id": "x", "summary": "this string is far too long to sit beside its key in a narrow column"}),
            30,
            &pal,
        );
        let all = texts(&lines);
        assert_eq!(all[0], "id  x");
        assert_eq!(all[1], "summary");
        assert!(all[2..].iter().all(|l| l.starts_with("  ")), "{all:?}");
    }

    #[test]
    fn markdown_styles_heading_bold_list_code_and_link() {
        let pal = pal();
        let md = "# Big title\n\nSome **bold** words.\n\n- outer item\n  - inner item\n\n```rust\nlet x = 1;\n```\n\nSee [the docs](https://example.com/docs) now.";
        let lines = markdown_lines(md, 60, &pal);
        let all = texts(&lines);

        // Heading: bold accent, then a blank line.
        let heading = find_span(&lines, "Big title");
        assert_eq!(heading.style.fg, Some(pal.accent));
        assert!(heading.style.add_modifier.contains(Modifier::BOLD));
        assert_eq!(all[0], "Big title");
        assert_eq!(all[1], "");

        // Bold word keeps the bold modifier; the rest does not.
        let bold = find_span(&lines, "bold");
        assert_eq!(bold.content.as_ref(), "bold");
        assert!(bold.style.add_modifier.contains(Modifier::BOLD));
        assert_eq!(bold.style.fg, Some(pal.text));
        let plain = find_span(&lines, "words.");
        assert!(!plain.style.add_modifier.contains(Modifier::BOLD));

        // Nested list indents two cells per level.
        assert!(all.contains(&"• outer item".to_string()), "{all:?}");
        assert!(all.contains(&"  • inner item".to_string()), "{all:?}");

        // Code block: muted gutter, subtext text, verbatim.
        let code_at = all
            .iter()
            .position(|l| l == "│ let x = 1;")
            .expect("code line");
        let gutter = &lines[code_at].spans[0];
        assert_eq!(gutter.content.as_ref(), "│ ");
        assert_eq!(gutter.style.fg, Some(pal.muted));
        assert_eq!(lines[code_at].spans[1].style.fg, Some(pal.subtext));

        // Link: underlined accent text, then the URL in muted.
        let link = find_span(&lines, "docs");
        assert_eq!(link.style.fg, Some(pal.accent));
        assert!(link.style.add_modifier.contains(Modifier::UNDERLINED));
        let url = find_span(&lines, "https://example.com/docs");
        assert_eq!(url.style.fg, Some(pal.muted));
        assert!(all.last().unwrap().contains("(https://example.com/docs)"));

        // No blank line at either end.
        assert!(!all.first().unwrap().is_empty());
        assert!(!all.last().unwrap().is_empty());
    }

    #[test]
    fn inline_styles_emphasis_strike_and_code() {
        let pal = pal();
        let lines = markdown_lines("*soft* ~~gone~~ `code`", 60, &pal);
        assert!(find_span(&lines, "soft")
            .style
            .add_modifier
            .contains(Modifier::ITALIC));
        assert!(find_span(&lines, "gone")
            .style
            .add_modifier
            .contains(Modifier::CROSSED_OUT));
        assert_eq!(find_span(&lines, "code").style.fg, Some(pal.branch));
    }

    #[test]
    fn link_whose_text_is_the_url_has_no_suffix() {
        let pal = pal();
        let lines = markdown_lines("<https://example.com>", 60, &pal);
        assert_eq!(texts(&lines), vec!["https://example.com"]);
    }

    #[test]
    fn lists_quotes_rules_and_spacing() {
        let pal = pal();
        let md =
            "### Small\nfollows directly\n\n## Big\n\n1. one\n2. two\n\n> quoted\n\n---\n\nend";
        let lines = markdown_lines(md, 20, &pal);
        let all = texts(&lines);
        assert_eq!(
            all,
            vec![
                "Small",
                "follows directly",
                "",
                "Big",
                "",
                "1. one",
                "2. two",
                "",
                "▎ quoted",
                "",
                "─".repeat(20).as_str(),
                "",
                "end"
            ]
        );
        assert_eq!(lines[8].spans[0].style.fg, Some(pal.muted));
        assert_eq!(lines[8].spans[1].style.fg, Some(pal.subtext));
        assert_eq!(lines[10].spans[0].style.fg, Some(pal.muted));
    }

    #[test]
    fn list_continuation_lines_align_under_item_text() {
        let pal = pal();
        let lines = markdown_lines("- alpha beta gamma delta epsilon zeta eta theta", 16, &pal);
        let all = texts(&lines);
        assert!(all.len() >= 3);
        assert!(all[0].starts_with("• "));
        for l in &all[1..] {
            assert!(l.starts_with("  ") && !l.starts_with("   "), "{l:?}");
        }
        let ordered = texts(&markdown_lines(
            "1. alpha beta gamma delta epsilon",
            14,
            &pal,
        ));
        assert!(ordered[0].starts_with("1. "));
        assert!(ordered[1].starts_with("   "));
    }

    #[test]
    fn wrapping_keeps_styles_and_breaks_only_overlong_words() {
        let pal = pal();
        let lines = markdown_lines("**one two three four five six seven**", 12, &pal);
        let all = texts(&lines);
        assert_eq!(all, vec!["one two", "three four", "five six", "seven"]);
        for line in &lines {
            for span in &line.spans {
                assert!(span.style.add_modifier.contains(Modifier::BOLD));
            }
        }
        let long = markdown_lines(&format!("ab {} cd", "x".repeat(30)), 10, &pal);
        let all = texts(&long);
        assert_eq!(all[0], "ab");
        assert_eq!(all[1], "xxxxxxxxxx");
        assert_eq!(all[3], "xxxxxxxxxx");
        assert_eq!(all.last().unwrap(), "cd");
    }

    #[test]
    fn plain_text_keeps_single_newlines_and_strips_escapes() {
        let pal = pal();
        let lines = markdown_lines(
            "first line\nsecond \x1b[31mline\x1b[0m\n\nnew paragraph",
            40,
            &pal,
        );
        assert_eq!(
            texts(&lines),
            vec!["first line", "second line", "", "new paragraph"]
        );
    }

    #[test]
    fn code_blocks_are_cut_with_ellipsis_not_wrapped() {
        let pal = pal();
        let md = "```\nshort\nthis line is definitely wider than twenty cells\n```";
        let lines = markdown_lines(md, 20, &pal);
        let all = texts(&lines);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0], "│ short");
        assert!(all[1].starts_with("│ this line is "));
        assert!(all[1].ends_with('…'));
        assert_eq!(w(&all[1]), 20);
    }

    #[test]
    fn tables_align_columns_or_fall_back_to_header_value_lines() {
        let pal = pal();
        let md = "| name | note |\n|---|---|\n| alpha | first |\n| be | second one |";
        let wide = markdown_lines(md, 40, &pal);
        let all = texts(&wide);
        assert_eq!(all[0], "name   note");
        assert_eq!(all[1], "─────  ──────────");
        assert_eq!(all[2], "alpha  first");
        assert_eq!(all[3], "be     second one");
        assert!(wide[0]
            .spans
            .iter()
            .filter(|s| !s.content.trim().is_empty())
            .all(|s| s.style.add_modifier.contains(Modifier::BOLD)));

        let narrow = markdown_lines(md, 12, &pal);
        let all = texts(&narrow);
        assert_eq!(
            all,
            vec![
                "name: alpha",
                "note: first",
                "",
                "name: be",
                "note: second",
                "one"
            ]
        );
    }

    #[test]
    fn control_characters_never_reach_the_output() {
        let pal = pal();
        let lines = markdown_lines("a\u{9b}2J b \x1b]0;title\x07 c", 40, &pal);
        for l in texts(&lines) {
            assert!(!l.contains('\x1b') && !l.contains('\u{9b}') && !l.contains('\x07'));
        }
        let lines = value_lines(&json!({"k\x1b[2J": "v\x1b[31m"}), 40, &pal);
        for l in texts(&lines) {
            assert!(!l.contains('\x1b'));
        }
    }
}
