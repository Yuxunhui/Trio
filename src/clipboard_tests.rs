//! Exercise real SQLite files in private, per-test directories. The test
//! clock is injected at dispatch, except where opening the store uses the OS clock.
use super::*;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const NOW: u64 = 2_000_000_000_000;
const MINUTE: u64 = 60_000;

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "trio-clips-{}-{}-{}",
            std::process::id(),
            now_ms(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        // Never adopt or clean up an existing directory.
        fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }

    fn open(&self) -> History {
        History::open(&self.0).unwrap()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run(h: &mut History, req: Value) -> Value {
    let result = h.dispatch(&req, NOW).unwrap();
    assert_eq!(result["ok"], true);
    result
}

fn text(content: &str, time: u64) -> Value {
    json!({"cmd":"history.add","kind":"text","content":content,"time":time,"source":"Test"})
}

fn picture(time: u64) -> Value {
    json!({"cmd":"history.add","kind":"image","content":PNG,"width":1,"height":1,"time":time})
}

fn files(paths: &[&str], time: u64) -> Value {
    json!({"cmd":"history.add","kind":"files","time":time,
        "content":serde_json::to_string(paths).unwrap(),"source":"Example"})
}

fn file_days(h: &mut History, days: u64, now: u64) -> Value {
    h.dispatch(
        &json!({"cmd":"internal.retention","textDays":30,"imageDays":30,"fileDays":days}),
        now,
    )
    .unwrap()
}

fn put(h: &mut History, req: Value) -> u64 {
    run(h, req)["id"].as_u64().unwrap()
}

fn get(h: &mut History, id: u64) -> Value {
    run(h, json!({"cmd":"history.get","id":id}))["item"].take()
}

fn pin(h: &mut History, id: u64) {
    run(h, json!({"cmd":"history.pin","id":id}));
}

fn retention(h: &mut History, text: u64, image: u64, now: u64) -> Value {
    h.dispatch(
        &json!({"cmd":"internal.retention","textDays":text,"imageDays":image}),
        now,
    )
    .unwrap()
}

fn purge(h: &mut History, time: u64) -> u64 {
    h.dispatch(&json!({"cmd":"internal.purge"}), time).unwrap()["removed"]
        .as_u64()
        .unwrap()
}

#[test]
fn reopen_purges_only_expired_data_and_keeps_private_permissions() {
    let dir = Scratch::new();
    let now = now_ms();
    let mut h = dir.open();
    let policy = run(&mut h, json!({"cmd":"internal.open"}));
    assert_eq!(policy["textDays"], 30);
    assert_eq!(policy["imageDays"], 30);
    put(&mut h, text("expired", now - 30 * DAY));
    let id = put(&mut h, text("近一个月", now - 29 * DAY));
    let photo = put(&mut h, picture(now - 29 * DAY));
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 3);
    drop(h);

    let mut h = dir.open();
    let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&dir.0), 0o700);
    assert_eq!(mode(&dir.0.join("history.sqlite3")), 0o600);
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 2);
    assert_eq!(get(&mut h, id)["content"], "近一个月");
    assert_eq!(get(&mut h, photo)["content"], PNG);
}

#[test]
fn independent_retention_applies_immediately_at_the_exact_millisecond() {
    let dir = Scratch::new();
    let mut h = dir.open();
    put(&mut h, text("old", NOW - DAY));
    put(&mut h, text("new", NOW - DAY + 1));
    let image = put(&mut h, picture(NOW - DAY));
    retention(&mut h, 1, 7, NOW);
    let list = run(&mut h, json!({"cmd":"history.list","filter":"text"}));
    assert_eq!(list["total"], 2);
    assert_eq!(list["matched"], 1);
    assert_eq!(list["items"][0]["title"], "new");
    assert_eq!(purge(&mut h, NOW + 1), 1);
    assert_eq!(purge(&mut h, NOW + 6 * DAY - 1), 0);
    assert_eq!(get(&mut h, image)["kind"], "image");
    assert_eq!(purge(&mut h, NOW + 6 * DAY), 1);
}

#[test]
fn paused_kinds_keep_aging_across_restarts_and_can_resume_independently() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let now = now_ms();
    retention(&mut h, 7, 30, now);
    let old = put(&mut h, text("old", now));
    retention(&mut h, 0, 30, now);
    drop(h);

    let mut h = dir.open();
    let policy = run(&mut h, json!({"cmd":"internal.open"}));
    assert_eq!(policy["textDays"], 0);
    assert_eq!(policy["textRetention"], 7);
    assert_eq!(policy["imageDays"], 30);
    assert_eq!(run(&mut h, text("during pause", now))["skipped"], true);
    let photo = put(&mut h, picture(now));
    assert_eq!(get(&mut h, old)["content"], "old");
    assert_eq!(purge(&mut h, now + 7 * DAY), 1);
    let policy = retention(&mut h, 7, 0, now + 7 * DAY);
    assert_eq!(policy["imageRetention"], 30);
    assert_eq!(run(&mut h, picture(now + 7 * DAY))["skipped"], true);
    assert_eq!(get(&mut h, photo)["time"], now);
    let fresh = put(&mut h, text("old", now + 7 * DAY));
    assert_ne!(old, fresh);
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 2);
    retention(&mut h, 7, 30, now + 7 * DAY);
    assert_eq!(put(&mut h, picture(now + 7 * DAY)), photo);
}

#[test]
fn favorites_are_filtered_separately_and_protected_until_unpinned() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let favorite = put(&mut h, text("favorite", NOW - DAY));
    pin(&mut h, favorite);
    let newer = put(&mut h, text("new", NOW));
    let list = run(&mut h, json!({"cmd":"history.list"}));
    assert_eq!(list["items"][0]["id"], newer);
    let starred = run(&mut h, json!({"cmd":"history.list","filter":"pinned"}));
    assert_eq!(starred["matched"], 1);
    assert_eq!(starred["items"][0]["id"], favorite);
    assert_eq!(purge(&mut h, NOW + 31 * DAY), 1);
    assert_eq!(get(&mut h, favorite)["pinned"], true);
    pin(&mut h, favorite);
    assert_eq!(purge(&mut h, NOW + 31 * DAY), 1);
}

#[test]
fn clear_five_or_fifteen_minutes_honors_boundaries_and_favorites() {
    let dir = Scratch::new();
    let mut h = dir.open();
    for age in [0, 5 * MINUTE, 5 * MINUTE + 1, 15 * MINUTE, 15 * MINUTE + 1] {
        put(&mut h, text(&format!("age={age}"), NOW - age));
    }
    let favorite = put(&mut h, picture(NOW));
    pin(&mut h, favorite);
    for (minutes, expected) in [(5, 2), (15, 2), (0, 1)] {
        let res = run(&mut h, json!({"cmd":"history.clear","minutes":minutes}));
        assert_eq!(res["removed"], expected);
    }
    assert_eq!(get(&mut h, favorite)["content"], PNG);
    assert_eq!(
        run(&mut h, json!({"cmd":"history.clear","all":true}))["removed"],
        1
    );
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 0);
}

#[test]
fn legacy_snapshot_migrates_once_and_cannot_resurrect_deleted_clips() {
    let dir = Scratch::new();
    let path = dir.0.join("history.json");
    let now = now_ms();
    let snapshot = json!({"version":1,"entries":[
        {"pinned":true,"clip":{"kind":"text","content":"原文","time":now}},
        {"pinned":false,"clip":{"kind":"image","content":PNG,"time":now,"width":1,"height":1}}
    ]})
    .to_string();
    fs::write(&path, &snapshot).unwrap();
    let mut h = dir.open();
    assert!(!path.exists());
    let list = run(&mut h, json!({"cmd":"history.list"}));
    assert_eq!(list["total"], 2);
    assert_eq!(list["items"][0]["title"], "原文");
    assert_eq!(list["items"][0]["pinned"], true);
    let image = list["items"][1]["id"].as_u64().unwrap();
    assert_eq!(get(&mut h, image)["content"], PNG);
    run(&mut h, json!({"cmd":"history.delete","id":image}));
    drop(h);
    // Simulate a stale snapshot left behind after the migration commit.
    fs::write(&path, &snapshot).unwrap();
    let mut h = dir.open();
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 1);
    assert!(h
        .dispatch(&json!({"cmd":"history.get","id":image}), NOW)
        .is_err());
}

#[test]
fn corrupt_migration_keeps_original_bytes_and_rolls_back_partial_inserts() {
    let dir = Scratch::new();
    let path = dir.0.join("history.json");
    let mut h = dir.open();
    let existing = put(&mut h, text("existing", now_ms()));
    drop(h);
    // Migration visits entries in reverse. The valid row is inserted before
    // the malformed image fails validation and must be rolled back.
    let invalid = json!({"version":1,"entries":[
        {"pinned":false,"clip":{"kind":"image","content":"not PNG","time":now_ms()}},
        {"pinned":true,"clip":{"kind":"text","content":"partial","time":now_ms()}}
    ]})
    .to_string();
    for data in ["{", r#"{"version":2,"entries":[]}"#, &invalid] {
        fs::write(&path, data).unwrap();
        assert_eq!(History::open(&dir.0).err(), Some(LEGACY_ERR));
        assert_eq!(fs::read(&path).unwrap(), data.as_bytes());
        let db = Connection::open(dir.0.join("history.sqlite3")).unwrap();
        let status: (u64, bool) = db
            .query_row(
                "SELECT (SELECT count(*) FROM clips), legacy_done FROM policy WHERE id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, (1, false));
    }
    fs::write(&path, r#"{"version":1,"entries":[]}"#).unwrap();
    let mut h = dir.open();
    assert_eq!(get(&mut h, existing)["content"], "existing");
}

#[test]
fn sixty_four_mib_survive_close_without_count_or_size_eviction() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let first = put(&mut h, text(&"A".repeat(8 * MIB), NOW));
    let mut last = 0;
    for n in 0..224 {
        let body = format!("{n:04}{}", "x".repeat(MIB / 4 - 4));
        last = put(&mut h, text(&body, NOW + n));
    }
    drop(h);
    let mut h = dir.open();
    let bytes: usize =
        h.db.query_row("SELECT sum(size) FROM clips", [], |r| r.get(0))
            .unwrap();
    assert_eq!(bytes, 64 * MIB);
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 225);
    assert_eq!(get(&mut h, first)["size"], 8 * MIB);
    assert_eq!(get(&mut h, last)["size"], MIB / 4);
}

#[test]
fn more_than_two_hundred_items_page_stably_even_when_times_tie() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let ids: Vec<_> = (0..243)
        .map(|n| put(&mut h, text(&format!("item {n}"), NOW)))
        .collect();
    let mut seen = Vec::new();
    for (offset, expected) in [(0, 200), (200, 43), (243, 0)] {
        let page = run(
            &mut h,
            json!({"cmd":"history.list","limit":999,"offset":offset}),
        );
        assert_eq!(page["matched"], 243);
        assert_eq!(page["total"], 243);
        let items = page["items"].as_array().unwrap();
        assert_eq!(items.len(), expected);
        for item in items {
            assert!(item.get("content").is_none());
            seen.push(item["id"].as_u64().unwrap());
        }
    }
    assert_eq!(seen, ids.into_iter().rev().collect::<Vec<_>>());
}

#[test]
fn recopy_preserves_favorite_and_identity_but_checks_kind_and_full_content() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let id = put(&mut h, text(PNG, NOW - 10));
    pin(&mut h, id);
    let photo = put(&mut h, picture(NOW - 5));
    assert_ne!(id, photo);
    let mut again = text(PNG, NOW);
    again["source"] = json!("Editor");
    assert_eq!(put(&mut h, again), id);
    let saved = get(&mut h, id);
    assert_eq!(saved["source"], "Editor");
    assert_eq!(saved["time"], NOW);
    assert_eq!(saved["pinned"], true);
    // Manufacture a digest collision in this disposable database.
    h.db.execute(
        "UPDATE clips SET digest=?1 WHERE id=?2",
        params![digest("other"), id],
    )
    .unwrap();
    assert_ne!(put(&mut h, text("other", NOW)), id);
    assert_eq!(get(&mut h, id)["content"], PNG);
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 3);
}

#[test]
fn unicode_titles_are_bounded_and_search_includes_hidden_lines_without_sql_wildcards() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let first = "中文🧪".repeat(32);
    let full = format!("\n  {first}后续\r\n第二行 ABC%_'  ");
    let id = put(&mut h, text(&full, NOW));
    put(&mut h, text("第二行 ABC12'", NOW));
    put(&mut h, text(" \t{\"值\":true}", NOW));
    put(&mut h, text("[invalid]", NOW));
    let item = get(&mut h, id);
    assert_eq!(item["content"].as_str(), Some(full.as_str()));
    assert_eq!(item["title"], format!("{first}…"));
    assert_eq!(get(&mut h, id)["size"], full.len());
    let found = run(
        &mut h,
        json!({"cmd":"history.list","query":" 第二行 abc%_' "}),
    );
    assert_eq!(found["matched"], 1);
    assert_eq!(found["items"][0]["id"], id);
    let objects = run(&mut h, json!({"cmd":"history.list","filter":"json"}));
    assert_eq!(objects["matched"], 1);
    assert_eq!(objects["items"][0]["isJson"], true);
}

#[test]
fn invalid_requests_never_mutate_existing_history_or_policy() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let id = put(&mut h, text("keep", NOW));
    let before = run(&mut h, json!({"cmd":"internal.open"}));
    for request in [
        text("", NOW),
        text("bad time", MAX_JS_INTEGER + 1),
        text(&"x".repeat(MAX_TEXT + 1), NOW),
        json!({"cmd":"history.add","kind":"image","content":"bad","time":NOW}),
        json!({"cmd":"history.add","kind":"file","content":"test","time":NOW}),
        json!({"cmd":"history.clear","minutes":-1,"all":true}),
        json!({"cmd":"history.clear","minutes":10}),
        json!({"cmd":"history.delete","id":"1"}),
        json!({"cmd":"history.pin","id":id+1}),
        json!({"cmd":"internal.retention","textDays":0,"imageDays":2}),
    ] {
        let response = h.handle(&request);
        assert_eq!(response["ok"], false);
        assert!(response["error"].is_string());
    }
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 1);
    assert_eq!(run(&mut h, json!({"cmd":"internal.open"})), before);
    assert_eq!(get(&mut h, id)["content"], "keep");
}

#[test]
fn upgrades_v04_sqlite_in_place_without_replacing_data_or_policy() {
    let dir = Scratch::new();
    let old = Connection::open(dir.0.join("history.sqlite3")).unwrap();
    old.execute_batch("CREATE TABLE clips(
            id INTEGER PRIMARY KEY AUTOINCREMENT, pinned INTEGER NOT NULL,
            kind TEXT NOT NULL, time INTEGER NOT NULL, source TEXT NOT NULL,
            width INTEGER NOT NULL,height INTEGER NOT NULL,size INTEGER NOT NULL,
            title TEXT NOT NULL,icon TEXT NOT NULL,is_json INTEGER NOT NULL,
            digest INTEGER NOT NULL, content TEXT NOT NULL);
        CREATE TABLE policy(
            id INTEGER PRIMARY KEY CHECK(id=1), text_days INTEGER NOT NULL,image_days INTEGER NOT NULL,
            keep_text INTEGER NOT NULL,keep_image INTEGER NOT NULL,legacy_done INTEGER NOT NULL);
        INSERT INTO policy VALUES(1,0,90,7,90,1);
        PRAGMA user_version=1;").unwrap();
    let now = now_ms();
    old.execute(
        "INSERT INTO clips VALUES(41,1,'text',?1,'Legacy',0,0,6,'旧版','',0,?2,'旧版')",
        params![now - 8 * DAY, digest("旧版")],
    )
    .unwrap();
    old.execute(
        "INSERT INTO clips VALUES(42,0,'image',?1,'Legacy',1,1,?2,'图片','',0,?3,?4)",
        params![now - 60 * DAY, png_size(PNG).unwrap(), digest(PNG), PNG],
    )
    .unwrap();
    drop(old);
    let mut h = dir.open();
    let settings = run(&mut h, json!({"cmd":"internal.open"}));
    assert_eq!(
        settings,
        json!({"ok":true,"textDays":0,"imageDays":90,"fileDays":0,
        "textRetention":7,"imageRetention":90,"fileRetention":1})
    );
    assert_eq!(get(&mut h, 41)["pinned"], true);
    assert_eq!(get(&mut h, 41)["content"], "旧版");
    assert_eq!(get(&mut h, 42)["content"], PNG);
    let done: bool =
        h.db.query_row("SELECT legacy_done FROM policy", [], |r| r.get(0))
            .unwrap();
    assert!(done);
    let version: u64 =
        h.db.query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
    assert_eq!(version, 2);
    assert_eq!(run(&mut h, files(&["/虚拟/样例"], now))["skipped"], true);
    drop(h);
    let mut h = dir.open();
    assert_eq!(run(&mut h, json!({"cmd":"internal.open"})), settings);
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 2);
}

#[test]
fn file_selection_preserves_order_and_duplicates_across_reopens() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let now = now_ms();
    let a = "/虚拟/文.txt";
    let b = "/虚拟/目录/";
    let initial = run(&mut h, json!({"cmd":"internal.open"}));
    assert_eq!(initial["fileDays"], 0);
    assert_eq!(initial["fileRetention"], 1);
    assert_eq!(run(&mut h, files(&[a], now))["skipped"], true);
    file_days(&mut h, 7, now);
    let pair = put(&mut h, files(&[a, b], now));
    pin(&mut h, pair);
    let reverse = put(&mut h, files(&[b, a], now));
    let single = put(&mut h, files(&[b], now));
    let repeated = put(&mut h, files(&[b, a, b], now));
    let mut equivalent = files(&[a, b], now + 1);
    equivalent["content"] = json!(r#"[ "\/虚拟/\u6587.txt", "/虚拟/目录/" ]"#);
    assert_eq!(put(&mut h, equivalent), pair);
    assert_ne!(pair, reverse);
    let literal = json!([a, b]).to_string();
    assert_ne!(put(&mut h, text(&literal, now)), pair);
    drop(h);
    let mut h = dir.open();
    let info = get(&mut h, pair);
    assert_eq!(info["kind"], "files");
    assert_eq!(info["title"], "文.txt 等 2 项");
    assert_eq!(info["time"], now + 1);
    assert_eq!(info["content"], literal);
    assert_eq!(info["size"], literal.len());
    assert_eq!(info["pinned"], true);
    assert_eq!(get(&mut h, single)["title"], "目录");
    assert_eq!(
        get(&mut h, repeated)["content"],
        json!([b, a, b]).to_string()
    );
    let entries = run(&mut h, json!({"cmd":"history.list","filter":"files"}));
    assert_eq!(entries["matched"], 4);
    assert_eq!(entries["total"], 5);
    assert_eq!(
        run(&mut h, json!({"cmd":"history.list","filter":"json"}))["matched"],
        1
    );
}

#[test]
fn search_decodes_every_path_and_does_not_treat_json_separators_as_path_text() {
    let dir = Scratch::new();
    let mut h = dir.open();
    file_days(&mut h, 1, NOW);
    let id = put(
        &mut h,
        files(&["/首个/封面", "/目录/第二个_％%\"\\Ab\t尾"], NOW),
    );
    put(&mut h, files(&["/目录/第二个不同"], NOW));
    put(&mut h, text("plain non-JSON text", NOW));
    put(&mut h, picture(NOW));
    for query in ["/首个/", "/目录/第二个_％%\"\\ab\t尾", "％%\"\\", "Ab\t尾"] {
        let result = run(&mut h, json!({"cmd":"history.list","query":query}));
        assert_eq!(result["matched"], 1, "{query:?}");
        assert_eq!(result["items"][0]["id"], id);
        assert!(result["items"][0].get("content").is_none());
    }
    let miss = run(
        &mut h,
        json!({"cmd":"history.list","filter":"files","query":"封面\",\"/目录"}),
    );
    assert_eq!(miss["matched"], 0);
}

#[test]
fn file_pause_keeps_the_last_lifetime_and_older_clients_cannot_reset_it() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let now = now_ms();
    file_days(&mut h, 7, now);
    let saved = put(&mut h, files(&["/A"], now));
    let favorite = put(&mut h, files(&["/B"], now));
    pin(&mut h, favorite);
    let compatible = retention(&mut h, 30, 30, now);
    assert_eq!(compatible["fileDays"], 7);
    assert_eq!(compatible["fileRetention"], 7);
    let paused = file_days(&mut h, 0, now);
    assert_eq!(paused["fileDays"], 0);
    assert_eq!(paused["fileRetention"], 7);
    drop(h);
    let mut h = dir.open();
    assert_eq!(run(&mut h, json!({"cmd":"internal.open"})), paused);
    assert_eq!(run(&mut h, files(&["/A"], now + DAY))["skipped"], true);
    assert_eq!(get(&mut h, saved)["time"], now);
    put(&mut h, text("unrelated", now));
    assert_eq!(purge(&mut h, now + 7 * DAY - 1), 0);
    assert_eq!(purge(&mut h, now + 7 * DAY), 1);
    assert_eq!(get(&mut h, favorite)["pinned"], true);
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 2);
    file_days(&mut h, 1, now + 7 * DAY);
    assert_ne!(put(&mut h, files(&["/A"], now + 7 * DAY)), saved);
    assert_eq!(purge(&mut h, now + 8 * DAY), 1);
}

#[test]
fn file_paths_are_validated_as_a_whole_with_a_byte_budget_not_a_count_limit() {
    let dir = Scratch::new();
    let mut h = dir.open();
    let before = file_days(&mut h, 1, NOW);
    for encoded in [
        "[]",
        "null",
        "/absolute",
        r#"["/valid",""]"#,
        r#"["/valid",1]"#,
        r#"["relative"]"#,
        r#"["~/Desktop"]"#,
        r#"["file:///path"]"#,
        r#"["/a\u0000b"]"#,
        r#"["/valid","../outside"]"#,
    ] {
        let req = json!({"cmd":"history.add","kind":"files","content":encoded,"time":NOW});
        assert_eq!(h.handle(&req)["ok"], false, "{encoded}");
    }
    let bad_policy = json!({"cmd":"internal.retention","textDays":0,"imageDays":1,"fileDays":2});
    assert_eq!(h.handle(&bad_policy)["ok"], false);
    assert_eq!(run(&mut h, json!({"cmd":"internal.open"})), before);
    let too_big = format!("/{}", "x".repeat(MAX_FILE_LIST));
    assert_eq!(h.handle(&files(&[&too_big], NOW))["ok"], false);
    assert_eq!(run(&mut h, json!({"cmd":"history.list"}))["total"], 0);
    let paths: Vec<_> = (0..2_000).map(|i| format!("/示例/{i}")).collect();
    let names: Vec<_> = paths.iter().map(String::as_str).collect();
    let id = put(&mut h, files(&names, NOW));
    assert_eq!(get(&mut h, id)["title"], "0 等 2000 项");
}

#[test]
fn only_confirmed_use_promotes_an_old_item_without_changing_its_identity() {
    let dir = Scratch::new();
    let mut h = dir.open();
    file_days(&mut h, 1, NOW);
    let old = put(&mut h, files(&["/示例/旧文档"], NOW - DAY + 1));
    pin(&mut h, old);
    let newer = put(&mut h, text("newer", NOW - 1));
    let mut expected = get(&mut h, old);
    let first = |h: &mut History| {
        run(h, json!({"cmd":"history.list","limit":1}))["items"][0]["id"]
            .as_u64()
            .unwrap()
    };
    assert_eq!(first(&mut h), newer);
    run(&mut h, json!({"cmd":"internal.used","id":old}));
    assert_eq!(first(&mut h), old);
    expected["time"] = json!(NOW);
    assert_eq!(get(&mut h, old), expected);
    pin(&mut h, old);
    assert_eq!(purge(&mut h, NOW + 1), 0);
    // A new copy and a subsequent use can share a clock tick.
    put(&mut h, picture(NOW));
    run(&mut h, json!({"cmd":"internal.used","id":old}));
    assert_eq!(first(&mut h), old);
    run(&mut h, json!({"cmd":"history.delete","id":old}));
    assert!(h
        .dispatch(&json!({"cmd":"internal.used","id":old}), NOW)
        .is_err());
}
