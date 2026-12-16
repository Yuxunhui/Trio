//! A local, time-limited clipboard store. Only the native host selects its path.
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const MIB: usize = 1024 * 1024;
const MAX_TEXT: usize = 8 * MIB;
const MAX_PNG: usize = 32 * MIB;
const MAX_FILE_LIST: usize = 2 * MIB;
const MAX_JS_INTEGER: u64 = (1 << 53) - 1;

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Text,
    Image,
    Files,
}

#[derive(Serialize, Deserialize)]
struct Clip {
    kind: Kind,
    content: String,
    time: u64,
    #[serde(default)]
    source: String,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    #[serde(default)]
    icon: String,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    pinned: bool,
    clip: Clip,
    #[serde(skip)]
    size: usize,
    #[serde(skip)]
    title: String,
    #[serde(skip)]
    is_json: bool,
}

// The host encodes PNG with standard padded base64, without line breaks.
fn png_size(data: &str) -> Option<usize> {
    let body = data.trim_end_matches('=');
    let padding = data.len() - body.len();
    if !data.starts_with("iVBORw0KGgo")
        || !data.len().is_multiple_of(4)
        || padding > 2
        || !body
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
    {
        return None;
    }
    Some(data.len() / 4 * 3 - padding)
}

fn text_title(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "空白文本".into();
    }
    let first = trimmed.lines().next().unwrap_or_default();
    let mut title = first.chars().take(96).collect::<String>();
    if title.len() < trimmed.len() {
        title.push('…');
    }
    title
}

impl Entry {
    fn prepare(&mut self) -> Result<(), &'static str> {
        let c = &mut self.clip;
        if c.time > MAX_JS_INTEGER || c.content.is_empty() {
            return Err("复制时间无效或内容为空");
        }
        if c.source.len() > 512 {
            c.source = c.source.chars().take(128).collect();
        }
        if c.icon.len() > 24 * 1024 {
            c.icon = String::new();
        }
        match c.kind {
            Kind::Text => {
                self.size = c.content.len();
                if self.size > MAX_TEXT {
                    return Err("文本超过 8 MiB，未记录");
                }
                self.title = text_title(&c.content);
                // Validate containers without allocating an entire JSON tree.
                let text = c.content.trim_start_matches([' ', '\t', '\n', '\r']);
                self.is_json = (text.starts_with('{') || text.starts_with('['))
                    && serde_json::from_str::<serde::de::IgnoredAny>(text).is_ok();
            }
            Kind::Image => {
                self.size = png_size(&c.content).ok_or("图片格式无效")?;
                if self.size > MAX_PNG {
                    return Err("图片超过 32 MiB，未记录");
                }
                self.title = if c.width > 0 && c.height > 0 {
                    format!("图片 · {} × {}", c.width, c.height)
                } else {
                    "图片".into()
                };
            }
            Kind::Files => {
                if c.content.len() > MAX_FILE_LIST {
                    return Err("文件列表超过 2 MiB，未记录");
                }
                // Work only with the path strings. No stat, canonicalization
                // or file reads: a removable volume may no longer be mounted.
                let paths: Vec<String> =
                    serde_json::from_str(&c.content).map_err(|_| "文件列表格式无效")?;
                let first = paths.first().ok_or("文件列表为空")?;
                if paths
                    .iter()
                    .any(|p| !Path::new(p).is_absolute() || p.contains('\0'))
                {
                    return Err("文件列表中有无效的绝对路径");
                }
                let name = Path::new(first)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(first);
                self.title = if paths.len() == 1 {
                    name.to_owned()
                } else {
                    format!("{name} 等 {} 项", paths.len())
                };
                // JSON whitespace, escaped slashes and Unicode escapes must
                // not create distinct entries for the same ordered selection.
                c.content = serde_json::to_string(&paths).map_err(|_| "文件列表编码失败")?;
                self.size = c.content.len();
            }
        }
        Ok(())
    }
}

const DAY: u64 = 86_400_000;
const DB_ERR: &str = "操作剪贴板数据库失败，请检查本机磁盘空间和文件权限";
const LEGACY_ERR: &str = "旧版历史无法安全迁移，原文件已保留";
type Result<T, E = &'static str> = std::result::Result<T, E>;
trait DbResult<T> {
    fn checked(self) -> Result<T>;
}
impl<T> DbResult<T> for rusqlite::Result<T> {
    fn checked(self) -> Result<T> {
        self.map_err(|_| DB_ERR)
    }
}

#[derive(Deserialize)]
struct Legacy {
    version: u8,
    entries: Vec<Entry>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Policy {
    text: u64,
    image: u64,
    files: u64,
    keep_text: u64,
    keep_image: u64,
    keep_files: u64,
}
impl Policy {
    fn read(c: &Connection) -> Result<Self> {
        c.query_row(
            "SELECT text_days,image_days,file_days,keep_text,keep_image,keep_file FROM policy WHERE id=1",
            [],
            |row| {
                Ok(Self {
                    text: row.get(0)?,
                    image: row.get(1)?,
                    files: row.get(2)?,
                    keep_text: row.get(3)?,
                    keep_image: row.get(4)?,
                    keep_files: row.get(5)?,
                })
            },
        )
        .checked()
    }
    fn state(self) -> Value {
        json!({"ok":true,"textDays":self.text,"imageDays":self.image,"fileDays":self.files,
            "textRetention":self.keep_text,"imageRetention":self.keep_image,"fileRetention":self.keep_files})
    }
    fn permits(self, kind: &Kind) -> bool {
        match kind {
            Kind::Text => self.text > 0,
            Kind::Image => self.image > 0,
            Kind::Files => self.files > 0,
        }
    }
}

// A short index key keeps comparisons of large PNGs rare. Compare the full value
// before treating a candidate as a duplicate, including across schema upgrades.
fn digest(text: &str) -> i64 {
    let mut h = 0xcbf29ce484222325_u64;
    for b in text.bytes() {
        h = (h ^ u64::from(b)).wrapping_mul(0x100000001b3);
    }
    h as i64
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub struct History {
    db: Connection,
}

impl History {
    pub fn open(dir: &Path) -> Result<Self> {
        fs::create_dir_all(dir).map_err(|_| DB_ERR)?;
        if dir.is_symlink() {
            return Err(DB_ERR);
        }
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|_| DB_ERR)?;
        let file = dir.join("history.sqlite3");
        if file.is_symlink() {
            return Err(DB_ERR);
        }
        let dbfile = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .mode(0o600)
            .open(&file)
            .map_err(|_| DB_ERR)?;
        dbfile
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| DB_ERR)?;
        drop(dbfile);
        let mut h = Self::init(Connection::open(file).checked()?)?;
        h.migrate(&dir.join("history.json"))?;
        h.purge(now_ms())?;
        Ok(h)
    }

    fn init(mut db: Connection) -> Result<Self> {
        let version: i64 = db
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .checked()?;
        if !matches!(version, 0..=2) {
            return Err("历史数据库版本较新，未改动原数据");
        }
        db.execute_batch(
            "PRAGMA secure_delete=ON;
            PRAGMA synchronous=FULL;
            PRAGMA temp_store=MEMORY;
            PRAGMA auto_vacuum=INCREMENTAL;",
        )
        .checked()?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .checked()?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS clips(
              id INTEGER PRIMARY KEY AUTOINCREMENT, pinned INTEGER NOT NULL,
              kind TEXT NOT NULL, time INTEGER NOT NULL, source TEXT NOT NULL,
              width INTEGER NOT NULL,height INTEGER NOT NULL,size INTEGER NOT NULL,
              title TEXT NOT NULL,icon TEXT NOT NULL,is_json INTEGER NOT NULL,
              digest INTEGER NOT NULL, content TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS clip_match ON clips(kind,digest);
            CREATE INDEX IF NOT EXISTS clip_order ON clips(time DESC,id DESC);
            CREATE INDEX IF NOT EXISTS clip_age ON clips(kind,time) WHERE pinned=0;
            CREATE TABLE IF NOT EXISTS policy(
              id INTEGER PRIMARY KEY CHECK(id=1), text_days INTEGER NOT NULL,image_days INTEGER NOT NULL,
              keep_text INTEGER NOT NULL,keep_image INTEGER NOT NULL,legacy_done INTEGER NOT NULL,
              file_days INTEGER NOT NULL DEFAULT 0,keep_file INTEGER NOT NULL DEFAULT 1);
            INSERT OR IGNORE INTO policy(id,text_days,image_days,keep_text,keep_image,legacy_done)
                VALUES(1,30,30,30,30,0);").checked()?;
        if version == 1 {
            // v0.4 stores the other policies and legacy migration marker on
            // this same row. Extend it in place, preserving all existing clips.
            tx.execute_batch(
                "ALTER TABLE policy ADD COLUMN file_days INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE policy ADD COLUMN keep_file INTEGER NOT NULL DEFAULT 1;",
            )
            .checked()?;
        }
        tx.execute_batch("PRAGMA user_version=2;").checked()?;
        tx.commit().checked()?;
        Ok(Self { db })
    }

    fn migrate(&mut self, path: &Path) -> Result<()> {
        if !path.try_exists().map_err(|_| LEGACY_ERR)? {
            return Ok(());
        }
        if path.is_symlink()
            || fs::metadata(path).map_err(|_| LEGACY_ERR)?.len() > 290 * 1024 * 1024
        {
            return Err(LEGACY_ERR);
        }
        let done: bool = self
            .db
            .query_row("SELECT legacy_done FROM policy", [], |r| r.get(0))
            .checked()?;
        if done {
            return Ok(());
        }
        let legacy: Legacy = serde_json::from_reader(std::io::BufReader::new(
            fs::File::open(path).map_err(|_| LEGACY_ERR)?,
        ))
        .map_err(|_| LEGACY_ERR)?;
        if legacy.version != 1 || legacy.entries.len() > 200 {
            return Err(LEGACY_ERR);
        }
        let tx = self.db.transaction().checked()?;
        for mut entry in legacy.entries.into_iter().rev() {
            entry.prepare().map_err(|_| LEGACY_ERR)?;
            Self::insert(&tx, &entry)?;
        }
        tx.execute("UPDATE policy SET legacy_done=1", [])
            .checked()?;
        tx.commit().checked()?;
        // The former snapshot is no longer authoritative. Retiring it only
        // after commit ensures that a failed migration cannot lose history.
        fs::remove_file(path).map_err(|_| "已迁移历史，旧版文件无法移除")?;
        Ok(())
    }

    fn expire(c: &Connection, p: Policy, now: u64) -> Result<usize> {
        let mut count = 0;
        for (kind, days) in [
            ("text", p.keep_text),
            ("image", p.keep_image),
            ("files", p.keep_files),
        ] {
            count += c
                .execute(
                    "DELETE FROM clips WHERE pinned=0 AND kind=?1 AND time<=?2",
                    params![kind, now.saturating_sub(days.saturating_mul(DAY))],
                )
                .checked()?;
        }
        Ok(count)
    }

    fn purge(&mut self, now: u64) -> Result<usize> {
        let p = Policy::read(&self.db)?;
        let n = Self::expire(&self.db, p, now)?;
        if n > 0 {
            let _ = self.db.execute_batch("PRAGMA incremental_vacuum(1024);");
        }
        Ok(n)
    }

    fn retention(&mut self, req: &Value, now: u64) -> Result<Value> {
        fn days(n: &Value) -> Result<u64> {
            n.as_u64()
                .filter(|v| matches!(v, 0 | 1 | 7 | 30 | 90 | 365))
                .ok_or("不支持的保留时间")
        }
        let text = days(&req["textDays"])?;
        let image = days(&req["imageDays"])?;
        let files = req.get("fileDays").map(days).transpose()?;
        let tx = self.db.transaction().checked()?;
        tx.execute("UPDATE policy SET text_days=?1,image_days=?2,file_days=coalesce(?3,file_days),
             keep_text=coalesce(nullif(?1,0),keep_text),keep_image=coalesce(nullif(?2,0),keep_image),
             keep_file=coalesce(nullif(?3,0),keep_file)",
             params![text,image,files]).checked()?;
        let p = Policy::read(&tx)?;
        Self::expire(&tx, p, now)?;
        tx.commit().checked()?;
        Ok(p.state())
    }

    fn insert(c: &Connection, entry: &Entry) -> Result<u64> {
        let clip = &entry.clip;
        let kind = match clip.kind {
            Kind::Text => "text",
            Kind::Image => "image",
            Kind::Files => "files",
        };
        let hash = digest(&clip.content);
        let previous: Option<u64> = c
            .query_row(
                "SELECT id FROM clips WHERE kind=?1 AND digest=?2 AND content=?3",
                params![kind, hash, clip.content],
                |r| r.get(0),
            )
            .optional()
            .checked()?;
        if let Some(id) = previous {
            c.execute(
                "UPDATE clips SET time=?1, source=?2, icon=?3, pinned=pinned OR ?4 WHERE id=?5",
                params![clip.time, clip.source, clip.icon, entry.pinned, id],
            )
            .checked()?;
            return Ok(id);
        }
        c.execute("INSERT INTO clips(pinned,kind,time,source,width,height,size,title,icon,is_json,digest,content)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
             params![entry.pinned,kind,clip.time,clip.source,clip.width,clip.height,entry.size,
                     entry.title,clip.icon,entry.is_json,hash,clip.content]).checked()?;
        Ok(c.last_insert_rowid() as u64)
    }

    fn summary(row: &Row) -> rusqlite::Result<Value> {
        Ok(
            json!({"id":row.get::<_,u64>(0)?,"pinned":row.get::<_,bool>(1)?,"kind":row.get::<_,String>(2)?,
              "time":row.get::<_,u64>(3)?,"source":row.get::<_,String>(4)?,"width":row.get::<_,u32>(5)?,
              "height":row.get::<_,u32>(6)?,"size":row.get::<_,usize>(7)?,"title":row.get::<_,String>(8)?,
              "icon":row.get::<_,String>(9)?,"isJson":row.get::<_,bool>(10)?}),
        )
    }
    const COLUMNS: &'static str = "id,pinned,kind,time,source,width,height,size,title,icon,is_json";
    fn list(&self, req: &Value) -> Result<Value> {
        let query = req["query"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let category = match req["filter"].as_str() {
            Some("text") => "kind='text'",
            Some("image") => "kind='image'",
            Some("files") => "kind='files'",
            Some("json") => "is_json=1",
            Some("pinned") => "pinned=1",
            _ => "1",
        };
        let limit = req["limit"].as_u64().unwrap_or(100).clamp(1, 200);
        let offset = req["offset"]
            .as_u64()
            .unwrap_or_default()
            .min(MAX_JS_INTEGER);
        let total = self
            .db
            .query_row("SELECT count(*) FROM clips", [], |r| r.get::<_, u64>(0))
            .checked()?;
        // Match decoded paths independently. CASE keeps json_each away from
        // arbitrary text and binary payloads; SQL wildcards remain literal.
        let filter = format!(
            "{category} AND (?1='' OR instr(lower(source),?1) OR instr(lower(title),?1)
                OR CASE kind
                    WHEN 'text' THEN instr(lower(content),?1)
                    WHEN 'files' THEN EXISTS (
                        SELECT 1 FROM json_each(clips.content) WHERE instr(lower(value),?1))
                    ELSE 0 END)"
        );
        let matched = if category == "1" && query.is_empty() {
            total
        } else {
            self.db
                .query_row(
                    &format!("SELECT count(*) FROM clips WHERE {filter}"),
                    [&query],
                    |r| r.get(0),
                )
                .checked()?
        };
        let mut statement = self
            .db
            .prepare_cached(&format!(
                "SELECT {} FROM clips WHERE {filter}
                ORDER BY time DESC,id DESC LIMIT ?2 OFFSET ?3",
                Self::COLUMNS
            ))
            .checked()?;
        let items = statement
            .query_map(params![query, limit, offset], Self::summary)
            .checked()?
            .collect::<rusqlite::Result<Vec<Value>>>()
            .checked()?;
        Ok(json!({"ok":true,"items":items,"total":total,"matched":matched}))
    }

    fn dispatch(&mut self, req: &Value, now: u64) -> Result<Value> {
        let cmd = req["cmd"].as_str().unwrap_or_default();
        match cmd {
            "internal.open" => Ok(Policy::read(&self.db)?.state()),
            "internal.retention" => self.retention(req, now),
            "internal.purge" => Ok(json!({"ok":true,"removed":self.purge(now)?})),
            "internal.used" => {
                // Only the native pasteboard writer confirms a use. A preview
                // (history.get) must not change position or renew retention.
                let id = req["id"].as_u64().ok_or("缺少历史记录编号")?;
                // The list normally breaks ties by descending id. Give an
                // older id one extra millisecond only on a same-tick tie.
                let changed = self
                    .db
                    .execute(
                        "UPDATE clips SET time=?2 + EXISTS(
                        SELECT 1 FROM clips WHERE time=?2 AND id>?1
                    ) WHERE id=?1",
                        params![id, now],
                    )
                    .checked()?;
                if changed == 0 {
                    return Err("记录已不存在");
                }
                Ok(json!({"ok":true,"id":id}))
            }
            "history.add" => {
                let clip = Clip::deserialize(req).map_err(|_| "剪贴板数据格式无效")?;
                if !Policy::read(&self.db)?.permits(&clip.kind) {
                    return Ok(json!({"ok":true,"skipped":true}));
                }
                let mut entry = Entry {
                    pinned: false,
                    clip,
                    size: 0,
                    title: String::new(),
                    is_json: false,
                };
                entry.prepare()?;
                let tx = self.db.transaction().checked()?;
                let id = Self::insert(&tx, &entry)?;
                tx.commit().checked()?;
                Ok(json!({"ok":true,"id":id}))
            }
            "history.list" => self.list(req),
            "history.clear" => {
                let minutes = req
                    .get("minutes")
                    .map(|v| v.as_u64().unwrap_or(u64::MAX))
                    .unwrap_or_default();
                if !matches!(minutes, 0 | 5 | 15) {
                    return Err("不支持的清理范围");
                }
                let since = if minutes == 0 {
                    0
                } else {
                    now.saturating_sub(minutes * 60_000)
                };
                let n = self
                    .db
                    .execute(
                        "DELETE FROM clips WHERE time>=?1 AND (?2 OR pinned=0)",
                        params![since, req["all"] == true],
                    )
                    .checked()?;
                if n > 0 {
                    let _ = self.db.execute_batch("PRAGMA incremental_vacuum;");
                }
                Ok(json!({"ok":true,"removed":n}))
            }
            "history.get" | "history.pin" | "history.delete" => {
                let id = req["id"].as_u64().ok_or("缺少历史记录编号")?;
                if cmd == "history.get" {
                    let item = self
                        .db
                        .query_row(
                            &format!("SELECT {},content FROM clips WHERE id=?1", Self::COLUMNS),
                            [id],
                            |r| {
                                let mut item = Self::summary(r)?;
                                item["content"] = Value::String(r.get(11)?);
                                Ok(item)
                            },
                        )
                        .optional()
                        .checked()?
                        .ok_or("记录已不存在")?;
                    return Ok(json!({"ok":true,"item":item}));
                }
                let sql = if cmd == "history.pin" {
                    "UPDATE clips SET pinned=NOT pinned WHERE id=?1"
                } else {
                    "DELETE FROM clips WHERE id=?1"
                };
                if self.db.execute(sql, [id]).checked()? == 0 {
                    return Err("记录已不存在");
                }
                Ok(json!({"ok":true,"id":id}))
            }
            _ => Err("未知的剪贴板操作"),
        }
    }

    pub fn handle(&mut self, req: &Value) -> Value {
        self.dispatch(req, now_ms())
            .unwrap_or_else(|error| json!({"ok":false,"error":error}))
    }
}

#[cfg(test)]
#[path = "clipboard_tests.rs"]
mod tests;
