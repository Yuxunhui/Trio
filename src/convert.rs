//! Conversions operate on the validated JSON tree or decoded query strings.
//! Numeric literals never pass through JavaScript's floating-point type.
use crate::json::analyze;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

const MAX_INPUT: usize = 2 * 1024 * 1024;
const MAX_OUTPUT: usize = 16 * 1024 * 1024;
const OUTPUT_LIMIT: &str = "转换结果超过 16 MiB，请选取部分内容";
type Conversion<T> = Result<T, &'static str>;

// Treat comments as whitespace, including between adjacent tokens. Simply
// deleting the span would silently make 1/*...*/2 into the number 12.
fn uncomment(input: &str) -> Conversion<String> {
    let mut output = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    let mut quoted = false;
    while let Some(ch) = chars.next() {
        match ch {
            '\\' if quoted => {
                output.push(ch);
                if let Some(escaped) = chars.next() {
                    output.push(escaped);
                }
            }
            '"' => {
                quoted = !quoted;
                output.push(ch);
            }
            '/' if !quoted && chars.peek() == Some(&'/') => {
                chars.next();
                output.push(' ');
                for c in chars.by_ref() {
                    if matches!(c, '\n' | '\r') {
                        output.push(c);
                        break;
                    }
                }
            }
            '/' if !quoted && chars.peek() == Some(&'*') => {
                chars.next();
                output.push(' ');
                loop {
                    match chars.next() {
                        Some('*') if chars.peek() == Some(&'/') => {
                            chars.next();
                            break;
                        }
                        Some(c @ ('\r' | '\n')) => output.push(c),
                        Some(_) => {}
                        None => return Err("块注释缺少结束符 */"),
                    }
                }
            }
            _ => output.push(ch),
        }
    }
    Ok(output)
}

fn decode_component(text: &str) -> Conversion<String> {
    let mut bytes = text.bytes();
    let mut out = Vec::with_capacity(text.len());
    while let Some(b) = bytes.next() {
        match b {
            b'+' => out.push(b' '),
            b'%' => {
                let mut digit = || {
                    bytes
                        .next()
                        .and_then(|v| (v as char).to_digit(16))
                        .ok_or("URL 参数中的 % 后面需要两个十六进制数字")
                };
                out.push(((digit()? << 4) | digit()?) as u8);
            }
            _ => out.push(b),
        }
    }
    String::from_utf8(out).map_err(|_| "URL 参数不是有效的 UTF-8 编码")
}

fn params(input: &str) -> Conversion<String> {
    let text = input.trim().split('#').next().unwrap_or_default();
    let query = match text.split_once('?') {
        Some((prefix, query)) if !prefix.contains(['=', '&']) => query,
        _ if text.contains('=') || text.contains('&') => text,
        _ => return Err("请输入带查询参数的 URL 或 key=value 形式的参数"),
    };
    let mut object = Map::new();
    for (index, pair) in query.split('&').filter(|s| !s.is_empty()).enumerate() {
        if index >= 50_000 {
            return Err("URL 参数超过 50,000 项，请选取部分内容");
        }
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        // Match the original plugin: repeated decoded keys use the last value.
        object.insert(
            decode_component(key)?,
            Value::String(decode_component(value)?),
        );
    }
    if object.is_empty() {
        return Err("没有找到 URL 查询参数");
    }
    serde_json::to_string_pretty(&object).map_err(|_| "无法转换 URL 参数")
}

fn xml_escape(out: &mut String, input: &str, attribute: bool) -> Conversion<()> {
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\r' => out.push_str("&#13;"),
            '\n' if attribute => out.push_str("&#10;"),
            '\t' if attribute => out.push_str("&#9;"),
            '\t' | '\n' => out.push(ch),
            '\0'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => {
                return Err("JSON 包含 XML 1.0 无法表示的控制字符")
            }
            _ => out.push(ch),
        }
    }
    Ok(())
}

fn tag_name(key: &str) -> bool {
    let initial =
        |c: char| c == '_' || c.is_ascii_alphabetic() || matches!(c, '\u{4e00}'..='\u{9fff}');
    let mut chars = key.chars();
    chars.next().is_some_and(initial)
        && chars.all(|c| initial(c) || c.is_ascii_digit() || matches!(c, '.' | '-'))
        && !key.get(..3).is_some_and(|s| s.eq_ignore_ascii_case("xml"))
}

fn children(node: &Value) -> &[Value] {
    node["children"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn xml(node: &Value, key: &str, depth: usize, out: &mut String) -> Conversion<()> {
    let kind = node["kind"].as_str().unwrap_or_default();
    let members = children(node);
    let indent = "  ".repeat(depth);
    out.push_str(&indent);
    out.push('<');
    let tag = if tag_name(key) {
        out.push_str(key);
        key
    } else {
        out.push_str("field name=\"");
        xml_escape(out, key, true)?;
        out.push('"');
        "field"
    };
    if members.is_empty() && matches!(kind, "object" | "array" | "null") {
        out.push_str(&format!(" type=\"{kind}\" />\n"));
    } else {
        out.push('>');
        if !members.is_empty() {
            out.push('\n');
            for child in members {
                let label = if kind == "array" {
                    "item"
                } else {
                    child["key"].as_str().unwrap_or_default()
                };
                xml(&child["node"], label, depth + 1, out)?;
            }
            out.push_str(&indent);
        } else {
            let raw = node["value"].as_str().unwrap_or_default();
            if kind == "string" {
                let text: String = serde_json::from_str(raw).map_err(|_| "无法解析 JSON 字符串")?;
                xml_escape(out, &text, false)?;
            } else {
                out.push_str(raw);
            }
        }
        out.push_str("</");
        out.push_str(tag);
        out.push_str(">\n");
    }
    if out.len() > MAX_OUTPUT {
        return Err(OUTPUT_LIMIT);
    }
    Ok(())
}

fn property_name(key: &str) -> String {
    let identifier = |c: char| c.is_ascii_alphabetic() || matches!(c, '$' | '_');
    let mut chars = key.chars();
    if chars.next().is_some_and(identifier) && chars.all(|c| identifier(c) || c.is_ascii_digit()) {
        return key.to_owned();
    }
    serde_json::to_string(key)
        .expect("UTF-8 property name")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

fn ts(node: &Value, depth: usize, out: &mut String) -> Conversion<()> {
    let members = children(node);
    match node["kind"].as_str().unwrap_or_default() {
        "object" if members.is_empty() => out.push_str("Record<string, never>"),
        "object" => {
            let indent = "  ".repeat(depth);
            out.push_str("{\n");
            for child in members {
                out.push_str(&indent);
                out.push_str("  ");
                out.push_str(&property_name(child["key"].as_str().unwrap_or_default()));
                out.push_str(": ");
                ts(&child["node"], depth + 1, out)?;
                out.push_str(";\n");
            }
            out.push_str(&indent);
            out.push('}');
        }
        "array" if members.is_empty() => out.push_str("unknown[]"),
        "array" => {
            out.push_str("Array<");
            let mut types = HashSet::new();
            for child in members {
                let before = out.len();
                if !types.is_empty() {
                    out.push_str(" | ");
                }
                let start = out.len();
                ts(&child["node"], depth, out)?;
                if !types.insert(out[start..].to_owned()) {
                    out.truncate(before);
                }
            }
            out.push('>');
        }
        scalar => out.push_str(scalar),
    }
    if out.len() > MAX_OUTPUT {
        return Err(OUTPUT_LIMIT);
    }
    Ok(())
}

fn run(input: &str, kind: &str) -> Result<String, String> {
    if input.len() > MAX_INPUT {
        return Err("输入超过 2 MiB，请选取部分内容".into());
    }
    if kind == "params" {
        return params(input).map_err(String::from);
    }
    let cleaned;
    let source = match kind {
        "uncomment" => {
            cleaned = uncomment(input)?;
            cleaned.as_str()
        }
        "xml" | "ts" => input,
        _ => return Err("未知转换方式".into()),
    };
    // The shared parser enforces depth, node, surrogate and duplicate-key limits.
    let mut parsed = analyze(source, 2, false);
    if parsed["ok"] != true {
        return Err(format!(
            "第 {} 行第 {} 列，{}",
            parsed["line"],
            parsed["column"],
            parsed["error"].as_str().unwrap_or("请先检查 JSON 格式")
        ));
    }
    let tree = &parsed["tree"];
    match kind {
        "uncomment" => match parsed["pretty"].take() {
            Value::String(text) => Ok(text),
            _ => Err("无法去除注释".into()),
        },
        "xml" => {
            let mut out = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
            xml(tree, "root", 0, &mut out)?;
            out.pop();
            Ok(out)
        }
        _ => {
            let interface = tree["kind"] == "object" && !children(tree).is_empty();
            let mut out = String::from(if interface {
                "export interface Root "
            } else {
                "export type Root = "
            });
            ts(tree, 0, &mut out)?;
            if !interface {
                out.push(';');
            }
            Ok(out)
        }
    }
}

pub fn convert(input: &str, kind: &str) -> Value {
    match run(input, kind) {
        Ok(output) if output.len() <= MAX_OUTPUT => json!({"ok":true, "output":output}),
        Ok(_) => json!({"ok":false, "error":OUTPUT_LIMIT}),
        Err(error) => json!({"ok":false, "error":error}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comments_respect_escapes_and_line_endings() {
        let src = r#"/*配置*/ {"url":"https://例子/\"///*文字*/", // 注释
            "id":9007199254740993123, "slash":"\\"/*行末*/}"#;
        let out = run(src, "uncomment").unwrap();
        assert!(out.contains(r#""https://例子/\"///*文字*/""#));
        assert!(out.contains("9007199254740993123"));
        assert_eq!(run("//行\rtrue", "uncomment").unwrap(), "true");
        assert!(run("1/*x*/2", "uncomment").is_err());
        assert!(run("{} /*", "uncomment").is_err());
    }

    #[test]
    fn params_are_strings_and_last_decoded_value_wins() {
        let input = "https://a.test/p?q=旧&%71=%E4%B8%AD+%2B&x=a%26b=c&flag&id=001#ignored";
        let text = run(input, "params").unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v, json!({"q":"中 +","x":"a&b=c","flag":"","id":"001"}));
        assert_eq!(run("?k=1", "params"), run("k=1", "params"));
        assert!(run("x=%FF", "params").is_err());
        assert!(run("x=%2", "params").is_err());
    }

    #[test]
    fn xml_escapes_keys_values_and_keeps_numbers() {
        let input = r#"{"名称":["<&>\"'","中\u6587"],"123\"":9007199254740993123,"void":null}"#;
        let text = run(input, "xml").unwrap();
        assert!(text.contains("<名称>"));
        assert!(text.contains("<item>&lt;&amp;&gt;&quot;&apos;</item>"));
        assert!(text.contains("<item>中文</item>"));
        assert!(text.contains("<field name=\"123&quot;\">9007199254740993123</field>"));
        assert!(text.contains("<void type=\"null\" />"));
        assert!(run(r#""\u0000""#, "xml").is_err());
    }

    #[test]
    fn typescript_handles_heterogeneous_arrays_and_non_identifiers() {
        let text = run(
            r#"{"a-b":[0,1,null,"x"],"ok":{"yes":true},"empty":[]}"#,
            "ts",
        )
        .unwrap();
        assert!(text.starts_with("export interface Root {"));
        assert!(text.contains("\"a-b\": Array<number | null | string>;"));
        assert!(text.contains("yes: boolean;"));
        assert!(text.contains("empty: unknown[];"));
        assert_eq!(
            run("[[1],[2]]", "ts").unwrap(),
            "export type Root = Array<Array<number>>;"
        );
        assert_eq!(run("null", "ts").unwrap(), "export type Root = null;");
    }

    #[test]
    fn rejects_invalid_or_oversized_inputs() {
        let deep = format!("{}0{}", "[".repeat(65), "]".repeat(65));
        assert_eq!(convert(&deep, "ts")["ok"], false);
        assert_eq!(convert(r#"{"a":1,"a":2}"#, "xml")["ok"], false);
        assert_eq!(convert(&"x".repeat(MAX_INPUT + 1), "params")["ok"], false);
        assert_eq!(convert("{}", "other")["ok"], false);
    }
}
