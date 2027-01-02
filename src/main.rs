mod accounts;
mod catalog;
mod editor;
mod engine;
mod family;
mod ops;
mod rooms;
use accounts::User;
use axum::Extension;
use axum::{
    Json, Router,
    extract::{Path, Request},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{env, path::PathBuf, sync::LazyLock};
use tokio::{process::Command, sync::Semaphore};
use tower_http::services::{ServeDir, ServeFile};
type Error = StatusCode;
const BAD: Error = StatusCode::BAD_REQUEST;
const FAIL: Error = StatusCode::INTERNAL_SERVER_ERROR;
static ENCODING: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
struct Encoding;
impl Drop for Encoding {
    fn drop(&mut self) {
        *ENCODING.lock().unwrap() = None;
        *ops::JOB_STATE.lock().unwrap() = Value::Null;
    }
}
static JOB: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(1));
fn db() -> Result<Connection, Error> {
    Connection::open("data/library.db").map_err(|_| FAIL)
}
fn video_path(p: &std::path::Path) -> bool {
    matches!(
        p.extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase()
            .as_str(),
        "mp4" | "mkv" | "webm" | "mov" | "avi" | "m4v"
    )
}
fn files() -> std::io::Result<Vec<(String, PathBuf)>> {
    let mut found = Vec::new();
    for entry in walkdir::WalkDir::new("media")
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| {
            e.depth() != 1
                || !e.file_type().is_dir()
                || !catalog::audio_root(&e.file_name().to_string_lossy())
        })
    {
        let e = entry?;
        if !e.file_type().is_file() || !video_path(e.path()) {
            continue;
        }
        let p = e.into_path();
        let m = p.metadata()?;
        let key = format!("{:?}:{}:{:?}", p, m.len(), m.modified().ok());
        found.push((format!("{:x}", Sha256::digest(key)), p));
    }
    Ok(found)
}
fn find(u: &User, id: &str) -> Result<PathBuf, Error> {
    let path: String = db()?
        .query_row(
            "SELECT path FROM catalog JOIN libraries USING(root) LEFT JOIN guidance USING(id) WHERE id=?1 AND kind != 'disabled' AND (?2 IS NULL OR age<=?2)",
            rusqlite::params![id,u.limit],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| FAIL)?
        .ok_or(StatusCode::NOT_FOUND)?;
    let p = PathBuf::from(path);
    if !u.allows(&p) || p.ancestors().any(|part| part.is_symlink()) || !p.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(p)
}
static COMPARISON: Semaphore = Semaphore::const_new(1);

async fn compare_files(
    Extension(u): Extension<User>,
    Path((left, right)): Path<(String, String)>,
) -> Result<Json<bool>, Error> {
    use tokio::io::AsyncReadExt;
    u.admin()?;
    if left == right {
        return Err(BAD);
    }
    let _permit = COMPARISON
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let mut a = tokio::fs::File::open(find(&u, &left)?)
        .await
        .map_err(|_| FAIL)?;
    let mut b = tokio::fs::File::open(find(&u, &right)?)
        .await
        .map_err(|_| FAIL)?;
    let stamp = |m: std::fs::Metadata| (m.len(), m.modified().ok());
    let first = stamp(a.metadata().await.map_err(|_| FAIL)?);
    let second = stamp(b.metadata().await.map_err(|_| FAIL)?);
    if first.0 != second.0 {
        return Ok(Json(false));
    }
    let mut x = vec![0; 1024 * 1024];
    let mut y = vec![0; x.len()];
    let mut remaining = first.0;
    while remaining > 0 {
        let n = remaining.min(x.len() as u64) as usize;
        a.read_exact(&mut x[..n]).await.map_err(|_| FAIL)?;
        b.read_exact(&mut y[..n]).await.map_err(|_| FAIL)?;
        if x[..n] != y[..n] {
            return Ok(Json(false));
        }
        remaining -= n as u64;
    }
    if first != stamp(a.metadata().await.map_err(|_| FAIL)?)
        || second != stamp(b.metadata().await.map_err(|_| FAIL)?)
    {
        return Err(StatusCode::CONFLICT);
    }
    Ok(Json(true))
}

async fn library(
    Extension(u): Extension<User>,
    headers: axum::http::HeaderMap,
) -> Result<Response, Error> {
    tokio::task::spawn_blocking(move || catalog::read(u, headers))
        .await
        .map_err(|_| FAIL)?
}
fn playback_state(c: &Connection, profile: i64, id: &str) -> Result<Json<Value>, Error> {
    let time = c
        .query_row(
            "SELECT coalesce(time,0) FROM playback WHERE profile=? AND id=?",
            rusqlite::params![profile, id],
            |r| r.get::<_, f64>(0),
        )
        .optional()
        .map_err(|_| FAIL)?
        .unwrap_or_default();
    let mut q = c
        .prepare("SELECT second FROM bookmarks WHERE profile=? AND id=? ORDER BY second")
        .map_err(|_| FAIL)?;
    let marks = q
        .query_map(rusqlite::params![profile, id], |r| r.get::<_, u64>(0))
        .map_err(|_| FAIL)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| FAIL)?;
    Ok(Json(json!({"time":time,"marks":marks})))
}
async fn resume(
    Extension(u): Extension<User>,
    Path(id): Path<String>,
) -> Result<Json<Value>, Error> {
    find(&u, &id)?;
    playback_state(&db()?, u.id, &id)
}
async fn bookmark(
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<Json<Value>, Error> {
    find(&u, &id)?;
    let second = data["second"]
        .as_u64()
        .filter(|s| *s <= 604800)
        .ok_or(BAD)?;
    let c = db()?;
    let sql = match data["remove"].as_bool().ok_or(BAD)? {
        true => "DELETE FROM bookmarks WHERE profile=?1 AND id=?2 AND second=?3",
        false => {
            "INSERT OR IGNORE INTO bookmarks SELECT ?1,?2,?3 WHERE (SELECT count(*) FROM bookmarks WHERE profile=?1 AND id=?2)<100"
        }
    };
    if c.execute(sql, rusqlite::params![u.id, id, second])
        .map_err(|_| FAIL)?
        == 0
        && data["remove"] == false
    {
        return Err(StatusCode::CONFLICT);
    }
    playback_state(&c, u.id, &id)
}

async fn progress(
    Path(id): Path<String>,
    Extension(u): Extension<User>,
    Json(t): Json<f64>,
) -> Result<(), Error> {
    find(&u, &id)?;
    if t < 0.0 {
        return Err(BAD);
    }
    let db = db()?;
    let profile = u.id;
    db.execute(
        "INSERT OR REPLACE INTO playback VALUES(?,?,?,unixepoch())",
        rusqlite::params![profile, id, t],
    )
    .map_err(|_| FAIL)?;
    Ok(())
}
async fn stream(
    Extension(u): Extension<User>,
    Path((id, kind)): Path<(String, String)>,
    req: Request,
) -> Result<Response, Error> {
    let mut p = find(&u, &id)?;
    match kind.as_str() {
        "video" => {}
        "subs" => {
            p.set_extension("vtt");
            if p.is_symlink() {
                return Err(BAD);
            }
        }
        _ => return Err(BAD),
    }
    serve(p, req).await
}
async fn serve(p: PathBuf, req: Request) -> Result<Response, Error> {
    Ok(ServeFile::new(p)
        .try_call(req)
        .await
        .unwrap()
        .into_response())
}
async fn asset(
    Extension(u): Extension<User>,
    Path(file): Path<String>,
    req: Request,
) -> Result<Response, Error> {
    let (id, suffix) = file.split_once('.').ok_or(BAD)?;
    if !matches!(suffix, "jpg" | "wide.jpg" | "season.jpg" | "logo.png") {
        return Err(BAD);
    }
    find(&u, id)?;
    serve(PathBuf::from("data/assets").join(file), req).await
}
fn req_with_range(req: &Request) -> Request {
    let mut copy = Request::new(axum::body::Body::empty());
    *copy.method_mut() = req.method().clone();
    *copy.headers_mut() = req.headers().clone();
    copy
}
async fn segment(
    Extension(u): Extension<User>,
    Path((dir, file)): Path<(String, String)>,
    req: Request,
) -> Result<Response, Error> {
    let (id, track) = dir.split_once('-').ok_or(BAD)?;
    if !engine::valid_segment(track, &file) {
        return Err(BAD);
    }
    find(&u, id)?;
    let n = track;
    engine::touch(&format!("cache/hls/{dir}"));
    let tmp = PathBuf::from(format!("cache/tmp-{id}-{n}")).join(&file);
    let final_path = PathBuf::from(format!("cache/hls/{id}-{n}")).join(file);
    if ENCODING.lock().unwrap().as_ref() == Some(&format!("cache/hls/{id}-{n}"))
        && tmp.exists()
        && !final_path.exists()
    {
        let response = serve(tmp, req_with_range(&req)).await?;
        if response.status() != StatusCode::NOT_FOUND {
            return Ok(response);
        }
    }
    serve(final_path, req).await
}
static SCAN: tokio::sync::Notify = tokio::sync::Notify::const_new();
async fn rescan(Extension(u): Extension<User>, Json(data): Json<Value>) -> Result<(), Error> {
    u.admin()?;
    if data["metadata"] == true {
        catalog::refresh();
    } else if data["retry"] == true {
        catalog::retry_missing();
    }
    SCAN.notify_one();
    Ok(())
}
struct PartialFile(PathBuf);
impl Drop for PartialFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
async fn upload(
    Extension(u): Extension<User>,
    Path(name): Path<String>,
    req: Request,
) -> Result<(), Error> {
    use axum::body::HttpBody;
    use tokio::io::AsyncWriteExt;
    if env::var("CINEORBE_READ_ONLY").as_deref() == Ok("1") {
        return Err(StatusCode::FORBIDDEN);
    }
    u.admin()?;
    if req
        .headers()
        .get("x-cineorbe")
        .and_then(|s| s.to_str().ok())
        != Some("upload")
        || name.starts_with('.')
        || name.contains(['/', ':', '\\'])
        || name.chars().any(char::is_control)
        || !video_path(std::path::Path::new(&name))
    {
        return Err(BAD);
    }
    let dir = PathBuf::from("media/Importados");
    if dir.is_symlink() {
        return Err(BAD);
    }
    tokio::fs::create_dir_all(&dir).await.map_err(|_| FAIL)?;
    let to = dir.join(name);
    if to.exists() {
        return Err(StatusCode::CONFLICT);
    }
    let tmp = dir.join(format!(".{:032x}.part", rand::random::<u128>()));
    let mut f = tokio::fs::File::create_new(&tmp).await.map_err(|_| FAIL)?;
    let _cleanup = PartialFile(tmp.clone());
    let mut body = req.into_body();
    let mut bytes = 0;
    while let Some(frame) =
        std::future::poll_fn(|cx| std::pin::Pin::new(&mut body).poll_frame(cx)).await
    {
        if let Ok(chunk) = frame.map_err(|_| BAD)?.into_data() {
            bytes += chunk.len() as u64;
            if bytes > 32 * 1024 * 1024 * 1024 {
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
            f.write_all(&chunk).await.map_err(|_| FAIL)?;
        }
    }
    if bytes == 0 {
        return Err(BAD);
    }
    f.flush().await.map_err(|_| FAIL)?;
    drop(f);
    let probe = Command::new("ffprobe")
        .kill_on_drop(true)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "csv=p=0",
        ])
        .arg(&tmp)
        .output();
    let result = tokio::time::timeout(std::time::Duration::from_secs(60), probe)
        .await
        .map_err(|_| BAD)?
        .map_err(|_| FAIL)?;
    if !result.status.success() || !result.stdout.starts_with(b"video") {
        return Err(BAD);
    }
    tokio::fs::hard_link(tmp, to).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            StatusCode::CONFLICT
        } else {
            FAIL
        }
    })?;
    SCAN.notify_one();
    Ok(())
}

fn init_schema() {
    db().unwrap()
        .execute_batch(
            "BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS profiles(id INTEGER PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE NOT NULL);
INSERT OR IGNORE INTO profiles VALUES(1,'Principal');
CREATE TABLE IF NOT EXISTS bookmarks(profile INTEGER NOT NULL,id TEXT NOT NULL,second INTEGER NOT NULL,PRIMARY KEY(profile,id,second));
CREATE TABLE IF NOT EXISTS playback(profile INTEGER NOT NULL,id TEXT NOT NULL,time REAL,updated INTEGER,PRIMARY KEY(profile,id));
CREATE TABLE IF NOT EXISTS progress(id TEXT PRIMARY KEY,time REAL,updated INTEGER);
INSERT OR IGNORE INTO playback SELECT 1,id,time,updated FROM progress;
DROP TABLE progress;
COMMIT;",
        )
        .unwrap();
    accounts::init(&db().unwrap());
    catalog::init();
    family::init();
}
#[tokio::main]
async fn main() {
    for d in ["media", "data/assets", "cache/hls"] {
        std::fs::create_dir_all(d).unwrap()
    }
    init_schema();
    ops::init();
    tokio::spawn(ops::monitor());
    tokio::spawn(ops::timers());
    tokio::spawn(catalog::run());
    tokio::spawn(engine::maintain());
    let mut app = Router::new()
        .route(
            "/api/preferences",
            get(accounts::settings).post(accounts::save_settings),
        )
        .route("/api/rooms", post(rooms::sync))
        .route("/api/services", post(ops::services))
        .route("/api/sequences", post(ops::sequences))
        .route("/api/dispatch", post(ops::dispatch))
        .route("/api/family", get(family::home).post(family::change))
        .route("/api/libraries", post(catalog::configure))
        .route("/api/candidates/{id}", post(editor::candidates))
        .route(
            "/api/art/{id}/{slot}",
            get(editor::art).post(editor::replace_art),
        )
        .route("/api/compare/{left}/{right}", post(compare_files))
        .route("/api/items/{id}", post(catalog::item))
        .route("/api/favorites/{id}", post(catalog::favorite))
        .route("/api/operations", get(ops::dashboard).post(ops::command))
        .route("/api/admin", get(accounts::stats).post(accounts::manage))
        .route("/api/upload/{name}", post(upload))
        .route("/api/scan", post(rescan))
        .route("/api/library", get(library))
        .route("/api/progress/{id}", get(resume).post(progress))
        .route("/api/bookmarks/{id}", post(bookmark))
        .route("/api/convert/{id}/{audio}", post(engine::convert))
        .route("/api/preview/{id}/{second}", get(engine::preview))
        .route("/api/tracks/{id}", get(engine::tracks))
        .route("/api/subtitles/{id}/{key}", get(engine::subtitle))
        .route("/api/live/{id}", post(engine::heartbeat))
        .route("/media/{id}/{kind}", get(stream))
        .route("/assets-media/{file}", get(asset))
        .route("/hls/{dir}/{file}", get(segment))
        .route(
            "/api/security",
            get(accounts::devices).post(accounts::security),
        )
        .route_layer(axum::middleware::from_fn(accounts::protect))
        .route("/api/redeem", post(accounts::redeem))
        .route("/api/session", get(accounts::state))
        .route("/api/setup", post(accounts::setup))
        .route("/api/login", post(accounts::login))
        .route("/api/logout", post(accounts::logout))
        .fallback_service(ServeDir::new("dist"))
        .layer(axum::middleware::from_fn(
            |req: Request, next: axum::middleware::Next| async move {
                if req.method() == axum::http::Method::POST
                    && req
                        .headers()
                        .get("sec-fetch-site")
                        .is_some_and(|v| v == "cross-site" || v == "same-site")
                {
                    return StatusCode::FORBIDDEN.into_response();
                }
                let mut res = next.run(req).await;
                if env::var("CINEORBE_SECURE").as_deref() == Ok("1") {
                    res.headers_mut().insert(
                        "strict-transport-security",
                        "max-age=86400".parse().unwrap(),
                    );
                }
                res.headers_mut()
                    .insert("x-content-type-options", "nosniff".parse().unwrap());
                res.headers_mut()
                    .insert("referrer-policy", "no-referrer".parse().unwrap());
                res.headers_mut()
                    .insert("cache-control", "private, no-store".parse().unwrap());
                res.headers_mut()
                    .insert("x-frame-options", "DENY".parse().unwrap());
                res
            },
        ));
    let mut addr = "127.0.0.1:8080";
    if let Ok(pass) = env::var("CINEORBE_PASSWORD") {
        assert!(pass.len() >= 12);
        use base64::Engine;
        use subtle::ConstantTimeEq;
        let encoded = base64::engine::general_purpose::STANDARD.encode(format!("cineorbe:{pass}"));
        let expected = Sha256::digest(format!("Basic {encoded}"));
        app = app.layer(axum::middleware::from_fn(
            move |req: Request, next: axum::middleware::Next| async move {
                let supplied = req
                    .headers()
                    .get("authorization")
                    .map(|h| h.as_bytes())
                    .unwrap_or_default();
                if bool::from(Sha256::digest(supplied).ct_eq(&expected)) {
                    next.run(req).await
                } else {
                    (
                        StatusCode::UNAUTHORIZED,
                        [(
                            "www-authenticate",
                            r#"Basic realm="Cineorbe", charset="UTF-8""#,
                        )],
                    )
                        .into_response()
                }
            },
        ));
        if env::var("CINEORBE_NETWORK").as_deref() == Ok("1") {
            addr = "0.0.0.0:8080"
        }
    }
    if env::var("CINEORBE_ENGINE").as_deref() == Ok("1") {
        addr = "0.0.0.0:8080";
        if !db()
            .unwrap()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM accounts WHERE id=1)",
                [],
                |r| r.get::<_, bool>(0),
            )
            .unwrap()
        {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open("data/setup-key")
                .expect("No se puede escribir en /config");
            writeln!(file, "{:032x}", rand::random::<u128>()).unwrap();
            println!("Para configurar el administrador consulta /config/setup-key");
        }
    }
    app = app.route(
        "/health",
        get(|| async {
            if db()
                .and_then(|c| {
                    c.query_row("SELECT count(*) FROM profiles", [], |r| r.get::<_, i64>(0))
                        .map_err(|_| FAIL)
                })
                .is_ok()
            {
                StatusCode::OK
            } else {
                FAIL
            }
        }),
    );
    println!("Cineorbe {addr}");
    axum::serve(tokio::net::TcpListener::bind(addr).await.unwrap(), app)
        .await
        .unwrap()
}
