//! Only the scanner walks the NAS. Requests use the last complete inventory.
use super::*;
use rusqlite::params;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
pub static SCANNING: AtomicBool = AtomicBool::new(false);
static REFRESH: AtomicBool = AtomicBool::new(false);

pub fn init() {
    db().unwrap().execute_batch("
 PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS libraries(root TEXT PRIMARY KEY,label TEXT NOT NULL,kind TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,path TEXT NOT NULL,root TEXT NOT NULL,added INTEGER NOT NULL,
  metadata TEXT,poster INTEGER DEFAULT 0,subs INTEGER DEFAULT 0,stamp TEXT);
 CREATE TABLE IF NOT EXISTS favorites(profile INTEGER,id TEXT,PRIMARY KEY(profile,id));
 CREATE TABLE IF NOT EXISTS scan_info(singleton INTEGER PRIMARY KEY,last_scan INTEGER,errors INTEGER);
 ").unwrap();
}
fn default_kind(root: &str) -> &'static str {
    match root.to_lowercase().as_str() {
        "movies" | "peliculas" | "películas" => "movie",
        "series" | "shows" | "tv" => "series",
        _ => "auto",
    }
}
fn inventory() -> rusqlite::Result<Vec<(String, PathBuf, String)>> {
    let mut db = Connection::open("data/library.db")?;
    let files = files();
    let mut pending = vec![];
    let refresh = REFRESH.swap(false, Ordering::Relaxed);
    let known = db
        .prepare("SELECT id,stamp FROM catalog WHERE metadata IS NOT NULL")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let mut batch = Vec::new();
    for (id, p) in files {
        let Some(path) = p.to_str() else { continue };
        let parent = p.parent().unwrap().strip_prefix("media").unwrap();
        let root = parent.iter().next().and_then(|s| s.to_str()).unwrap_or("");
        let stamp = format!(
            "{:?}",
            p.with_extension("nfo")
                .metadata()
                .and_then(|m| m.modified())
                .ok()
        );
        if refresh || known.get(&id) != Some(&stamp) {
            pending.push((id.clone(), p.clone(), stamp));
        }
        batch.push((
            id,
            path.to_owned(),
            root.to_owned(),
            p.with_extension("vtt").is_file(),
        ));
    }
    let tx = db.transaction()?;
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
    tx.execute(
        "DELETE FROM catalog WHERE id NOT IN (SELECT id FROM seen)",
        [],
    )?;
    tx.commit()?;
    Ok(pending)
}
pub async fn run() {
    let seconds = env::var("SCAN_INTERVAL")
        .ok()
        .and_then(|n| n.parse::<u64>().ok())
        .unwrap_or(900)
        .clamp(30, 86400);
    loop {
        SCANNING.store(true, Ordering::Relaxed);
        let mut errors = 0;
        match tokio::task::spawn_blocking(inventory).await {
            Ok(Ok(pending)) => {
                for (id, p, stamp) in pending {
                    let root = p
                        .strip_prefix("media")
                        .ok()
                        .and_then(|p| p.iter().next())
                        .and_then(|r| r.to_str())
                        .unwrap_or("");
                    let kind: String = db()
                        .ok()
                        .and_then(|c| {
                            c.query_row("SELECT kind FROM libraries WHERE root=?", [root], |r| {
                                r.get(0)
                            })
                            .ok()
                        })
                        .unwrap_or_default();
                    let mut command = Command::new("python3");
                    command.env("LIBRARY_KIND", kind);
                    command
                        .arg("metadata.py")
                        .arg(&id)
                        .arg(&p)
                        .kill_on_drop(true);
                    if !matches!(tokio::time::timeout(std::time::Duration::from_secs(200),command.status()).await,Ok(Ok(s)) if s.success())
                    {
                        errors += 1;
                        continue;
                    }
                    let path = format!("data/assets/{id}");
                    let Ok(meta) = tokio::fs::read_to_string(format!("{path}.json")).await else {
                        errors += 1;
                        continue;
                    };
                    let poster = std::path::Path::new(&format!("{path}.jpg")).is_file();
                    if db()
                        .and_then(|c| {
                            c.execute(
                                "UPDATE catalog SET metadata=?,poster=?,stamp=? WHERE id=?",
                                params![meta, poster, stamp, id],
                            )
                            .map_err(|_| FAIL)
                        })
                        .is_err()
                    {
                        errors += 1;
                    }
                }
            }
            _ => {
                errors += 1;
                eprintln!("No se pudo actualizar el catálogo");
            }
        }
        if let Ok(c) = db() {
            let _ = c.execute(
                "INSERT OR REPLACE INTO scan_info VALUES(1,unixepoch(),?)",
                [errors],
            );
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
    let root = data["root"].as_str().ok_or(BAD)?;
    let label = data["label"].as_str().ok_or(BAD)?.trim();
    let kind = data["kind"].as_str().ok_or(BAD)?;
    if label.is_empty()
        || label.chars().count() > 60
        || !matches!(kind, "auto" | "movie" | "series" | "personal")
    {
        return Err(BAD);
    }
    if db()?
        .execute(
            "UPDATE libraries SET label=?,kind=? WHERE root=?",
            params![label, kind, root],
        )
        .map_err(|_| FAIL)?
        == 0
    {
        return Err(BAD);
    }
    SCAN.notify_one();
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
pub fn refresh() {
    REFRESH.store(true, Ordering::Relaxed);
}
pub fn stats() -> Result<Json<Value>, Error> {
    let c = db()?;
    let (total, ready): (i64, i64) = c
        .query_row("SELECT count(*),count(metadata) FROM catalog", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|_| FAIL)?;
    let (last, errors) = c
        .query_row("SELECT last_scan,errors FROM scan_info", [], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        })
        .unwrap_or_default();
    let mut libraries = vec![];
    let mut stmt=c.prepare("SELECT root,label,kind,count(c.id) FROM libraries LEFT JOIN catalog c USING(root) GROUP BY root ORDER BY label").map_err(|_|FAIL)?;
    let rows=stmt.query_map([],|r|Ok(json!({"root":r.get::<_,String>(0)?,"label":r.get::<_,String>(1)?,"kind":r.get::<_,String>(2)?,"count":r.get::<_,i64>(3)?}))).map_err(|_|FAIL)?;
    for row in rows {
        libraries.push(row.map_err(|_| FAIL)?)
    }
    let mut q=c.prepare("SELECT p.name,c.path,b.time FROM playback b JOIN profiles p ON p.id=b.profile JOIN catalog c ON c.id=b.id WHERE b.updated>=unixepoch()-15 AND b.time>0").map_err(|_|FAIL)?;
    let recent=q.query_map([],|r|Ok(json!({"name":r.get::<_,String>(0)?,"path":r.get::<_,String>(1)?,"seconds":r.get::<_,f64>(2)?}))).map_err(|_|FAIL)?.collect::<Result<Vec<_>,_>>().map_err(|_|FAIL)?;
    Ok(Json(
        json!({"recent":recent,"folders":accounts::folders(),"libraries":libraries,"last":last,"errors":errors,"scanning":SCANNING.load(Ordering::Relaxed),"total":total,"ready":ready,"busy":JOB.available_permits()==0,"uploads":env::var("CINEORBE_READ_ONLY").as_deref()!=Ok("1")}),
    ))
}
pub fn read(u: User) -> Result<Json<Vec<Value>>, Error> {
    let c = db()?;
    let mut q=c.prepare("SELECT c.id,c.path,c.added,c.metadata,c.poster,c.subs,c.root,l.label,l.kind,coalesce(p.time,0.0),coalesce(p.updated,0),f.id IS NOT NULL
 FROM catalog c JOIN libraries l USING(root)
 LEFT JOIN playback p ON p.id=c.id AND p.profile=?1
 LEFT JOIN favorites f ON f.id=c.id AND f.profile=?1
 WHERE ?2='' OR c.root=?2 ORDER BY c.added DESC,c.path").map_err(|_|FAIL)?;
    let rows=q.query_map(params![u.id,u.folder],|r|{
 let p=PathBuf::from(r.get::<_,String>(1)?);
 let meta=r.get::<_,Option<String>>(3)?.and_then(|v|serde_json::from_str::<Value>(&v).ok()).unwrap_or_default();
 let title=meta["title"].as_str().map(String::from).unwrap_or_else(||p.file_stem().unwrap().to_string_lossy().replace(['.','_']," "));
 Ok(json!({"id":r.get::<_,String>(0)?,"added":r.get::<_,i64>(2)?,"meta":meta,"poster":r.get::<_,bool>(4)?,"subs":r.get::<_,bool>(5)?,"root":r.get::<_,String>(6)?,"library":r.get::<_,String>(7)?,"kind":r.get::<_,String>(8)?,"time":r.get::<_,f64>(9)?,"updated":r.get::<_,i64>(10)?,"favorite":r.get::<_,bool>(11)?,"title":title,"folder":p.parent().unwrap().strip_prefix("media").unwrap().to_string_lossy()}))
 }).map_err(|_|FAIL)?;
    Ok(Json(rows.collect::<Result<Vec<_>, _>>().map_err(|_| FAIL)?))
}
