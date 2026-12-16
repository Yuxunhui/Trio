//! Read JSON without routing numbers through a JS Number or a floating point
//! type. Object members are also inspected *before* conversion to a map.
use serde::de::{Error, MapAccess, SeqAccess, Visitor};
use serde::{Deserializer, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::collections::HashSet;
use std::fmt;

const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_NODES: usize = 50_000;
const MAX_DEPTH: usize = 64;
const TOO_MANY: &str = "JSON 节点超过 50,000 个，请选取部分内容";

#[derive(Serialize)]
struct Node<'a> {
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    children: Option<Vec<Child<'a>>>,
}

#[derive(Serialize)]
struct Child<'a> {
    key: String,
    node: Node<'a>,
}

// Borrow each child's exact source range. In particular this preserves -0,
// exponent spelling, arbitrary length integers, and escaped string literals.
struct Members {
    remaining: usize,
}

impl<'de> Visitor<'de> for Members {
    type Value = Vec<(String, &'de RawValue)>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("JSON 对象或数组")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut fields = Vec::new();
        let mut keys = HashSet::new();
        while let Some(key) = map.next_key::<String>()? {
            if fields.len() >= self.remaining {
                return Err(A::Error::custom(TOO_MANY));
            }
            if !keys.insert(key.clone()) {
                let label: String = key.chars().take(64).collect();
                return Err(A::Error::custom(format!("对象中有重复的键 {label:?}")));
            }
            fields.push((key, map.next_value()?));
        }
        Ok(fields)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut items = Vec::new();
        while let Some(value) = seq.next_element()? {
            if items.len() >= self.remaining {
                return Err(A::Error::custom(TOO_MANY));
            }
            items.push((items.len().to_string(), value));
        }
        Ok(items)
    }
}

fn problem(input: &str, fragment: &str, message: &str, line: usize, column: usize) -> Value {
    // RawValue is borrowed from input. serde_json columns count UTF-8 bytes
    // from the start of that fragment, including for errors in nested data.
    let base = fragment.as_ptr() as usize - input.as_ptr() as usize;
    let offset = fragment
        .split_inclusive('\n')
        .take(line.saturating_sub(1))
        .map(str::len)
        .sum::<usize>();
    let pos = (base + offset + column.saturating_sub(1)).min(input.len());
    let before = &input[..input.floor_char_boundary(pos)];
    let line = before.bytes().filter(|&b| b == b'\n').count() + 1;
    let column = before.rsplit('\n').next().unwrap_or("").chars().count() + 1;
    json!({"ok": false, "error": message, "line": line, "column": column})
}

fn syntax_error(input: &str, fragment: &str, err: serde_json::Error) -> Value {
    let full = err.to_string();
    let suffix = format!(" at line {} column {}", err.line(), err.column());
    let message = match full.strip_suffix(&suffix).unwrap_or(&full) {
        "key must be a string" => "对象的键需要用双引号包裹",
        "trailing comma" => "最后一项后面多了逗号",
        "trailing characters" => "JSON 结束后还有多余内容",
        "expected value" | "EOF while parsing a value" => "这里缺少有效的 JSON 值",
        "expected ':'" => "键和值之间缺少冒号",
        "expected ',' or '}'" => "对象内缺少逗号或右花括号",
        "expected ',' or ']'" => "数组内缺少逗号或右方括号",
        "EOF while parsing an object" => "对象尚未闭合",
        "EOF while parsing a list" => "数组尚未闭合",
        "EOF while parsing a string" => "字符串尚未闭合",
        "invalid number" => "无效的数字",
        "invalid escape" => "字符串中有无效的转义",
        other => other,
    };
    problem(input, fragment, message, err.line(), err.column())
}

struct Output<'a> {
    input: &'a str,
    sort: bool,
    indent: usize,
    remaining: usize,
    compact: String,
    pretty: String,
    decoded: Option<String>,
}

impl<'a> Output<'a> {
    fn both(&mut self, text: &str) {
        self.compact.push_str(text);
        self.pretty.push_str(text);
    }

    fn newline(&mut self, depth: usize) {
        self.pretty.push('\n');
        self.pretty
            .extend(std::iter::repeat_n(' ', depth * self.indent));
    }

    fn emit(&mut self, raw: &'a RawValue, depth: usize) -> Result<Node<'a>, Value> {
        let src = raw.get();
        let first = src.as_bytes()[0];
        if !matches!(first, b'{' | b'[') {
            let kind = match first {
                b'"' => {
                    // RawValue skips string decoding. Reject malformed surrogate
                    // pairs here even when the string is inside a container.
                    let decoded: String = serde_json::from_str(src)
                        .map_err(|err| syntax_error(self.input, src, err))?;
                    if depth == 0 {
                        self.decoded = Some(decoded);
                    }
                    "string"
                }
                b't' | b'f' => "boolean",
                b'n' => "null",
                _ => "number",
            };
            self.both(src);
            return Ok(Node {
                kind,
                value: Some(src),
                children: None,
            });
        }
        if depth >= MAX_DEPTH {
            return Err(problem(self.input, src, "JSON 嵌套超过 64 层", 1, 1));
        }
        let object = first == b'{';
        let mut fields = serde_json::Deserializer::from_str(src)
            .deserialize_any(Members {
                remaining: self.remaining,
            })
            .map_err(|err| syntax_error(self.input, src, err))?;
        // Account for all siblings before descending so nested arrays can't
        // reserve more memory than the document-wide node budget.
        self.remaining -= fields.len();
        if object && self.sort {
            fields.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        }
        self.both(if object { "{" } else { "[" });
        let mut children = Vec::with_capacity(fields.len());
        for (key, value) in fields {
            if !children.is_empty() {
                self.both(",");
            }
            self.newline(depth + 1);
            if object {
                self.both(&serde_json::to_string(&key).expect("serializing a UTF-8 key"));
                self.both(":");
                self.pretty.push(' ');
            }
            let node = self.emit(value, depth + 1)?;
            children.push(Child { key, node });
        }
        if !children.is_empty() {
            self.newline(depth);
        }
        self.both(if object { "}" } else { "]" });
        Ok(Node {
            kind: if object { "object" } else { "array" },
            children: Some(children),
            value: None,
        })
    }
}

pub fn analyze(input: &str, indent: usize, sort: bool) -> Value {
    let input = input.strip_prefix('\u{feff}').unwrap_or(input);
    if input.len() > MAX_BYTES {
        return problem(input, input, "JSON 超过 2 MiB，请选取部分内容", 1, 1);
    }
    let raw = match serde_json::from_str::<&RawValue>(input) {
        Ok(raw) => raw,
        Err(err) => return syntax_error(input, input, err),
    };
    let mut out = Output {
        input,
        sort,
        indent: if indent == 4 { 4 } else { 2 },
        remaining: MAX_NODES - 1,
        pretty: String::with_capacity(input.len()),
        compact: String::with_capacity(input.len()),
        decoded: None,
    };
    match out.emit(raw, 0) {
        Ok(tree) => {
            let mut result = json!({
                "ok": true, "pretty": out.pretty, "compact": out.compact, "tree": tree
            });
            if let Some(decoded) = out.decoded {
                result["decoded"] = Value::String(decoded);
            }
            result
        }
        Err(err) => err,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_exact_literals_and_order() {
        let src = r#"{"id":184467440737095516162300,"a":[-0,1.00E+09,true,null,"中\u6587"]}"#;
        let x = analyze(src, 2, false);
        assert_eq!(x["compact"], src);
        assert_eq!(
            x["tree"]["children"][0]["node"]["value"],
            "184467440737095516162300"
        );
        let array = &x["tree"]["children"][1]["node"]["children"];
        assert_eq!(array[3]["key"], "3");
        assert_eq!(array[4]["node"]["value"], r#""中\u6587""#);
    }

    #[test]
    fn sorts_objects_recursively_and_never_sorts_arrays() {
        let x = analyze(r#"{"b":[{"z":2,"a":3},1],"a":{}}"#, 4, true);
        assert_eq!(x["compact"], r#"{"a":{},"b":[{"a":3,"z":2},1]}"#);
        assert!(x["pretty"].as_str().unwrap().contains("\n    \"a\": {}"));
        assert_eq!(x["tree"]["children"][0]["key"], "a");
    }

    #[test]
    fn decodes_one_layer_and_handles_bom() {
        let src = "\u{feff} \"{\\\"a\\\":1}\"";
        assert_eq!(analyze(src, 2, false)["decoded"], r#"{"a":1}"#);
        assert_eq!(analyze("false", 2, false)["tree"]["kind"], "boolean");
    }

    #[test]
    fn rejects_duplicate_escaped_key_at_nested_location() {
        let x = analyze("{\n  \"中\": {\"a\":1,\"\\u0061\":2}}", 2, false);
        assert_eq!(x["ok"], false);
        assert_eq!(x["line"], 2);
        assert!(x["error"].as_str().unwrap().contains("重复"));
        assert_eq!(analyze(r#"{"a":1,"b":{"a":2}}"#, 2, false)["ok"], true);
    }

    #[test]
    fn reports_unicode_columns_and_rejects_malformed_and_deep_input() {
        let x = analyze("{\n\"中文\": ?}", 2, false);
        assert_eq!(x["line"], 2);
        assert_eq!(x["column"], 7);
        for src in ["", "false true", "[1,]", r#"["\ud800"]"#, "012"] {
            assert_eq!(analyze(src, 2, false)["ok"], false, "{src}");
        }
        let nested = format!("{}0{}", "[".repeat(65), "]".repeat(65));
        assert_eq!(analyze(&nested, 2, false)["ok"], false);
        let many = format!("[{}0]", "0,".repeat(MAX_NODES));
        assert_eq!(analyze(&many, 2, false)["ok"], false);
    }

    #[test]
    fn renders_full_supported_depth() {
        let src = format!("{}0{}", "[".repeat(MAX_DEPTH), "]".repeat(MAX_DEPTH));
        let result = analyze(&src, 2, false);
        assert_eq!(result["compact"], src);
        assert!(result.to_string().contains("\"kind\":\"number\""));
    }
}
