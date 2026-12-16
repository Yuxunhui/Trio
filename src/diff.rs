//! Align lines first, then highlight differing grapheme clusters within
//! replacements. Normalization only affects matching, never the displayed text.
use serde::Serialize;
use serde_json::{json, Value};
use similar::{capture_diff_slices_deadline, Algorithm, DiffTag, DiffableStr};
use std::borrow::Cow;
use std::ops::Range;
use std::time::{Duration, Instant};

const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_LINES: usize = 10_000;
const INLINE_BYTES: usize = 32 * 1024;
const INLINE_PARTS: usize = 32_000;

#[derive(Serialize)]
struct Part<'a> {
    text: &'a str,
    changed: bool,
}

#[derive(Serialize)]
struct Row<'a> {
    kind: &'static str,
    left: Option<usize>,
    right: Option<usize>,
    a: Vec<Part<'a>>,
    b: Vec<Part<'a>>,
}

fn whole(text: &str, changed: bool) -> Vec<Part<'_>> {
    vec![Part { text, changed }]
}

fn lines(text: &str) -> Vec<&str> {
    if text.is_empty() {
        return Vec::new();
    }
    // Keep the final empty line when the text ends with a newline.
    text.split('\n').take(MAX_LINES + 1).collect()
}

struct Options {
    ignore_space: bool,
    ignore_case: bool,
}

impl Options {
    fn key<'a>(&self, src: &'a str) -> Cow<'a, str> {
        let mut key = Cow::Borrowed(src);
        if self.ignore_space && src.contains(char::is_whitespace) {
            key = Cow::Owned(src.chars().filter(|c| !c.is_whitespace()).collect());
        }
        if self.ignore_case {
            key = Cow::Owned(key.chars().flat_map(char::to_lowercase).collect());
        }
        key
    }

    fn tokens<'a>(&self, text: &'a str) -> (Vec<Cow<'a, str>>, Vec<Range<usize>>) {
        let mut keys = Vec::new();
        let mut ranges = Vec::new();
        let mut pos = 0;
        for cluster in text.tokenize_graphemes() {
            let start = pos;
            pos += cluster.len();
            let key = self.key(cluster);
            if !key.is_empty() {
                keys.push(key);
                ranges.push(start..pos);
            }
        }
        (keys, ranges)
    }
}

// Convert changed token offsets back to continuous slices of the original
// string. Ignored whitespace is left in place, unmarked on both sides.
fn highlight(text: &str, changed: impl Iterator<Item = Range<usize>>) -> Vec<Part<'_>> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut end = 0;
    for range in changed {
        if range.start != end {
            if end > start {
                parts.push(Part {
                    text: &text[start..end],
                    changed: true,
                });
            }
            parts.push(Part {
                text: &text[end..range.start],
                changed: false,
            });
            start = range.start;
        }
        end = range.end;
    }
    if end > start {
        parts.push(Part {
            text: &text[start..end],
            changed: true,
        });
    }
    if end < text.len() || parts.is_empty() {
        parts.push(Part {
            text: &text[end..],
            changed: false,
        });
    }
    parts
}

// Bound both CPU work and output fragmentation for large, unrelated files.
// When the budget runs out, preserve full rows and mark whole replacements.
struct Inline {
    deadline: Instant,
    remaining: usize,
    coarse: bool,
}

impl Inline {
    fn compare<'a>(
        &mut self,
        left: &'a str,
        right: &'a str,
        opt: &Options,
    ) -> (Vec<Part<'a>>, Vec<Part<'a>>) {
        let now = Instant::now();
        if left.len() + right.len() <= INLINE_BYTES && self.remaining > 0 && now < self.deadline {
            let (a, ai) = opt.tokens(left);
            let (b, bi) = opt.tokens(right);
            let until = self.deadline.min(now + Duration::from_millis(15));
            let ops = capture_diff_slices_deadline(Algorithm::Myers, &a, &b, Some(until));
            let changes = ops.iter().filter(|op| op.tag() != DiffTag::Equal);
            let l = highlight(
                left,
                changes
                    .clone()
                    .flat_map(|op| ai[op.old_range()].iter().cloned()),
            );
            let r = highlight(
                right,
                changes.flat_map(|op| bi[op.new_range()].iter().cloned()),
            );
            if l.len() + r.len() <= self.remaining {
                self.remaining -= l.len() + r.len();
                return (l, r);
            }
            self.remaining = 0;
        }
        self.coarse = true;
        (whole(left, true), whole(right, true))
    }
}

pub fn compare(left: &str, right: &str, ignore_space: bool, ignore_case: bool) -> Value {
    if left.len().max(right.len()) > MAX_BYTES {
        return json!({"ok":false, "error":"每侧最多对比 2 MiB 文本，请选取部分内容"});
    }
    let old = left.replace("\r\n", "\n").replace('\r', "\n");
    let new = right.replace("\r\n", "\n").replace('\r', "\n");
    let a = lines(&old);
    let b = lines(&new);
    if a.len().max(b.len()) > MAX_LINES {
        return json!({"ok":false, "error":"每侧最多对比 10,000 行，请选取部分内容"});
    }
    let opt = Options {
        ignore_space,
        ignore_case,
    };
    let keys_a: Vec<_> = a.iter().map(|s| opt.key(s)).collect();
    let keys_b: Vec<_> = b.iter().map(|s| opt.key(s)).collect();
    let until = Instant::now() + Duration::from_millis(180);
    let ops = capture_diff_slices_deadline(Algorithm::Myers, &keys_a, &keys_b, Some(until));
    let mut inline = Inline {
        deadline: Instant::now() + Duration::from_millis(180),
        remaining: INLINE_PARTS,
        coarse: false,
    };
    let mut rows = Vec::with_capacity(a.len().max(b.len()));
    let (mut added, mut removed, mut modified) = (0, 0, 0);
    for op in ops {
        let (tag, old, new) = op.as_tag_tuple();
        for offset in 0..old.len().max(new.len()) {
            let l = (offset < old.len()).then_some(old.start + offset);
            let r = (offset < new.len()).then_some(new.start + offset);
            let (kind, left_parts, right_parts) = match (l, r) {
                (Some(i), Some(j)) if tag == DiffTag::Equal || keys_a[i] == keys_b[j] => {
                    ("same", whole(a[i], false), whole(b[j], false))
                }
                (Some(i), Some(j)) => {
                    modified += 1;
                    let (p, q) = inline.compare(a[i], b[j], &opt);
                    ("mod", p, q)
                }
                (Some(i), None) => {
                    removed += 1;
                    ("del", whole(a[i], true), vec![])
                }
                (None, Some(j)) => {
                    added += 1;
                    ("add", vec![], whole(b[j], true))
                }
                (None, None) => unreachable!(),
            };
            rows.push(Row {
                kind,
                left: l.map(|i| i + 1),
                right: r.map(|i| i + 1),
                a: left_parts,
                b: right_parts,
            });
        }
    }
    json!({
        "ok": true, "rows": rows, "added": added,
        "removed": removed, "modified": modified, "coarse": inline.coarse
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn content(parts: &Value, changed_only: bool) -> String {
        parts
            .as_array()
            .unwrap()
            .iter()
            .filter(|p| !changed_only || p["changed"] == true)
            .map(|p| p["text"].as_str().unwrap())
            .collect()
    }

    #[test]
    fn pairs_changes_and_aligns_line_numbers() {
        let x = compare("a\nb\nc\nd\nend", "a\nx\nd\ne\nend", false, false);
        assert_eq!(x["added"], 1);
        assert_eq!(x["removed"], 1);
        assert_eq!(x["modified"], 1);
        let rows = &x["rows"];
        assert_eq!(rows[1]["kind"], "mod");
        assert_eq!(rows[2]["kind"], "del");
        assert!(rows[2]["right"].is_null());
        assert_eq!(rows[3]["left"], 4);
        assert_eq!(rows[3]["right"], 3);
        assert_eq!(rows[4]["kind"], "add");
        assert!(rows[4]["left"].is_null());
    }

    #[test]
    fn respects_grapheme_boundaries() {
        let x = compare("你好👩🏽‍💻！", "你好👩🏻‍💻！", false, false);
        assert_eq!(content(&x["rows"][0]["a"], true), "👩🏽‍💻");
        assert_eq!(content(&x["rows"][0]["b"], true), "👩🏻‍💻");
    }

    #[test]
    fn normalized_matching_keeps_source_and_marks_only_real_edits() {
        let x = compare("  A b\tＣ\r\nA x中 Z", "abｃ\na y 中z", true, true);
        assert_eq!(x["rows"][0]["kind"], "same");
        assert_eq!(content(&x["rows"][0]["a"], false), "  A b\tＣ");
        assert_eq!(content(&x["rows"][1]["a"], true), "x");
        assert_eq!(content(&x["rows"][1]["b"], true), "y");
        assert_eq!(content(&x["rows"][1]["b"], false), "a y 中z");
    }

    #[test]
    fn empty_input_line_endings_and_trailing_blanks() {
        assert_eq!(compare("", "", false, false)["rows"], json!([]));
        assert_eq!(compare("", "a", false, false)["added"], 1);
        assert_eq!(compare("a\n", "a", false, false)["removed"], 1);
        let x = compare("a\r\n\rb", "a\n\nb", false, false);
        assert_eq!(x["rows"][1]["kind"], "same");
        assert_eq!(x["modified"], 0);
    }

    #[test]
    fn oversized_input_and_coarse_highlighting() {
        assert_eq!(
            compare(&"\n".repeat(MAX_LINES), "", false, false)["ok"],
            false
        );
        assert_eq!(
            compare("", &"x".repeat(MAX_BYTES + 1), false, false)["ok"],
            false
        );
        let src = "界".repeat(INLINE_BYTES);
        let x = compare(&src, "另一行", false, false);
        assert_eq!(x["coarse"], true);
        assert_eq!(content(&x["rows"][0]["a"], true), src);
    }
}
