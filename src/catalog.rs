//! Only the scanner walks the NAS. Requests use the last complete inventory.
use super::*;
use rusqlite::params;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
pub static SCANNING: AtomicBool = AtomicBool::new(false);
static RETRY: AtomicBool = AtomicBool::new(false);
static REFRESH: AtomicBool = AtomicBool::new(false);

pub fn init() {
    db().unwrap().execute_batch("
 PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS libraries(root TEXT PRIMARY KEY,label TEXT NOT NULL,kind TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,path TEXT NOT NULL,root TEXT NOT NULL,added INTEGER NOT NULL,
  metadata TEXT,poster INTEGER DEFAULT 0,subs INTEGER DEFAULT 0,stamp TEXT);
 CREATE TABLE IF NOT EXISTS favorites(profile INTEGER,id TEXT,PRIMARY KEY(profile,id));
 CREATE TABLE IF NOT EXISTS providers(root TEXT PRIMARY KEY,provider TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS locales(root TEXT PRIMARY KEY,locale TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS edits(id TEXT PRIMARY KEY,fields TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS custom_art(id TEXT,slot TEXT,mime TEXT,bytes BLOB,revision TEXT,PRIMARY KEY(id,slot));
 CREATE TABLE IF NOT EXISTS matches(id TEXT PRIMARY KEY,external TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS collections(profile INTEGER,id TEXT,name TEXT,PRIMARY KEY(profile,id,name));
 CREATE TABLE IF NOT EXISTS revision(singleton INTEGER PRIMARY KEY,version INTEGER NOT NULL);
 INSERT OR IGNORE INTO revision VALUES(1,0);
 CREATE INDEX IF NOT EXISTS trend_age ON playback(updated);
 CREATE INDEX IF NOT EXISTS catalog_root ON catalog(root);
 CREATE INDEX IF NOT EXISTS trends ON playback(id,updated);
 CREATE TABLE IF NOT EXISTS scan_info(singleton INTEGER PRIMARY KEY,last_scan INTEGER,errors INTEGER);
 ").unwrap();
    let c = db().unwrap();
    for table in [
        "catalog",
        "libraries",
        "favorites",
        "collections",
        "matches",
        "guidance",
        "custom_art",
        "edits",
        "playback",
        "accounts",
        "family",
    ] {
        for op in ["INSERT", "UPDATE", "DELETE"] {
            c.execute_batch(&format!("CREATE TRIGGER IF NOT EXISTS revision_{table}_{op} AFTER {op} ON {table} BEGIN UPDATE revision SET version=version+1 WHERE singleton=1; END;")).unwrap();
        }
    }
}
pub fn audio_root(root: &str) -> bool {
    matches!(root.to_lowercase().as_str(), "music" | "musica" | "música")
}
fn default_kind(root: &str) -> &'static str {
    match root.to_lowercase().as_str() {
        "movies" | "peliculas" | "películas" => "movie",
        "series" | "shows" | "tv" => "series",
        _ => "auto",
    }
}
type ScanJob = (String, PathBuf, String, String, String, String, String);
pub static PROGRESS: LazyLock<std::sync::Mutex<Value>> =
    LazyLock::new(|| std::sync::Mutex::new(Value::Null));
struct Inventory {
    pending: Vec<ScanJob>,
    total: usize,
    offline: Vec<String>,
}
fn inventory() -> Result<Inventory, Box<dyn std::error::Error + Send + Sync>> {
    let mut db = Connection::open("data/library.db")?;
    let files = files()?;
    let total = files.len();
    let mut shared = HashMap::new();

    let mut pending = vec![];
    let refresh = REFRESH.swap(false, Ordering::Relaxed);
    let retry = RETRY.swap(false, Ordering::Relaxed);
    let known = db
        .prepare(
            "SELECT id,stamp FROM catalog WHERE metadata IS NOT NULL AND stamp IS NOT NULL
          AND coalesce(json_extract(metadata,'$.retryAt'), 9223372036854775807)>unixepoch()
          AND NOT (?1 AND coalesce(json_extract(metadata,'$.matched'),1)=0)",
        )?
        .query_map([retry], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let settings=db.prepare("SELECT root,kind,coalesce(locale,'es-ES'),coalesce(provider,'legacy') FROM libraries LEFT JOIN locales USING(root) LEFT JOIN providers USING(root)")?.query_map([],|r|Ok((r.get::<_,String>(0)?,(r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?))))?.collect::<rusqlite::Result<HashMap<_,_>>>()?;
    let overrides = db
        .prepare("SELECT id,external FROM matches")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let online = env::var("TMDB_TOKEN").is_ok_and(|t| !t.trim().is_empty());
    let mut batch = Vec::new();
    for (id, p) in files {
        let Some(path) = p.to_str() else { continue };
        let parent = p.parent().unwrap().strip_prefix("media").unwrap();
        let root = parent.iter().next().and_then(|s| s.to_str()).unwrap_or("");
        let (kind, locale, provider) = settings
            .get(root)
            .cloned()
            .unwrap_or_else(|| (default_kind(root).into(), "es-ES".into(), "legacy".into()));
        let external = overrides.get(&id).cloned().unwrap_or_default();
        if kind != "disabled" {
            let dir = p.parent().unwrap();
            let stem = p.file_stem().unwrap().to_string_lossy();
            let sidecars = [
                p.with_extension("nfo"),
                p.with_extension("jpg"),
                dir.join(format!("{stem}-poster.jpg")),
                dir.join(format!("{stem}-fanart.jpg")),
                dir.join(format!("{stem}-logo.png")),
                dir.join(format!("{stem}-backdrop.jpg")),
            ];
            let mut dates = sidecars
                .iter()
                .map(|p| p.symlink_metadata().and_then(|m| m.modified()).ok())
                .collect::<Vec<_>>();
            for folder in dir
                .ancestors()
                .take(2)
                .filter(|d| d != &std::path::Path::new("media"))
            {
                let common = shared.entry(folder.to_owned()).or_insert_with(|| {
                    [
                        "movie.nfo",
                        "tvshow.nfo",
                        "poster.jpg",
                        "fanart.jpg",
                        "backdrop.jpg",
                        "logo.png",
                        "season.jpg",
                    ]
                    .map(|name| {
                        folder
                            .join(name)
                            .symlink_metadata()
                            .and_then(|m| m.modified())
                            .ok()
                    })
                });
                dates.extend_from_slice(common);
            }
            let schema = if provider == "legacy" {
                "6".into()
            } else {
                format!("7-{provider}")
            };
            let stamp = format!("{schema}-{kind}-{locale}-{external}-{online}-{dates:?}");
            if refresh || known.get(&id) != Some(&stamp) {
                pending.push((
                    id.clone(),
                    p.clone(),
                    stamp,
                    kind,
                    locale,
                    external,
                    provider,
                ));
            }
        }
        batch.push((
            id,
            path.to_owned(),
            root.to_owned(),
            p.with_extension("vtt").is_file(),
        ));
    }
    let tx = db.transaction()?;
    // Retire audio catalog entries without touching mounted media or playback history.
    tx.execute("DELETE FROM catalog WHERE root IN (SELECT root FROM libraries WHERE kind='music') OR json_extract(metadata,'$.music')=1",[])?;
    tx.execute(
        "UPDATE libraries SET kind='disabled' WHERE kind='music'",
        [],
    )?;
    tx.execute_batch("CREATE TEMP TABLE seen(id TEXT PRIMARY KEY);")?;
    {
        let mut add=tx.prepare("INSERT INTO catalog(id,path,root,added,subs) VALUES(?,?,?,unixepoch(),?) ON CONFLICT(id) DO UPDATE SET subs=excluded.subs WHERE subs<>excluded.subs")?;
        let mut seen = tx.prepare("INSERT INTO seen VALUES(?)")?;
        let mut lib = tx.prepare("INSERT OR IGNORE INTO libraries VALUES(?,?,?)")?;
        for folder in accounts::folders() {
            lib.execute(params![folder, folder, default_kind(&folder)])?;
        }
        for (id, path, root, subs) in batch {
            lib.execute(params![
                root,
                if root.is_empty() { "General" } else { &root },
                default_kind(&root)
            ])?;
            add.execute(params![id, path, root, subs])?;
            seen.execute([id])?;
        }
    }
    // A disconnected Docker mount may look like an empty directory.
    tx.execute_batch(
        "CREATE TEMP TABLE offline AS
        SELECT DISTINCT root FROM catalog
        WHERE root NOT IN (SELECT c.root FROM catalog c JOIN seen USING(id))
          AND root!='' AND root IN (SELECT root FROM libraries WHERE kind!='disabled');",
    )?;
    let offline = tx
        .prepare("SELECT root FROM offline ORDER BY root")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let missing = offline.len();
    tx.execute(
        "DELETE FROM catalog WHERE id NOT IN (SELECT id FROM seen) AND root NOT IN (SELECT root FROM offline)",
        [],
    )?;
    tx.commit()?;
    if missing > 0 {
        ops::log(
            "error",
            &format!(
                "{missing} bibliotecas sin archivos visibles. Se conserva el catálogo anterior. Comprueba los montajes."
            ),
        );
    }
    Ok(Inventory {
        pending,
        total,
        offline,
    })
}
pub async fn run() {
    loop {
        SCANNING.store(true, Ordering::Relaxed);
        let start = std::time::Instant::now();
        *PROGRESS.lock().unwrap() = json!({"phase":"Inventario"});
        let mut errors = 0;
        match tokio::task::spawn_blocking(inventory).await {
            Ok(Ok(Inventory {
                pending,
                total,
                offline,
            })) => {
                errors += offline.len();
                *PROGRESS.lock().unwrap() = json!({"phase":"Metadatos","offline":offline,"files":total,"queued":pending.len(),"done":0});
                for (n, (id, p, stamp, kind, locale, external, provider)) in
                    pending.into_iter().enumerate()
                {
                    PROGRESS.lock().unwrap()["done"] = json!(n);
                    // A queued job may have become private or disabled during a long scan.
                    let active=db().and_then(|c|c.query_row("SELECT EXISTS(SELECT 1 FROM catalog JOIN libraries USING(root) LEFT JOIN providers USING(root) LEFT JOIN locales USING(root) WHERE id=? AND kind=? AND coalesce(provider,'legacy')=? AND coalesce(locale,'es-ES')=?)",params![id,kind,provider,locale],|r|r.get::<_,bool>(0)).map_err(|_|FAIL));
                    if !matches!(active, Ok(true)) {
                        continue;
                    }
                    let mut command = Command::new("python3");
                    command
                        .env("REUSE_PROBE", "1")
                        .env("POSTER_PROVIDER", provider)
                        .env("LIBRARY_KIND", kind)
                        .env("LOCALE", locale)
                        .env("MATCH_ID", external);
                    command
                        .arg("metadata.py")
                        .arg(&id)
                        .arg(&p)
                        .kill_on_drop(true);
                    if !matches!(tokio::time::timeout(std::time::Duration::from_secs(200),command.status()).await,Ok(Ok(s)) if s.success())
                    {
                        ops::log("error", &format!("No se pudo analizar {}", p.display()));
                        errors += 1;
                        continue;
                    }
                    let path = format!("data/assets/{id}");
                    let Ok(meta) = tokio::fs::read_to_string(format!("{path}.json")).await else {
                        ops::log("error", &format!("No se pudo analizar {}", p.display()));
                        errors += 1;
                        continue;
                    };
                    let poster = std::path::Path::new(&format!("{path}.jpg")).is_file();
                    if db()
                        .and_then(|c| {
                            c.execute(
                                "UPDATE catalog SET metadata=?1,poster=?2,stamp=?3 WHERE id=?4 AND (metadata IS NOT ?1 OR poster IS NOT ?2 OR stamp IS NOT ?3)",
                                params![meta, poster, stamp, id],
                            )
                            .map_err(|_| FAIL)
                        })
                        .is_err()
                    {
                        ops::log("error", &format!("No se pudo analizar {}", p.display()));
                        errors += 1;
                    }
                }
            }
            failure => {
                errors += 1;
                let reason = match failure {
                    Ok(Err(e)) => e.to_string(),
                    Err(e) => e.to_string(),
                    _ => unreachable!(),
                };
                ops::log(
                    "error",
                    &format!("Inventario interrumpido. Se conserva el catálogo. {reason}"),
                );
            }
        }
        if let Ok(c) = db() {
            let _ = c.execute(
                "INSERT OR REPLACE INTO scan_info VALUES(1,unixepoch(),?)",
                [errors],
            );
        }
        ops::log(
            if errors > 0 { "error" } else { "info" },
            &format!("Análisis finalizado · {errors} errores"),
        );
        let seconds = ops::schedule().0;
        {
            let mut summary = PROGRESS.lock().unwrap();
            summary["phase"] = json!(if errors == 0 {
                "Completado"
            } else {
                "Con errores"
            });
            summary["done"] = summary["queued"].clone();
            summary["seconds"] = json!(start.elapsed().as_secs());
            summary["errors"] = json!(errors);
        }
        SCANNING.store(false, Ordering::Relaxed);
        tokio::select! {_=SCAN.notified()=>{},_=tokio::time::sleep(std::time::Duration::from_secs(seconds))=>{}}
    }
}
pub async fn configure(
    Extension(u): Extension<User>,
    Json(data): Json<Value>,
) -> Result<(), Error> {
    u.admin()?;
    let roots: Vec<String> = if let Some(root) = data["root"].as_str() {
        vec![root.into()]
    } else {
        serde_json::from_value(data["roots"].clone()).map_err(|_| BAD)?
    };
    let previous = data["previous"].as_str();
    let label = data["label"].as_str().unwrap_or("").trim();
    let kind = data["kind"].as_str().unwrap_or("");
    let provider = data["provider"].as_str().unwrap_or("legacy");
    if !matches!(
        provider,
        "legacy" | "auto" | "apple" | "cinemeta" | "local" | "tmdb"
    ) {
        return Err(BAD);
    }
    let locale = data["locale"].as_str().unwrap_or("es-ES");
    if roots.is_empty() && previous.is_none()
        || !roots.is_empty()
            && (label.is_empty()
                || label.chars().count() > 60
                || !matches!(
                    kind,
                    "auto" | "movie" | "series" | "personal" | "anime" | "documentary"
                ))
        || locale.len() != 5
        || !locale.is_ascii()
        || !locale[..2].bytes().all(|b| b.is_ascii_lowercase())
        || &locale[2..3] != "-"
        || !locale[3..].bytes().all(|b| b.is_ascii_uppercase())
    {
        return Err(BAD);
    }
    let mut c = db()?;
    let tx = c.transaction().map_err(|_| FAIL)?;
    if let Some(old) = previous
        && tx
            .execute(
                "UPDATE libraries SET kind='disabled' WHERE label=? AND kind!='disabled'",
                [old],
            )
            .map_err(|_| FAIL)?
            == 0
    {
        return Err(BAD);
    }
    for root in roots {
        if tx
            .execute(
                "UPDATE libraries SET label=?,kind=? WHERE root=?",
                params![label, kind, root],
            )
            .map_err(|_| FAIL)?
            == 0
        {
            return Err(BAD);
        }
        if provider != "legacy" {
            tx.execute(
                "INSERT OR REPLACE INTO providers VALUES(?,?)",
                params![root, provider],
            )
            .map_err(|_| FAIL)?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO locales VALUES(?,?)",
            params![root, locale],
        )
        .map_err(|_| FAIL)?;
    }
    if tx.query_row("SELECT count(*) FROM libraries LEFT JOIN locales USING(root) WHERE label=? AND kind!='disabled' AND (kind!=? OR coalesce(locale,'es-ES')!=?)",params![label,kind,locale],|r|r.get::<_,i64>(0)).map_err(|_|FAIL)?>0{return Err(BAD)}
    tx.commit().map_err(|_| FAIL)?;
    SCAN.notify_one();
    Ok(())
}
pub async fn item(
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<(), Error> {
    find(&u, &id)?;
    let c = db()?;
    if let Some(edits) = data.get("edits") {
        u.admin()?;
        editor::save(&c, &id, edits)?;
    } else if let Some(input) = data.get("guidance") {
        u.admin()?;
        let age = accounts::age(input.get("age").ok_or(BAD)?)?;
        let mut markers = json!({});
        for key in ["intro", "credits"] {
            if let Some(range) = input.get(key) {
                let start = range[0].as_f64().ok_or(BAD)?;
                let end = range[1].as_f64().ok_or(BAD)?;
                if start < 0. || end <= start || end > 604800. {
                    return Err(BAD);
                }
                markers[key] = json!([start, end]);
            }
        }
        c.execute(
            "INSERT OR REPLACE INTO guidance VALUES(?,?,?)",
            params![id, age, markers.to_string()],
        )
        .map_err(|_| FAIL)?;
    } else if let Some(on) = data["watched"].as_bool() {
        c.execute(
            if on {
                "INSERT OR REPLACE INTO playback VALUES(?,?,0,unixepoch())"
            } else {
                "DELETE FROM playback WHERE profile=? AND id=?"
            },
            params![u.id, id],
        )
        .map_err(|_| FAIL)?;
    } else if let Some(name) = data["collection"].as_str() {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 60 {
            return Err(BAD);
        }
        c.execute(
            if data["remove"] == true {
                "DELETE FROM collections WHERE profile=? AND id=? AND name=?"
            } else {
                "INSERT OR IGNORE INTO collections VALUES(?,?,?)"
            },
            params![u.id, id, name],
        )
        .map_err(|_| FAIL)?;
    } else if let Some(external) = data["external"].as_str() {
        u.admin()?;
        let digits = external
            .strip_prefix("tt")
            .or_else(|| external.strip_prefix("tmdb:"))
            .or_else(|| external.strip_prefix("apple:"))
            .unwrap_or("");
        if !external.is_empty()
            && (digits.is_empty()
                || digits.len() > 12
                || !digits.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(BAD);
        }
        c.execute(
            "INSERT OR REPLACE INTO matches VALUES(?,?)",
            params![id, external],
        )
        .map_err(|_| FAIL)?;
        SCAN.notify_one();
    } else {
        return Err(BAD);
    }
    Ok(())
}
pub async fn favorite(
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Json(on): Json<bool>,
) -> Result<(), Error> {
    find(&u, &id)?;
    db()?
        .execute(
            if on {
                "INSERT OR IGNORE INTO favorites VALUES(?,?)"
            } else {
                "DELETE FROM favorites WHERE profile=? AND id=?"
            },
            params![u.id, id],
        )
        .map_err(|_| FAIL)?;
    Ok(())
}
pub fn retry_missing() {
    RETRY.store(true, Ordering::Relaxed);
}
pub fn refresh() {
    REFRESH.store(true, Ordering::Relaxed);
}
pub fn stats() -> Result<Json<Value>, Error> {
    let c = db()?;
    let (total, ready): (i64, i64) = c
        .query_row("SELECT count(*),count(metadata) FROM catalog JOIN libraries USING(root) WHERE kind!='disabled'" , [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|_| FAIL)?;
    let (last, errors) = c
        .query_row("SELECT last_scan,errors FROM scan_info", [], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        })
        .unwrap_or_default();
    let mut libraries = vec![];
    let mut stmt=c.prepare("SELECT root,label,kind,count(c.id),coalesce(locale,'es-ES'),coalesce(provider,'legacy') FROM libraries LEFT JOIN locales USING(root) LEFT JOIN providers USING(root) LEFT JOIN catalog c USING(root) GROUP BY root ORDER BY label").map_err(|_|FAIL)?;
    let rows=stmt.query_map([],|r|Ok(json!({"root":r.get::<_,String>(0)?,"label":r.get::<_,String>(1)?,"kind":r.get::<_,String>(2)?,"provider":r.get::<_,String>(5)?,"locale":r.get::<_,String>(4)?,"count":r.get::<_,i64>(3)?}))).map_err(|_|FAIL)?;
    for row in rows {
        let library = row.map_err(|_| FAIL)?;
        if !audio_root(library["root"].as_str().unwrap_or_default()) {
            libraries.push(library)
        }
    }
    let recent = engine::sessions(&c);
    Ok(Json(
        json!({"tmdb":env::var("TMDB_TOKEN").is_ok_and(|v|!v.trim().is_empty()),"encoder":engine::ENCODER.as_str(),"recent":recent,"folders":accounts::folders(),"libraries":libraries,"last":last,"errors":errors,"scanning":SCANNING.load(Ordering::Relaxed),"total":total,"ready":ready,"busy":JOB.available_permits()==0,"uploads":env::var("CINEORBE_READ_ONLY").as_deref()!=Ok("1")}),
    ))
}
static BOOT: LazyLock<u64> = LazyLock::new(rand::random);
pub fn read(u: User, headers: axum::http::HeaderMap) -> Result<Response, Error> {
    let mut conn = db()?;
    let c = conn.transaction().map_err(|_| FAIL)?;
    let (version,cutoff):(i64,i64)=c.query_row("SELECT version,coalesce((SELECT min(updated) FROM playback WHERE updated>=unixepoch()-604800),0) FROM revision WHERE singleton=1",[],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|FAIL)?;
    let tag = format!("W/\"{:x}-{}-{version}-{cutoff}\"", *BOOT, u.id);
    if headers
        .get("if-none-match")
        .is_some_and(|v| v == tag.as_str())
    {
        return Ok((StatusCode::NOT_MODIFIED, [("etag", tag)]).into_response());
    }
    let mut q=c.prepare("SELECT c.id,c.path,c.added,c.metadata,c.poster,c.subs,c.root,l.label,l.kind,coalesce(p.time,0.0),coalesce(p.updated,0),f.id IS NOT NULL,
 (SELECT json_group_array(name) FROM collections WHERE profile=?1 AND id=c.id),
 (SELECT count(*) FROM playback WHERE id=c.id AND updated>=unixepoch()-604800),
 (SELECT external FROM matches WHERE id=c.id),g.age,g.markers,
 (SELECT fields FROM edits WHERE id=c.id),
 (SELECT json_group_object(slot,revision) FROM custom_art WHERE id=c.id)
 FROM catalog c JOIN libraries l USING(root) LEFT JOIN guidance g ON g.id=c.id
 LEFT JOIN playback p ON p.id=c.id AND p.profile=?1
 LEFT JOIN favorites f ON f.id=c.id AND f.profile=?1
 WHERE l.kind!='disabled' AND (?2='' OR c.root=?2) AND (?3 IS NULL OR g.age<=?3) ORDER BY c.added DESC,c.path").map_err(|_|FAIL)?;
    let rows=q.query_map(params![u.id,u.folder,u.limit],|r|{
 let p=PathBuf::from(r.get::<_,String>(1)?);
 let mut meta=r.get::<_,Option<String>>(3)?.and_then(|v|serde_json::from_str::<Value>(&v).ok()).unwrap_or_default();
 let edits=r.get::<_,Option<String>>(17)?.and_then(|s|serde_json::from_str::<Value>(&s).ok()).unwrap_or(json!({}));
 let art=serde_json::from_str::<Value>(&r.get::<_,String>(18)?).unwrap_or(json!({}));
 for (field,v) in edits.as_object().into_iter().flatten(){meta[field]=v.clone();}
 if art["wide"].is_string(){meta["backdrop"]=json!(true);}
 if art["logo"].is_string(){meta["logo"]=json!(true);}
 let title=meta["title"].as_str().map(String::from).unwrap_or_else(||p.file_stem().unwrap().to_string_lossy().replace(['.','_']," "));
 Ok(json!({"id":r.get::<_,String>(0)?,"added":r.get::<_,i64>(2)?,"meta":meta,"edits":edits,"art":art,"poster":art["poster"].is_string() || r.get::<_,bool>(4)?,"subs":r.get::<_,bool>(5)?,"root":r.get::<_,String>(6)?,"library":r.get::<_,String>(7)?,"kind":r.get::<_,String>(8)?,"time":r.get::<_,f64>(9)?,"updated":r.get::<_,i64>(10)?,"favorite":r.get::<_,bool>(11)?,"lists":serde_json::from_str::<Value>(&r.get::<_,String>(12)?).unwrap_or_default(),"trend":r.get::<_,i64>(13)?,"external":r.get::<_,Option<String>>(14)?,"age":r.get::<_,Option<i64>>(15)?,"markers":r.get::<_,Option<String>>(16)?.and_then(|s|serde_json::from_str::<Value>(&s).ok()),"filename":p.file_name().unwrap().to_string_lossy(),"title":title,"folder":p.parent().unwrap().strip_prefix("media").unwrap().to_string_lossy()}))
 }).map_err(|_|FAIL)?;
    let entries = rows.collect::<Result<Vec<_>, _>>().map_err(|_| FAIL)?;
    drop(q);
    drop(c);
    Ok(([("etag", tag)], Json(entries)).into_response())
}
