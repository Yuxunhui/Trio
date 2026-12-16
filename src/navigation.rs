//! Personal links live outside the application bundle. Only AppKit chooses the directory.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::net::Ipv6Addr;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;
use std::sync::Mutex;

const QUERY: &str = "{query}";
const RESERVED: &[&str] = &[
    "json",
    "diff",
    "compare",
    "code",
    "clip",
    "clipboard",
    "clear",
    "settings",
    "setting",
    "nav",
    "导航",
    "快速导航",
    "文本对比",
    "文本代码对比",
    "剪贴板",
    "粘贴板",
    "剪切板",
    "清除",
    "设置",
];

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Link {
    keyword: String,
    title: String,
    url: String,
}

fn normalize(keyword: &str) -> String {
    keyword.trim().to_lowercase()
}

// Check the authority before substitution. A search string must never select
// a scheme, host, user name, password or port, even in a hand-edited file.
fn valid_template(url: &str) -> bool {
    let Some((scheme, rest)) = url.split_once("://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https")
        || url
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
        || url.replace(QUERY, "").contains(['{', '}'])
    {
        return false;
    }
    let host = match authority.rsplit_once(':') {
        Some((host, port)) if !authority.ends_with(']') => {
            if port.parse::<u16>().unwrap_or(0) == 0 || !port.bytes().all(|b| b.is_ascii_digit()) {
                return false;
            }
            host
        }
        _ => authority,
    };
    if let Some(ip) = host.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        return ip.parse::<Ipv6Addr>().is_ok();
    }
    host.strip_suffix('.')
        .unwrap_or(host)
        .split('.')
        .all(|part| {
            !part.is_empty()
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '-' || c == '_')
        })
}

impl Link {
    fn validate(&mut self) -> Result<(), &'static str> {
        self.keyword = normalize(&self.keyword);
        self.title = self.title.trim().to_owned();
        self.url = self.url.trim().to_owned();
        if self.keyword.is_empty()
            || !self
                .keyword
                .chars()
                .all(|c| c.is_alphanumeric() || "-_.".contains(c))
        {
            return Err("关键词可使用中英文、数字、横线、下划线和句点");
        }
        if RESERVED.contains(&self.keyword.as_str()) {
            return Err("此关键词已由内置工具使用，请换一个");
        }
        if self.title.is_empty() || self.title.chars().any(char::is_control) {
            return Err("请填写网页名称");
        }
        if !valid_template(&self.url) {
            return Err("请输入有效的 http 或 https 网址，{query} 只能放在域名之后");
        }
        Ok(())
    }

    fn resolve(&self, query: &str) -> Result<String, &'static str> {
        if !query.is_empty() && !self.url.contains(QUERY) {
            return Err("该网址没有 {query}，请只输入关键词");
        }
        let mut encoded = String::new();
        for b in query.bytes() {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                encoded.push(b as char);
            } else {
                use std::fmt::Write;
                write!(&mut encoded, "%{b:02X}").unwrap();
            }
        }
        Ok(self.url.replace(QUERY, &encoded))
    }
}

fn load(path: &Path) -> Result<Vec<Link>, &'static str> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => return Err("无法读取快速导航配置"),
    };
    let mut links: Vec<Link> =
        serde_json::from_slice(&bytes).map_err(|_| "快速导航配置格式有误，原文件已保留")?;
    let mut keys = HashSet::new();
    for link in &mut links {
        link.validate()?;
        if !keys.insert(&link.keyword) {
            return Err("快速导航配置中有重复的关键词");
        }
    }
    Ok(links)
}

fn store(path: &Path, links: &[Link]) -> io::Result<()> {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path.parent().unwrap())?;
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| {
        serde_json::to_writer_pretty(&mut file, links)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

fn request(req: &Value, cmd: &str) -> Result<Value, &'static str> {
    let read = |key: &str| req[key].as_str().unwrap_or_default();
    if read("dir").is_empty() {
        return Err("未找到应用支持目录");
    }
    let path = Path::new(read("dir")).join("navigation.json");
    let mut links = load(&path)?;
    let keyword = normalize(read("keyword"));
    let index = |key: &str| {
        links
            .iter()
            .position(|l| l.keyword == key)
            .ok_or("未找到这条快速导航")
    };
    match cmd {
        "internal.navigation.list" => return Ok(json!({"ok":true,"links":links})),
        "internal.navigation.resolve" => {
            let url = links[index(&keyword)?].resolve(read("query"))?;
            return Ok(json!({"ok":true,"url":url}));
        }
        "internal.navigation.save" => {
            let mut link = Link {
                keyword,
                title: read("title").into(),
                url: read("url").into(),
            };
            link.validate()?;
            let original = normalize(read("original"));
            if original != link.keyword && index(&link.keyword).is_ok() {
                return Err("关键词已存在，请换一个");
            }
            if original.is_empty() {
                links.push(link);
            } else {
                let i = index(&original)?;
                links[i] = link;
            }
        }
        "internal.navigation.delete" => {
            let i = index(&keyword)?;
            links.remove(i);
        }
        _ => return Err("未知快速导航操作"),
    }
    store(&path, &links).map_err(|_| "无法保存快速导航，请检查目录权限和磁盘空间")?;
    Ok(json!({"ok":true,"links":links}))
}

pub fn handle(req: &Value, cmd: &str) -> Value {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    request(req, cmd).unwrap_or_else(|error| json!({"ok":false,"error":error}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn only_web_templates_with_a_fixed_host() {
        for url in [
            "https://example.org",
            "HTTP://localhost:8080/#/order?id={query}",
            "https://[::1]:3000/path/{query}",
            "https://例子.测试/查询?q={query}",
        ] {
            assert!(valid_template(url), "{url}");
        }
        for url in [
            "javascript:alert(1)",
            "file:///tmp",
            "https:///a",
            "https://?k=v",
            "http://user:pass@example.org",
            "https://{query}.example.org",
            "https://example.org:{query}/",
            "https://example.org@localhost",
            "https://example.org\\@localhost/",
            "https://example.org/{wrong}",
            "https://example.org/\nnext",
            "https://example.org:99999/path",
        ] {
            assert!(!valid_template(url), "{url}");
        }
    }

    #[test]
    fn persist_resolve_edit_and_protect_invalid_config() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("trio-nav-{}-{nonce}", std::process::id()));
        let path = dir.join("navigation.json");
        let call = |op: &str, mut values: Value| {
            values["dir"] = json!(dir);
            handle(&values, &format!("internal.navigation.{op}"))
        };
        let save = |old: &str, key: &str, url: &str| {
            call(
                "save",
                json!({"original":old, "keyword":key, "title":"查询", "url":url}),
            )
        };
        let url = "https://example.org/#/Find?id={query}";
        assert_eq!(call("list", json!({}))["links"], json!([]));
        for bad in ["", "a b", "clip", "JSON", "Nav", "导航", "设置"] {
            assert_eq!(save("", bad, url)["ok"], false);
        }
        assert!(!path.exists());
        assert_eq!(save("", " Q1 ", url)["links"][0]["keyword"], "q1");
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(save("", "q1", url)["ok"], false);
        assert_eq!(
            call("resolve", json!({"keyword":"Q1"}))["url"],
            "https://example.org/#/Find?id="
        );
        assert_eq!(
            call("resolve", json!({"keyword":"q1","query":"A 中#&=+%/?"}))["url"],
            "https://example.org/#/Find?id=A%20%E4%B8%AD%23%26%3D%2B%25%2F%3F"
        );
        let fixed = "https://example.org/start";
        assert_eq!(save("", "主页", fixed)["ok"], true);
        assert_eq!(save("q1", "主页", url)["ok"], false);
        assert_eq!(save("Q1", "q.2", url)["links"][0]["keyword"], "q.2");
        assert_eq!(call("resolve", json!({"keyword":"q1"}))["ok"], false);
        assert_eq!(
            call("resolve", json!({"keyword":"主页","query":"x"}))["ok"],
            false
        );
        assert_eq!(
            call(
                "resolve",
                json!({"keyword":"主页","url":"https://wrong.test"})
            )["url"],
            fixed
        );
        assert_eq!(call("delete", json!({"keyword":"Q.2"}))["ok"], true);
        assert_eq!(
            call("list", json!({}))["links"].as_array().unwrap().len(),
            1
        );
        for invalid in ["{", r#"[{"keyword":"x","title":"x","url":"file:///tmp"}]"#] {
            fs::write(&path, invalid).unwrap();
            assert_eq!(save("", "new", url)["ok"], false);
            assert_eq!(fs::read_to_string(&path).unwrap(), invalid);
        }
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
