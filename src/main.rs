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
static JOB: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(1));
fn db() -> Result<Connection, Error> {
    Connection::open("data/library.db").map_err(|_| FAIL)
}
fn files() -> Vec<(String, PathBuf)> {
    walkdir::WalkDir::new("media")
        .follow_root_links(false)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| {
            let p = e.into_path();
            if !matches!(
                p.extension()?.to_str()?.to_lowercase().as_str(),
                "mp4" | "mkv" | "webm" | "mov" | "avi" | "m4v"
            ) {
                return None;
            }
            let m = p.metadata().ok()?;
            let key = format!("{:?}:{}:{:?}", p, m.len(), m.modified().ok());
            Some((format!("{:x}", Sha256::digest(key)), p))
        })
        .collect()
}
fn find(id: &str) -> Result<PathBuf, Error> {
    files()
        .into_iter()
        .find(|(k, _)| k == id)
        .map(|v| v.1)
        .ok_or(StatusCode::NOT_FOUND)
}
type ProfileQuery = axum::extract::Query<std::collections::HashMap<String, i64>>;
fn profile(db: &Connection, query: ProfileQuery) -> Result<i64, Error> {
    let id = *query.get("profile").unwrap_or(&1);
    db.query_row("SELECT id FROM profiles WHERE id=?", [id], |row| row.get(0))
        .map_err(|_| BAD)
}
async fn profiles() -> Result<Json<Vec<Value>>, Error> {
    let db = db()?;
    let mut stmt = db
        .prepare("SELECT id,name FROM profiles ORDER BY id")
        .map_err(|_| FAIL)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?}))
        })
        .map_err(|_| FAIL)?;
    Ok(Json(rows.collect::<Result<Vec<_>, _>>().map_err(|_| FAIL)?))
}
async fn create_profile(Json(name): Json<String>) -> Result<Json<i64>, Error> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 32 || name.chars().any(char::is_control) {
        return Err(BAD);
    }
    let db = db()?;
    if db
        .execute(
            "INSERT INTO profiles(name) VALUES(?) ON CONFLICT(name) DO NOTHING",
            [name],
        )
        .map_err(|_| FAIL)?
        == 0
    {
        return Err(StatusCode::CONFLICT);
    }
    Ok(Json(db.last_insert_rowid()))
}
async fn library(query: ProfileQuery) -> Result<Json<Vec<Value>>, Error> {
    tokio::task::spawn_blocking(move || read_library(query))
        .await
        .map_err(|_| FAIL)?
}
fn read_library(query: ProfileQuery) -> Result<Json<Vec<Value>>, Error> {
    let db = db()?;
    let profile = profile(&db, query)?;
    let mut out = vec![];
    for (id, p) in files() {
        let (time, updated) = db
            .query_row(
                "SELECT time,updated FROM playback WHERE profile=? AND id=?",
                rusqlite::params![profile, id],
                |r| Ok((r.get::<_, f64>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()
            .map_err(|_| FAIL)?
            .unwrap_or_default();
        let meta: Value = std::fs::read(format!("data/assets/{id}.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        out.push(json!({
            "id":id,
            "title":p.file_stem().unwrap().to_string_lossy().replace(['.','_'],
            " "),
            "folder":p.parent().unwrap().strip_prefix("media").unwrap().to_string_lossy(),
            "time":time,
            "updated":updated,
            "meta":meta,
            "subs":p.with_extension("vtt").is_file(),
            "poster":std::path::Path::new(&format!("data/assets/{id}.jpg")).exists()
        }));
    }
    Ok(Json(out))
}

async fn progress(
    Path(id): Path<String>,
    query: ProfileQuery,
    Json(t): Json<f64>,
) -> Result<(), Error> {
    find(&id)?;
    if t < 0.0 {
        return Err(BAD);
    }
    let db = db()?;
    let profile = profile(&db, query)?;
    db.execute(
        "INSERT OR REPLACE INTO playback VALUES(?,?,?,unixepoch())",
        rusqlite::params![profile, id, t],
    )
    .map_err(|_| FAIL)?;
    Ok(())
}
async fn stream(Path((id, kind)): Path<(String, String)>, req: Request) -> Result<Response, Error> {
    let mut p = find(&id)?;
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
    Ok(ServeFile::new(p)
        .try_call(req)
        .await
        .unwrap()
        .into_response())
}
async fn convert(
    Path((id, audio)): Path<(String, u8)>,
    Json(_): Json<Value>,
) -> Result<Json<String>, Error> {
    let p = find(&id)?;
    let dir = format!("data/hls/{id}-{audio}");
    let url = format!("/hls/{id}-{audio}/index.m3u8");
    if std::path::Path::new(&dir).exists() {
        return Ok(Json(url));
    }
    let _permit = JOB
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let tmp = format!("data/tmp-{id}-{audio}");
    std::fs::create_dir_all(&tmp).map_err(|_| FAIL)?;
    let encoder = env::var("ENCODER").unwrap_or("libx264".into());
    let status = Command::new("ffmpeg")
        .kill_on_drop(true)
        .args(["-nostdin", "-loglevel", "error", "-y", "-i"])
        .arg(p)
        .args([
            "-map",
            "0:v:0",
            "-map",
            &format!("0:a:{audio}?"),
            "-c:v",
            &encoder,
            "-threads",
            "2",
            "-pix_fmt",
            "yuv420p",
            "-force_key_frames",
            "expr:gte(t,n_forced*6)",
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-f",
            "hls",
            "-hls_time",
            "6",
            "-hls_playlist_type",
            "vod",
            &format!("{tmp}/index.m3u8"),
        ])
        .status()
        .await
        .map_err(|_| FAIL)?;
    if !status.success() {
        return Err(FAIL);
    }
    std::fs::rename(tmp, dir).map_err(|_| FAIL)?;
    Ok(Json(url))
}
#[tokio::main]
async fn main() {
    for d in ["media", "data/assets", "data/hls"] {
        std::fs::create_dir_all(d).unwrap()
    }
    db().unwrap()
        .execute_batch(
            "BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS profiles(id INTEGER PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE NOT NULL);
INSERT OR IGNORE INTO profiles VALUES(1,'Principal');
CREATE TABLE IF NOT EXISTS playback(profile INTEGER NOT NULL,id TEXT NOT NULL,time REAL,updated INTEGER,PRIMARY KEY(profile,id));
CREATE TABLE IF NOT EXISTS progress(id TEXT PRIMARY KEY,time REAL,updated INTEGER);
INSERT OR IGNORE INTO playback SELECT 1,id,time,updated FROM progress;
DROP TABLE progress;
COMMIT;",
        )
        .unwrap();
    tokio::spawn(async {
        loop {
            for (id, p) in files() {
                if !std::path::Path::new(&format!("data/assets/{id}.json")).exists() {
                    let _ = Command::new("python3")
                        .arg("metadata.py")
                        .arg(id)
                        .arg(p)
                        .status()
                        .await;
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    });
    let mut app = Router::new()
        .route("/api/profiles", get(profiles).post(create_profile))
        .route("/api/library", get(library))
        .route("/api/progress/{id}", post(progress))
        .route("/api/convert/{id}/{audio}", post(convert))
        .route("/media/{id}/{kind}", get(stream))
        .nest_service("/assets-media", ServeDir::new("data/assets"))
        .nest_service("/hls", ServeDir::new("data/hls"))
        .fallback_service(ServeDir::new("dist"));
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
    println!("Cineorbe {addr}");
    axum::serve(tokio::net::TcpListener::bind(addr).await.unwrap(), app)
        .await
        .unwrap()
}
