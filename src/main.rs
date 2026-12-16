mod convert;
mod diff;
mod history;
mod json;
mod navigation;
#[cfg(test)]
#[path = "../tests/replay/cases.rs"]
mod replay;

use serde_json::{json, Value};
use std::ffi::{c_char, CStr, CString};
use std::path::Path;
use std::sync::{Mutex, OnceLock};

// Only the native host can choose the database path or initiate migration.
#[derive(Default)]
struct Store(Option<history::History>);

impl Store {
    fn request(&mut self, req: &Value, cmd: &str) -> Value {
        if cmd == "internal.open" {
            let Some(path) = req["path"].as_str().filter(|p| !p.is_empty()) else {
                return json!({"ok":false,"error":"未找到应用支持目录"});
            };
            match history::History::open(Path::new(path)) {
                Ok(h) => self.0 = Some(h),
                Err(message) => return json!({"ok":false,"error":message}),
            }
        }
        match &mut self.0 {
            Some(h) => h.handle(req),
            None => json!({"ok":false,"error":"历史数据库不可用，请检查磁盘空间与目录权限"}),
        }
    }
}

fn dispatch(req: Value) -> Value {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    let read = |key: &str| req[key].as_str().unwrap_or_default();
    let cmd = read("cmd");
    match cmd {
        "convert" => convert::convert(read("input"), read("kind")),
        "json" => json::analyze(
            read("input"),
            if req["indent"] == 4 { 4 } else { 2 },
            req["sort"] == true,
        ),
        "escape" => json!({"ok":true,"output":serde_json::to_string(read("input")).unwrap()}),
        "diff" => diff::compare(
            read("left"),
            read("right"),
            req["space"] == true,
            req["case"] == true,
        ),
        "internal.navigation.list"
        | "internal.navigation.save"
        | "internal.navigation.delete"
        | "internal.navigation.resolve" => navigation::handle(&req, cmd),
        "internal.open" | "internal.retention" | "internal.purge" | "internal.used"
        | "history.add" | "history.list" | "history.get" | "history.clear" | "history.pin"
        | "history.delete" => STORE
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .request(&req, cmd),
        _ => json!({"ok":false,"error":"未知操作"}),
    }
}

// The input is a NUL-terminated JSON string owned by AppKit for the duration of the call.
// The returned CString must be released once with trio_free.
#[no_mangle]
unsafe extern "C" fn trio_request(message: *const c_char) -> *mut c_char {
    let result = std::panic::catch_unwind(|| {
        let request: Value = serde_json::from_slice(CStr::from_ptr(message).to_bytes()).ok()?;
        Some(dispatch(request).to_string())
    })
    .ok()
    .flatten()
    .unwrap_or_else(|| r#"{"ok":false,"error":"无法处理输入，请检查格式和大小"}"#.into());
    CString::new(result).unwrap().into_raw()
}

#[no_mangle]
unsafe extern "C" fn trio_free(result: *mut c_char) {
    if !result.is_null() {
        drop(CString::from_raw(result));
    }
}

#[cfg(all(target_os = "macos", not(test)))]
fn main() {
    extern "C" {
        fn trio_run(html: *const c_char, test_dir: *const c_char);
    }
    let html = include_str!("../ui/index.html")
        .replace("<!--DIFF-->", include_str!("../ui/diff.html"))
        .replace("<!--CLIP-->", include_str!("../ui/clip.html"))
        .replace("/*CLIP_STYLE*/", include_str!("../ui/clip.css"))
        .replace("/*DIFF_STYLE*/", include_str!("../ui/diff.css"))
        .replace(
            "/*PREFERENCES_STYLE*/",
            include_str!("../ui/preferences.css"),
        )
        .replace("/*MONACO_STYLE*/", include_str!("../ui/vendor/editor.css"))
        .replace("/*STYLE*/", include_str!("../ui/style.css"))
        .replace(
            "/*SCRIPT*/",
            &[
                include_str!("../ui/app.js"),
                include_str!("../ui/json.js"),
                include_str!("../ui/diff.js"),
                include_str!("../ui/clip.js"),
                include_str!("../ui/preferences.js"),
                include_str!("../ui/smoke.js"),
                include_str!("../ui/start.js"),
            ]
            .join("\n"),
        )
        .replace("/*MONACO*/", include_str!("../ui/vendor/editor.js"));
    let html = CString::new(html).unwrap();
    let smoke = std::env::var("TRIO_TEST_DIR").unwrap_or_default();
    let test_dir = CString::new(smoke).unwrap();
    unsafe { trio_run(html.as_ptr(), test_dir.as_ptr()) }
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("Trio requires macOS.");
}
