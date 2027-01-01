mod accounts;
mod catalog;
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
        "mp4"
            | "mkv"
            | "webm"
            | "mov"
            | "avi"
            | "m4v"
            | "mp3"
            | "flac"
            | "m4a"
            | "ogg"
            | "opus"
            | "wav"
    )
}
fn files() -> Vec<(String, PathBuf)> {
    walkdir::WalkDir::new("media")
        .follow_root_links(false)
        .into_iter()
        .filter_map(|entry| {
            entry
                .map_err(|e| eprintln!("Error de inventario: {e}"))
                .ok()
        })
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| {
            let p = e.into_path();
            if !video_path(&p) {
                return None;
            }
            let m = p.metadata().ok()?;
            let key = format!("{:?}:{}:{:?}", p, m.len(), m.modified().ok());
            Some((format!("{:x}", Sha256::digest(key)), p))
        })
        .collect()
}
fn find(u: &User, id: &str) -> Result<PathBuf, Error> {
    let path: String = db()?
        .query_row(
            "SELECT path FROM catalog JOIN libraries USING(root) WHERE id=? AND kind != 'disabled'",
            [id],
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
async fn library(Extension(u): Extension<User>) -> Result<Json<Vec<Value>>, Error> {
    tokio::task::spawn_blocking(move || catalog::read(u))
        .await
        .map_err(|_| FAIL)?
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
async fn convert(
    Extension(u): Extension<User>,
    Path((id, audio)): Path<(String, u8)>,
    Json(options): Json<Value>,
) -> Result<Json<String>, Error> {
    let p = find(&u, &id)?;
    let height = options["height"].as_u64().unwrap_or(0);
    if !matches!(height, 0 | 480 | 720 | 1080) {
        return Err(BAD);
    }
    let variant = if height == 0 {
        audio.to_string()
    } else {
        format!("{audio}-{height}")
    };
    let dir = format!("cache/hls/{id}-{variant}");
    let url = format!("/hls/{id}-{variant}/index.m3u8");
    if std::path::Path::new(&dir).exists() {
        return Ok(Json(url));
    }
    if ENCODING.lock().unwrap().as_ref() == Some(&dir)
        && std::path::Path::new(&format!("cache/tmp-{id}-{variant}/index.m3u8")).is_file()
    {
        return Ok(Json(url));
    }
    let permit = JOB
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let tmp = format!("cache/tmp-{id}-{variant}");
    std::fs::create_dir_all(&tmp).map_err(|_| FAIL)?;
    let playlist = format!("{tmp}/index.m3u8");
    // Discard a stale partial playlist before retrying a failed encode.
    if std::path::Path::new(&playlist).exists() {
        std::fs::remove_file(&playlist).map_err(|_| FAIL)?;
    }
    *ENCODING.lock().unwrap() = Some(dir.clone());
    let mut job = tokio::spawn(async move {
        let _permit = permit;
        let _encoding = Encoding;
        let encoder = env::var("ENCODER").unwrap_or("libx264".into());
        let status = Command::new("ffmpeg")
            .kill_on_drop(true)
            .args(["-nostdin", "-loglevel", "error", "-y", "-i"])
            .arg(p)
            .args(if height == 0 {
                vec![]
            } else {
                vec![
                    "-vf".to_string(),
                    format!("scale=-2:trunc(min(ih\\,{height})/2)*2"),
                    "-b:v".to_owned(),
                    match height {
                        480 => "1200k",
                        720 => "2800k",
                        _ => "5500k",
                    }
                    .to_owned(),
                ]
            })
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
                "expr:gte(t,n_forced*3)",
                "-c:a",
                "aac",
                "-ac",
                "2",
                "-f",
                "hls",
                "-hls_time",
                "3",
                "-hls_playlist_type",
                "event",
                "-hls_flags",
                "temp_file",
                &format!("{tmp}/index.m3u8"),
            ])
            .status()
            .await
            .map_err(|_| FAIL)?;
        if !status.success() {
            return Err(FAIL);
        }
        std::fs::rename(tmp, dir).map_err(|_| FAIL)?;
        Ok::<(), Error>(())
    });
    // FFmpeg publishes each segment atomically. The encoder continues when this request ends.
    loop {
        tokio::select! {
          result=&mut job=>{result.map_err(|_|FAIL)??;break;}
          _=tokio::time::sleep(std::time::Duration::from_millis(200))=>{
             if tokio::fs::try_exists(&playlist).await.unwrap_or(false){break}
          }
        }
    }
    Ok(Json(url))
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
    let (audio, height) = track.split_once('-').unwrap_or((track, "0"));
    if !matches!(height, "0" | "480" | "720" | "1080") || audio.parse::<u8>().is_err() {
        return Err(BAD);
    }
    let n = track;
    find(&u, id)?;
    if file != "index.m3u8"
        && !file
            .strip_prefix("index")
            .and_then(|s| s.strip_suffix(".ts"))
            .is_some_and(|s| s.parse::<u32>().is_ok())
    {
        return Err(BAD);
    }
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

#[tokio::main]
async fn main() {
    for d in ["media", "data/assets", "cache/hls"] {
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
    accounts::init(&db().unwrap());
    catalog::init();
    tokio::spawn(catalog::run());
    let mut app = Router::new()
        .route("/api/libraries", post(catalog::configure))
        .route("/api/items/{id}", post(catalog::item))
        .route("/api/favorites/{id}", post(catalog::favorite))
        .route("/api/admin", get(accounts::stats).post(accounts::manage))
        .route("/api/upload/{name}", post(upload))
        .route("/api/scan", post(rescan))
        .route("/api/library", get(library))
        .route("/api/progress/{id}", post(progress))
        .route("/api/convert/{id}/{audio}", post(convert))
        .route("/media/{id}/{kind}", get(stream))
        .route("/assets-media/{file}", get(asset))
        .route("/hls/{dir}/{file}", get(segment))
        .route_layer(axum::middleware::from_fn(accounts::protect))
        .route("/api/session", get(accounts::state))
        .route("/api/setup", post(accounts::setup))
        .route("/api/login", post(accounts::login))
        .route("/api/logout", post(accounts::logout))
        .fallback_service(ServeDir::new("dist"))
        .layer(axum::middleware::from_fn(
            |req: Request, next: axum::middleware::Next| async move {
                let mut res = next.run(req).await;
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
