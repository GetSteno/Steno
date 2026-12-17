//! `steno:` addresses in note bodies: the grammar and the scanner (`docs/contracts.md` §9, Note
//! references). A link that does not match is ordinary text, never an error. The TypeScript mirror
//! (`app/ui/src/lib/references.ts`) is checked against the same tables
//! (`fixtures/references/`).

use std::ops::Range;

use crate::model::{LinkKind, LinkRef};
use crate::paths::valid_meeting_id;

/// Longest whole destination, in bytes.
const MAX_ADDRESS: usize = 512;
/// Longest raw label, in bytes.
const MAX_LABEL: usize = 1_000;
/// Longest person key, in characters, once decoded.
const MAX_PERSON: usize = 200;

/// A reference found in a body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Reference {
    pub link: LinkRef,
    pub embed: bool,
    /// The label, unescaped.
    pub label: String,
    /// The whole `![label](dest)` (or `[label](dest)`).
    pub span: Range<usize>,
    /// The raw text between the brackets.
    pub label_span: Range<usize>,
}

fn kind_of(name: &str) -> Option<LinkKind> {
    LinkKind::ALL.into_iter().find(|k| k.as_str() == name)
}

/// A positive decimal id: digits only, no leading zero, within `i64`.
fn valid_id(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit()) && s.parse::<i64>().is_ok()
}

fn hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hi = hex(*bytes.get(i + 1)?)?;
            let lo = hex(*bytes.get(i + 2)?)?;
            out.push(hi << 4 | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[cfg_attr(not(test), expect(dead_code, reason = "first used by the commands of the references work"))]
fn percent_encode(s: &str) -> String {
    const DIGITS: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(b));
        } else {
            out.push('%');
            out.push(char::from(DIGITS[usize::from(b >> 4)]));
            out.push(char::from(DIGITS[usize::from(b & 15)]));
        }
    }
    out
}

/// Whether `target` is the canonical, valid target of `kind`.
fn valid_target(kind: LinkKind, target: &str) -> bool {
    match kind {
        LinkKind::Note | LinkKind::Extract | LinkKind::Project => valid_id(target),
        LinkKind::Meeting => valid_meeting_id(target),
        LinkKind::Action | LinkKind::Decision => target.split_once('/').is_some_and(|(m, id)| valid_meeting_id(m) && valid_id(id)),
        LinkKind::Person => {
            let n = target.chars().count();
            (1..=MAX_PERSON).contains(&n) && !target.chars().any(char::is_control)
        }
    }
}

/// Parses a whole link destination (`steno:meeting/…`). `None` when it is not a valid address.
pub(crate) fn parse_address(dest: &str) -> Option<LinkRef> {
    if dest.len() > MAX_ADDRESS {
        return None;
    }
    let rest = dest.strip_prefix("steno:")?;
    let (kind, raw) = rest.split_once('/')?;
    let kind = kind_of(kind)?;
    let target = if kind == LinkKind::Person { percent_decode(raw)? } else { raw.to_owned() };
    if valid_target(kind, &target) { Some(LinkRef { kind, target }) } else { None }
}

#[cfg_attr(not(test), expect(dead_code, reason = "first used by the commands of the references work"))]
/// The address of a reference: the inverse of [`parse_address`].
pub(crate) fn address(r: &LinkRef) -> String {
    let target = if r.kind == LinkKind::Person { percent_encode(&r.target) } else { r.target.clone() };
    format!("steno:{}/{target}", r.kind.as_str())
}

#[cfg_attr(not(test), expect(dead_code, reason = "first used by the commands of the references work"))]
/// Whether the target of a reference given by an API client fits the grammar, and its address
/// stays within the length limit.
pub(crate) fn checked_link(r: &LinkRef) -> bool {
    parse_address(&address(r)).as_ref() == Some(r)
}

#[cfg_attr(not(test), expect(dead_code, reason = "first used by the commands of the references work"))]
/// Puts a backslash before `\`, `[` and `]`.
pub(crate) fn escape_label(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '\\' | '[' | ']') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn unescape_label(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\'
            && let Some(&n) = chars.peek()
            && n.is_ascii_punctuation()
        {
            out.push(n);
            chars.next();
        } else {
            out.push(c);
        }
    }
    out
}

const NO_MATCH: usize = usize::MAX;

/// For each `[` of the line that a backslash does not escape, the offset of its matching `]`
/// (`NO_MATCH` when none). One pass, so a long line of brackets stays linear. `\` escapes the next
/// ASCII punctuation character.
fn bracket_matches(line: &str) -> Vec<usize> {
    let bytes = line.as_bytes();
    let mut matches = vec![NO_MATCH; bytes.len()];
    let mut open = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if bytes.get(i + 1).is_some_and(u8::is_ascii_punctuation) => i += 1,
            b'[' => open.push(i),
            b']' => {
                if let Some(o) = open.pop() {
                    matches[o] = i;
                }
            }
            _ => {}
        }
        i += 1;
    }
    matches
}

/// Tries to read a reference whose `[` is at `open` (`start` is the `!` when embedded), in `line`
/// (which starts at `line_start` in the body); `close` is the matching `]`. Returns it and the end
/// offset in `line`. The destination is searched within its length limit only.
fn parse_at(line: &str, line_start: usize, start: usize, open: usize, close: usize, embed: bool) -> Option<(Reference, usize)> {
    let bytes = line.as_bytes();
    let label_start = open + 1;
    if close == NO_MATCH || close - label_start > MAX_LABEL || *bytes.get(close + 1)? != b'(' {
        return None;
    }
    let dest_start = close + 2;
    let window = bytes.get(dest_start..)?;
    let window = &window[..window.len().min(MAX_ADDRESS + 1)];
    let mut dest_len = None;
    for (n, &b) in window.iter().enumerate() {
        match b {
            b')' => {
                dest_len = Some(n);
                break;
            }
            b'(' | b'<' | b'>' | b' ' | b'\t' | b'\r' | 0x0b | 0x0c => return None,
            _ => {}
        }
    }
    let dest_len = dest_len?;
    let dest = &line[dest_start..dest_start + dest_len];
    if dest.chars().any(char::is_whitespace) {
        return None;
    }
    let link = parse_address(dest)?;
    let end = dest_start + dest_len + 1;
    let raw = &line[label_start..close];
    Some((
        Reference {
            link,
            embed,
            label: unescape_label(raw),
            span: line_start + start..line_start + end,
            label_span: line_start + label_start..line_start + close,
        },
        end,
    ))
}

/// The fence a line opens: its character and run length.
fn fence_open(line: &str) -> Option<(u8, usize)> {
    let trimmed = line.trim_start_matches(' ');
    if line.len() - trimmed.len() > 3 {
        return None;
    }
    let c = *trimmed.as_bytes().first()?;
    if c != b'`' && c != b'~' {
        return None;
    }
    let run = trimmed.bytes().take_while(|&b| b == c).count();
    if run < 3 || (c == b'`' && trimmed[run..].contains('`')) {
        return None;
    }
    Some((c, run))
}

fn fence_close(line: &str, fence: (u8, usize)) -> bool {
    let trimmed = line.trim_start_matches(' ');
    if line.len() - trimmed.len() > 3 {
        return false;
    }
    let run = trimmed.bytes().take_while(|&b| b == fence.0).count();
    run >= fence.1 && trimmed[run..].trim().is_empty()
}

/// The starts of the maximal backtick runs of the line, by run length (in increasing order), so a
/// code span's closer is found without scanning the line again.
fn backtick_runs(line: &str) -> std::collections::HashMap<usize, Vec<usize>> {
    let bytes = line.as_bytes();
    let mut runs: std::collections::HashMap<usize, Vec<usize>> = std::collections::HashMap::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let n = bytes[i..].iter().take_while(|&&b| b == b'`').count();
            runs.entry(n).or_default().push(i);
            i += n;
        } else {
            i += 1;
        }
    }
    runs
}

fn scan_line(line: &str, line_start: usize, out: &mut Vec<Reference>) {
    let bytes = line.as_bytes();
    let matches = bracket_matches(line);
    let runs = backtick_runs(line);
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if bytes.get(i + 1).is_some_and(u8::is_ascii_punctuation) => i += 2,
            b'`' => {
                let n = bytes[i..].iter().take_while(|&&b| b == b'`').count();
                let after = i + n;
                let at = runs.get(&n).map_or(0, |starts| starts.partition_point(|&s| s < after));
                i = match runs.get(&n).and_then(|starts| starts.get(at)) {
                    Some(&closer) => closer + n,
                    None => after,
                };
            }
            b'!' if bytes.get(i + 1) == Some(&b'[') => {
                if let Some((r, end)) = parse_at(line, line_start, i, i + 1, matches[i + 1], true) {
                    out.push(r);
                    i = end;
                } else {
                    i += 1;
                }
            }
            b'[' => {
                if let Some((r, end)) = parse_at(line, line_start, i, i, matches[i], false) {
                    out.push(r);
                    i = end;
                } else {
                    i += 1;
                }
            }
            _ => i += 1,
        }
    }
}

/// The references of a body, in document order. Fenced code blocks and inline code are skipped.
pub(crate) fn references(body: &str) -> Vec<Reference> {
    let mut out = Vec::new();
    let mut fence: Option<(u8, usize)> = None;
    let mut offset = 0;
    for raw in body.split_inclusive('\n') {
        let line = raw.strip_suffix('\n').unwrap_or(raw);
        match fence {
            Some(f) => {
                if fence_close(line, f) {
                    fence = None;
                }
            }
            None => match fence_open(line) {
                Some(f) => fence = Some(f),
                None => scan_line(line, offset, &mut out),
            },
        }
        offset += raw.len();
    }
    out
}

/// Replaces each reference's span by what `f` returns; everything else is unchanged.
pub(crate) fn rewrite_references(body: &str, mut f: impl FnMut(&Reference) -> String) -> String {
    let mut out = String::with_capacity(body.len());
    let mut last = 0;
    for r in references(body) {
        out.push_str(&body[last..r.span.start]);
        out.push_str(&f(&r));
        last = r.span.end;
    }
    out.push_str(&body[last..]);
    out
}

/// The body with every reference replaced by its unescaped label, for search.
pub(crate) fn search_text(body: &str) -> String {
    rewrite_references(body, |r| r.label.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Target {
        kind: LinkKind,
        target: String,
    }

    #[derive(Deserialize)]
    struct AddressCase {
        address: String,
        #[serde(rename = "ref")]
        link: Option<Target>,
    }

    #[derive(Deserialize)]
    struct RefCase {
        label: String,
        kind: LinkKind,
        target: String,
        embed: bool,
    }

    #[derive(Deserialize)]
    struct BodyCase {
        body: String,
        refs: Vec<RefCase>,
        search_text: String,
    }

    #[test]
    fn addresses_match_the_shared_table() {
        let cases: Vec<AddressCase> = serde_json::from_str(include_str!("../../../../fixtures/references/addresses.json")).unwrap();
        assert!(cases.len() >= 20);
        for c in cases {
            let want = c.link.map(|t| LinkRef { kind: t.kind, target: t.target });
            let got = parse_address(&c.address);
            assert_eq!(got, want, "{}", c.address);
            if let Some(r) = got {
                assert_eq!(address(&r), c.address);
                assert!(checked_link(&r));
            }
        }
    }

    #[test]
    fn bodies_match_the_shared_table() {
        let cases: Vec<BodyCase> = serde_json::from_str(include_str!("../../../../fixtures/references/bodies.json")).unwrap();
        for c in cases {
            let got: Vec<(String, LinkKind, String, bool)> =
                references(&c.body).into_iter().map(|r| (r.label, r.link.kind, r.link.target, r.embed)).collect();
            let want: Vec<(String, LinkKind, String, bool)> = c.refs.into_iter().map(|r| (r.label, r.kind, r.target, r.embed)).collect();
            assert_eq!(got, want, "{:?}", c.body);
            assert_eq!(search_text(&c.body), c.search_text, "{:?}", c.body);
        }
    }

    #[test]
    fn spans_cover_the_whole_link_and_the_raw_label() {
        let body = "voir [A\\]](steno:note/1) puis";
        let r = &references(body)[0];
        assert_eq!(r.span, 5..24);
        assert_eq!(&body[r.span.clone()], "[A\\]](steno:note/1)");
        assert_eq!(&body[r.label_span.clone()], "A\\]");
        let body = "é ![x](steno:extract/7)";
        let r = &references(body)[0];
        assert_eq!(&body[r.span.clone()], "![x](steno:extract/7)");
        assert_eq!(&body[r.label_span.clone()], "x");
    }

    #[test]
    fn escape_then_parse_round_trips() {
        for s in ["Budget [v2]", "a\\b", "][", "Budget [v2] \\ brouillon"] {
            let body = format!("[{}](steno:note/1)", escape_label(s));
            assert_eq!(references(&body)[0].label, s);
        }
    }

    #[test]
    fn rewrite_replaces_only_references() {
        let out = rewrite_references("x [a](steno:note/1) [b](https://e.org)", |r| r.label.clone());
        assert_eq!(out, "x a [b](https://e.org)");
    }

    #[test]
    fn long_lines_stay_fast() {
        let started = std::time::Instant::now();
        for unit in ["[a](x", "[", "[a]("] {
            let body = unit.repeat((1 << 20) / unit.len());
            assert!(references(&body).is_empty());
            assert_eq!(search_text(&body), body);
        }
        let body = "[a](steno:note/1)".repeat(60_000);
        assert_eq!(references(&body).len(), 60_000);
        let mut body = String::new();
        for n in 1..=1_000 {
            body.push_str(&"`".repeat(n));
            body.push('x');
        }
        body.push_str(&"y".repeat((1 << 20) - body.len()));
        assert!(references(&body).is_empty());
        assert_eq!(search_text(&body), body);
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
    }

    #[test]
    fn limits_hold() {
        let long_label = "a".repeat(1_001);
        assert!(references(&format!("[{long_label}](steno:note/1)")).is_empty());
        let ok_label = "a".repeat(1_000);
        assert_eq!(references(&format!("[{ok_label}](steno:note/1)")).len(), 1);
        assert!(!checked_link(&LinkRef { kind: LinkKind::Note, target: "012".into() }));
        assert!(!checked_link(&LinkRef { kind: LinkKind::Person, target: "é".repeat(201) }));
        assert!(!checked_link(&LinkRef { kind: LinkKind::Person, target: "é".repeat(100) + "é".repeat(100).as_str() }));
    }
}
