//! Replay synthetic inputs against independent references.
//! Run all cases with: cargo test replay -- --include-ignored --nocapture
use crate::{diff, json};
use serde::Deserialize;
use serde_json::Value;
use std::process::Command;

#[derive(Deserialize)]
struct Case {
    input: String,
    indent: usize,
    ok: bool,
    compact: Option<String>,
    pretty: Option<String>,
}

#[derive(Deserialize)]
struct Reference {
    engine: String,
    valid: Vec<Case>,
    invalid: Vec<Case>,
    differences: Vec<Case>,
}

#[test]
#[ignore = "optional JSON comparison requires a local Node.js executable"]
fn json_against_node() {
    let run = Command::new("node")
        .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/reference.mjs"))
        .output()
        .expect("Node.js is needed only for the optional JSON replay");
    assert!(
        run.status.success(),
        "{}",
        String::from_utf8_lossy(&run.stderr)
    );
    let cases: Reference = serde_json::from_slice(&run.stdout).expect("Node reference output");
    assert_eq!((cases.valid.len(), cases.invalid.len()), (160, 32));

    for (i, case) in cases.valid.iter().chain(&cases.invalid).enumerate() {
        let got = json::analyze(&case.input, case.indent, false);
        let id = format!(
            "JSON sample {i}, indent {}, input {:?}",
            case.indent, case.input
        );
        assert_eq!(got["ok"], case.ok, "{id}");
        if case.ok {
            assert_eq!(got["compact"].as_str(), case.compact.as_deref(), "{id}");
            assert_eq!(got["pretty"].as_str(), case.pretty.as_deref(), "{id}");
        } else {
            assert!(got["error"].as_str().is_some_and(|s| !s.is_empty()), "{id}");
            assert!(got["line"].as_u64().unwrap() > 0, "{id}");
            assert!(got["column"].as_u64().unwrap() > 0, "{id}");
        }
    }

    // Known differences are checked explicitly, never counted as agreements.
    // Each option is the expected compact output, or None for rejection.
    let expected = [
        (
            "long integer",
            Some("9007199254740992"),
            Some("9007199254740993"),
        ),
        ("negative zero", Some("0"), Some("-0")),
        ("exponent spelling", Some("1000000000"), Some("1.00E+09")),
        ("duplicate key", Some(r#"{"a":2}"#), None),
        (
            "numeric key order",
            Some(r#"{"2":"a","5":"z"}"#),
            Some(r#"{"5":"z","2":"a"}"#),
        ),
        (
            "Unicode escapes",
            Some(r#""中文""#),
            Some(r#""\u4e2d\u6587""#),
        ),
        ("UTF-8 BOM", None, Some(r#"{"ok":true}"#)),
        ("unpaired surrogate", Some(r#""\ud800""#), None),
    ];
    assert_eq!(cases.differences.len(), expected.len());
    for (case, (label, node, trio)) in cases.differences.iter().zip(expected) {
        let got = json::analyze(&case.input, case.indent, false);
        assert_eq!(case.ok, node.is_some(), "Node {label}");
        assert_eq!(case.compact.as_deref(), node, "Node {label}");
        assert_eq!(got["ok"], trio.is_some(), "Trio {label}");
        assert_eq!(got["compact"].as_str(), trio, "Trio {label}");
    }
    println!(
        "Node {}: 160 matching formats, 32 matching rejections, 8 verified differences",
        cases.engine
    );
}

// Reconstruct each side solely from the rendered fragments and line numbers.
// Ignore flags may change matching, but must not rewrite the source text.
fn check_side(rows: &[Value], number: &str, parts: &str, source: &str) {
    let mut lines = Vec::new();
    for row in rows {
        let fragments = row[parts].as_array().unwrap();
        if row[number].is_null() {
            assert!(fragments.is_empty());
            continue;
        }
        assert_eq!(row[number], lines.len() + 1);
        let line: String = fragments
            .iter()
            .map(|p| p["text"].as_str().unwrap())
            .collect();
        lines.push(line);
    }
    let normalized = source.replace("\r\n", "\n").replace('\r', "\n");
    assert_eq!(lines.is_empty(), normalized.is_empty());
    assert_eq!(lines.join("\n"), normalized);
}

#[test]
fn diff_round_trips_both_sides() {
    let samples = [
        "",
        "\n",
        "一\n\n三\n",
        "一\r\n三\r\n三",
        "一\r三\r",
        "Ab \tC\n👩🏽‍💻",
        "aBc\n👩🏻‍💻",
        "e\u{301}\n\0\n\"<x>\"",
    ];
    let mut count = 0;
    for left in samples {
        for right in samples {
            for (space, case) in [(false, false), (true, false), (false, true), (true, true)] {
                let got = diff::compare(left, right, space, case);
                assert_eq!(got["ok"], true);
                let rows = got["rows"].as_array().unwrap();
                check_side(rows, "left", "a", left);
                check_side(rows, "right", "b", right);
                for (kind, field) in [("add", "added"), ("del", "removed"), ("mod", "modified")] {
                    assert_eq!(
                        got[field],
                        rows.iter().filter(|r| r["kind"] == kind).count()
                    );
                }
                count += 1;
            }
        }
    }
    assert_eq!(count, 256);
    println!(
        "Diff: {count} comparisons reconstructed both source texts after newline normalization"
    );
}
