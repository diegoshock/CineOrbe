//! Administrative actions are restricted to the owner. Restore runs only on startup.
use super::*;
use axum::http::HeaderMap;
use rusqlite::params;
use std::{
    fs,
    os::unix::fs::OpenOptionsExt,
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const ROOT: &str = "data/backups";
const MARKER: &str = "data/restore-next";
static COPY: Mutex<()> = Mutex::new(());
static METRICS: Mutex<Value> = Mutex::new(Value::Null);
pub static JOB_STATE: Mutex<Value> = Mutex::new(Value::Null);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn log(level: &str, message: &str) {
    if let Ok(c) = db() {
        let _ = c.execute(
            "INSERT INTO events(created,level,message) VALUES(unixepoch(),?,?)",
            params![level, message],
        );
    }
}
fn init_tables() {
    db().unwrap().execute_batch("
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,created INTEGER,level TEXT,message TEXT);
      CREATE TRIGGER IF NOT EXISTS trim_events AFTER INSERT ON events BEGIN
        DELETE FROM events WHERE seq<=new.seq-500;
      END;
      CREATE TABLE IF NOT EXISTS streaming(id INTEGER PRIMARY KEY,height INTEGER NOT NULL);
      INSERT OR IGNORE INTO streaming VALUES(1,0);
      CREATE TABLE IF NOT EXISTS schedule(id INTEGER PRIMARY KEY,scan INTEGER,hours INTEGER,next INTEGER);
      CREATE TABLE IF NOT EXISTS suspended(id INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS devices(token TEXT PRIMARY KEY,device TEXT UNIQUE,agent TEXT,started INTEGER);
      CREATE TRIGGER IF NOT EXISTS clear_device AFTER DELETE ON sessions BEGIN
        DELETE FROM devices WHERE token=old.token;
      END;
      INSERT OR IGNORE INTO devices SELECT token,hex(randomblob(16)),'Sesión anterior',expires-43200 FROM sessions;
    ").unwrap();
}
pub fn init() {
    init_tables();
    if fs::create_dir_all(ROOT).is_err() {
        log("error", "No se puede crear /config/backups");
    }
    if std::path::Path::new(MARKER).exists() {
        let result = restore();
        if let Err(e) = result {
            eprintln!("Restauración rechazada: {e}");
            log(
                "error",
                "Restauración rechazada. Revisa la copia y el espacio en /config.",
            );
            let _ = fs::remove_file(MARKER);
        }
    }
    log("info", "Servidor iniciado");
}
fn valid(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".db") else {
        return false;
    };
    let mut pieces = stem.split('-');
    matches!(pieces.next(), Some("manual" | "auto" | "previa"))
        && pieces.next().is_some_and(|s| s.parse::<u64>().is_ok())
        && pieces
            .next()
            .is_some_and(|s| s.len() == 16 && s.chars().all(|c| c.is_ascii_hexdigit()))
        && pieces.next().is_none()
}
fn checked(name: &str) -> Result<Connection, Error> {
    if !valid(name) {
        return Err(BAD);
    }
    let path = PathBuf::from(ROOT).join(name);
    if !path.is_file() || path.is_symlink() {
        return Err(BAD);
    }
    let c = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| BAD)?;
    let integrity: String = c
        .query_row("PRAGMA quick_check", [], |r| r.get(0))
        .map_err(|_| BAD)?;
    if integrity!="ok" || !c.query_row("SELECT EXISTS(SELECT 1 FROM accounts WHERE id=1) AND NOT EXISTS(SELECT 1 FROM sessions) AND (SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('profiles','catalog','libraries','family','guidance','events','preferences','devices','schedule','playback','suspended'))=11",[],|r|r.get::<_,bool>(0)).map_err(|_|BAD)?{return Err(BAD)}
    Ok(c)
}
fn backups() -> Vec<Value> {
    let mut list = vec![];
    if let Ok(entries) = fs::read_dir(ROOT) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !valid(&name) || !entry.file_type().is_ok_and(|f| f.is_file()) {
                continue;
            }
            if let Ok(m) = entry.metadata() {
                let created = name.split('-').nth(1).unwrap().parse::<u64>().unwrap();
                list.push(json!({"created":created,"name":name,"size":m.len()}));
            }
        }
    }
    list.sort_by_key(|v| std::cmp::Reverse(v["created"].as_u64()));
    list
}
fn snapshot(kind: &str) -> Result<String, Error> {
    let name = format!("{kind}-{}-{:016x}.db", now(), rand::random::<u64>());
    let path = PathBuf::from(ROOT).join(&name);
    let tmp = path.with_extension("part");
    fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|_| FAIL)?;
    let result = (|| {
        let src = db()?;
        let mut dst = Connection::open(&tmp).map_err(|_| FAIL)?;
        rusqlite::backup::Backup::new(&src, &mut dst)
            .map_err(|_| FAIL)?
            .run_to_completion(128, Duration::from_millis(5), None)
            .map_err(|_| FAIL)?;
        dst.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM sessions; DELETE FROM devices; DELETE FROM enrollment; DELETE FROM invitation;").map_err(|_|FAIL)?;
        drop(dst);
        fs::rename(&tmp, &path).map_err(|_| FAIL)?;
        checked(&name)?;
        Ok(name.clone())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
        let _ = fs::remove_file(&path);
    }
    result
}
fn pending() -> Option<String> {
    fs::read_to_string(MARKER).ok().filter(|n| valid(n))
}
fn restore() -> Result<(), Error> {
    let name = pending().ok_or(BAD)?;
    let src = checked(&name)?;
    let safety = snapshot("previa")?;
    // Consume the request before modifying the database, so a restart cannot replay it.
    fs::remove_file(MARKER).map_err(|_| FAIL)?;
    let mut dst = db()?;
    rusqlite::backup::Backup::new(&src, &mut dst)
        .map_err(|_| FAIL)?
        .run_to_completion(128, Duration::from_millis(1), None)
        .map_err(|_| FAIL)?;
    // Backups from older versions may predate the current catalog schema.
    init_schema();
    init_tables();
    log(
        "info",
        &format!("Restaurada {name}. Estado anterior en {safety}"),
    );
    Ok(())
}
fn backup(automatic: bool) -> Result<(), Error> {
    let _guard = COPY.try_lock().map_err(|_| StatusCode::CONFLICT)?;
    let name = snapshot(if automatic { "auto" } else { "manual" })?;
    log("info", &format!("Copia verificada · {name}"));
    if automatic {
        let pin = pending();
        for file in backups()
            .iter()
            .filter_map(|v| v["name"].as_str())
            .filter(|n| n.starts_with("auto-"))
            .skip(7)
        {
            if pin.as_deref() != Some(file) {
                let _ = fs::remove_file(PathBuf::from(ROOT).join(file));
            }
        }
    }
    Ok(())
}
pub fn schedule() -> (u64, u64, u64) {
    let default = env::var("SCAN_INTERVAL")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(900)
        .clamp(30, 86400);
    db().ok()
        .and_then(|c| {
            c.query_row("SELECT scan,hours,next FROM schedule WHERE id=1", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .ok()
        })
        .unwrap_or((default, 0, 0))
}
fn scheduled() {
    let (_, hours, next) = schedule();
    if hours > 0 && next <= now() {
        let result = backup(true);
        let delay = if result.is_ok() {
            hours * 3600
        } else {
            log(
                "error",
                "No se pudo crear la copia programada. Reintento en 15 minutos.",
            );
            900
        };
        if let Ok(c) = db() {
            let _ = c.execute(
                "UPDATE schedule SET next=? WHERE next=? AND hours=?",
                params![now() + delay, next, hours],
            );
        }
    }
}
fn disks() -> Vec<Value> {
    let mut out = vec![];
    for (path, label) in [("data", "/config"), ("cache", "/cache")] {
        if let Ok(df) = std::process::Command::new("df")
            .args(["-Pk", path])
            .output()
        {
            let fields = String::from_utf8_lossy(&df.stdout);
            let parts: Vec<_> = fields
                .lines()
                .nth(1)
                .unwrap_or("")
                .split_whitespace()
                .collect();
            if parts.len() >= 6 {
                let bytes = |index: usize| {
                    parts[index]
                        .parse::<u64>()
                        .unwrap_or(0)
                        .saturating_mul(1024)
                };
                out.push(json!({"path":label,"total":bytes(1),"used":bytes(2),"free":bytes(3)}))
            }
        }
    }
    out
}
pub fn ceiling(c: &Connection) -> Result<u64, Error> {
    c.query_row("SELECT height FROM streaming WHERE id=1", [], |r| r.get(0))
        .map_err(|_| FAIL)
}

fn gpu_busy() -> Option<u64> {
    let percent = |s: &str| s.trim().parse::<u64>().ok().filter(|n| *n <= 100);
    if let Ok(out) = std::process::Command::new("timeout")
        .args([
            "2",
            "nvidia-smi",
            "--query-gpu=utilization.gpu",
            "--format=csv,noheader,nounits",
        ])
        .output()
        && out.status.success()
        && let Some(load) = String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(percent)
            .max()
    {
        return Some(load);
    }
    fs::read_dir("/sys/class/drm")
        .ok()?
        .flatten()
        .filter(|d| d.file_name().to_string_lossy().starts_with("card"))
        .filter_map(|d| fs::read_to_string(d.path().join("device/gpu_busy_percent")).ok())
        .filter_map(|s| percent(&s))
        .max()
}
fn transmitted() -> Option<u64> {
    fs::read_to_string("/proc/net/dev")
        .ok()?
        .lines()
        .skip(2)
        .filter_map(|line| line.split_once(':'))
        .filter(|(iface, _)| iface.trim() != "lo")
        .map(|(_, fields)| fields.split_whitespace().nth(8)?.parse::<u64>().ok())
        .sum()
}

fn sample(prev: &mut Option<(u64, u64)>) -> Value {
    let mut cpu = None;
    if let Ok(raw) = fs::read_to_string("/proc/stat") {
        let fields: Vec<u64> = raw
            .lines()
            .next()
            .unwrap_or("")
            .split_whitespace()
            .skip(1)
            .take(8)
            .filter_map(|s| s.parse().ok())
            .collect();
        if fields.len() >= 5 {
            let total = fields.iter().sum::<u64>();
            let idle = fields[3] + fields[4];
            if let Some((last, rest)) = prev.replace((total, idle))
                && total > last
            {
                let delta = total - last;
                cpu = Some(delta.saturating_sub(idle.saturating_sub(rest)) * 100 / delta)
            }
        }
    }
    let mem = fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let bytes = |key: &str| {
        mem.lines()
            .find(|s| s.starts_with(key))
            .and_then(|s| s.split_whitespace().nth(1)?.parse::<u64>().ok())
            .map(|n| n * 1024)
    };
    let ram = bytes("MemTotal:");
    let used = ram
        .zip(bytes("MemAvailable:"))
        .map(|(a, b)| a.saturating_sub(b));
    json!({"gpu":gpu_busy(),"tx":transmitted(),"cpu":cpu,"ram":ram,"used":used,"disks":disks(),"at":now()})
}
pub async fn monitor() {
    let mut prev = None;
    let mut network: Option<(std::time::Instant, u64)> = None;
    loop {
        if let Ok((mut data, updated)) =
            tokio::task::spawn_blocking(move || (sample(&mut prev), prev)).await
        {
            prev = updated;
            let instant = std::time::Instant::now();
            let current = data["tx"].as_u64();
            data["mbps"] = json!(network.zip(current).and_then(|((at, old), tx)| Some(
                tx.checked_sub(old)? as f64 * 8e-6 / instant.duration_since(at).as_secs_f64()
            )));
            network = current.map(|tx| (instant, tx));
            *METRICS.lock().unwrap() = data;
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}
pub async fn timers() {
    loop {
        let _ = tokio::task::spawn_blocking(scheduled).await;
        tokio::time::sleep(Duration::from_secs(30)).await
    }
}
fn rows(c: &Connection, sql: &str) -> Result<Vec<Value>, Error> {
    c.prepare(sql)
        .map_err(|_| FAIL)?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|_| FAIL)?
        .map(|r| serde_json::from_str(&r.map_err(|_| FAIL)?).map_err(|_| FAIL))
        .collect()
}
fn overview(current: String) -> Result<Json<Value>, Error> {
    let c = db()?;
    let events = rows(
        &c,
        "SELECT json_object('at',created,'level',level,'message',message) FROM events ORDER BY seq DESC LIMIT 80",
    )?;
    let people = rows(
        &c,
        "SELECT json_object('id',id,'name',name,'finished',(SELECT count(*) FROM playback WHERE profile=profiles.id AND updated>0 AND time=0),'started',(SELECT count(*) FROM playback WHERE profile=profiles.id AND time>0),'last',(SELECT max(updated) FROM playback WHERE profile=profiles.id),'blocked',id IN(SELECT id FROM suspended),'sessions',(SELECT count(*) FROM sessions s WHERE s.id=profiles.id AND expires>unixepoch())) FROM profiles JOIN accounts USING(id) ORDER BY id",
    )?;
    let devices = rows(
        &c,
        "SELECT json_object('device',device,'name',name,'agent',agent,'started',started,'expires',expires) FROM devices JOIN sessions USING(token) JOIN profiles USING(id) WHERE expires>unixepoch() ORDER BY started DESC",
    )?;
    let own = c
        .query_row("SELECT device FROM devices WHERE token=?", [current], |r| {
            r.get::<_, String>(0)
        })
        .optional()
        .map_err(|_| FAIL)?;
    let (scan, hours, next) = schedule();
    let inventory = catalog::PROGRESS.lock().unwrap().clone();
    let metrics = METRICS.lock().unwrap().clone();
    let job = JOB_STATE.lock().unwrap().clone();
    Ok(Json(
        json!({"ceiling":ceiling(&c)?,"encoder":engine::ENCODER.as_str(),"inventory":inventory,"version":env!("CARGO_PKG_VERSION"),"secure":env::var("CINEORBE_SECURE").as_deref()==Ok("1"),"readonly":env::var("CINEORBE_READ_ONLY").as_deref()==Ok("1"),"metrics":metrics,"job":job,"events":events,"people":people,"devices":devices,"own":own,"backups":backups(),"pending":pending(),"scan":scan,"hours":hours,"next":next}),
    ))
}
pub async fn dashboard(
    Extension(u): Extension<User>,
    headers: HeaderMap,
) -> Result<Json<Value>, Error> {
    u.admin()?;
    tokio::task::spawn_blocking(move || overview(accounts::token(&headers)))
        .await
        .map_err(|_| FAIL)?
}
fn action(data: Value, current: String) -> Result<(), Error> {
    let mut c = db()?;
    let name = data["name"].as_str().unwrap_or("");
    match data["action"].as_str().ok_or(BAD)? {
        "bandwidth" => {
            let h = data["height"]
                .as_u64()
                .filter(|n| matches!(n, 0 | 360 | 480 | 720 | 1080))
                .ok_or(BAD)?;
            c.execute("UPDATE streaming SET height=? WHERE id=1", [h])
                .map_err(|_| FAIL)?;
            log(
                "info",
                &format!("Perfil máximo de conversión actualizado · {h}"),
            );
        }
        "backup" => return backup(false),
        "restore" => {
            let _guard = COPY.try_lock().map_err(|_| StatusCode::CONFLICT)?;
            checked(name)?;
            let tmp = "data/restore-next.part";
            fs::write(tmp, name)
                .and_then(|_| fs::rename(tmp, MARKER))
                .map_err(|_| FAIL)?;
            log("info", &format!("Restauración programada · {name}"));
        }
        "undo" => {
            let _guard = COPY.try_lock().map_err(|_| StatusCode::CONFLICT)?;
            fs::remove_file(MARKER).map_err(|_| BAD)?;
            log("info", "Restauración cancelada");
        }
        "schedule" => {
            let scan = data["scan"]
                .as_u64()
                .filter(|n| (30..=86400).contains(n))
                .ok_or(BAD)?;
            let hours = data["hours"]
                .as_u64()
                .filter(|n| matches!(n, 0 | 6 | 12 | 24 | 168))
                .ok_or(BAD)?;
            let next = if hours == 0 { 0 } else { now() + hours * 3600 };
            c.execute(
                "INSERT OR REPLACE INTO schedule VALUES(1,?,?,?)",
                params![scan, hours, next],
            )
            .map_err(|_| FAIL)?;
            SCAN.notify_one();
            log("info", "Programación actualizada");
        }
        "logoutOthers" => {
            let id = data["id"].as_i64().ok_or(BAD)?;
            let count = c
                .execute(
                    "DELETE FROM sessions WHERE id=? AND token<>?",
                    params![id, current],
                )
                .map_err(|_| FAIL)?;
            log("info", &format!("Perfil {id} · {count} sesiones cerradas"));
        }
        "revoke" => {
            if c.execute("DELETE FROM sessions WHERE token=(SELECT token FROM devices WHERE device=?) AND token<>?",params![name,current]).map_err(|_|FAIL)?!=1{return Err(BAD)}
            log("info", "Sesión de dispositivo revocada");
        }
        "block" => {
            let id = data["id"].as_i64().filter(|n| *n > 1).ok_or(BAD)?;
            let block = data["block"].as_bool().ok_or(BAD)?;
            let tx = c.transaction().map_err(|_| FAIL)?;
            if block {
                if tx
                    .execute(
                        "INSERT OR IGNORE INTO suspended SELECT id FROM accounts WHERE id=?",
                        [id],
                    )
                    .map_err(|_| FAIL)?
                    == 0
                {
                    return Err(BAD);
                }
                tx.execute("DELETE FROM sessions WHERE id=?", [id])
                    .map_err(|_| FAIL)?;
            } else if tx
                .execute("DELETE FROM suspended WHERE id=?", [id])
                .map_err(|_| FAIL)?
                == 0
            {
                return Err(BAD);
            }
            tx.commit().map_err(|_| FAIL)?;
            log(
                "info",
                &format!(
                    "Perfil {id} · {}",
                    if block { "suspendido" } else { "reactivado" }
                ),
            );
        }
        "cancel" => {
            let mut job = JOB_STATE.lock().unwrap();
            if job.is_null() || job["key"] != name {
                return Err(StatusCode::CONFLICT);
            }
            job["cancel"] = json!(true);
        }
        _ => return Err(BAD),
    }
    Ok(())
}
pub async fn command(
    Extension(u): Extension<User>,
    headers: HeaderMap,
    Json(data): Json<Value>,
) -> Result<(), Error> {
    u.admin()?;
    tokio::task::spawn_blocking(move || {
        let result = action(data, accounts::token(&headers));
        if result == Err(FAIL) {
            log(
                "error",
                "Falló una operación de administración. Comprueba espacio y permisos en /config.",
            )
        }
        result
    })
    .await
    .map_err(|_| FAIL)?
}

static CHECK: Semaphore = Semaphore::const_new(1);
pub async fn services(Extension(u): Extension<User>) -> Result<Json<Value>, Error> {
    u.admin()?;
    let _permit = CHECK
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(7),
        tokio::process::Command::new("python3")
            .arg("integrations.py")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| FAIL)?
    .map_err(|_| FAIL)?;
    let state: Value = serde_json::from_slice(&result.stdout).map_err(|_| FAIL)?;
    log("info", "Comprobación de servicios por el administrador");
    Ok(Json(state))
}

static ANALYSIS: Semaphore = Semaphore::const_new(1);
pub async fn sequences(
    Extension(u): Extension<User>,
    Json(data): Json<Value>,
) -> Result<Json<Value>, Error> {
    u.admin()?;
    let key = match data["key"].as_str() {
        Some("intro") => "intro",
        Some("credits") => "credits",
        _ => return Err(BAD),
    };
    if data["action"] == "save" {
        let id = data["id"].as_str().ok_or(BAD)?;
        find(&u, id)?;
        let start = data["interval"][0].as_u64().ok_or(BAD)?;
        let end = data["interval"][1].as_u64().ok_or(BAD)?;
        if end <= start || end - start > 180 {
            return Err(BAD);
        }
        let marker = json!([start, end]).to_string();
        let changes=db()?.execute("INSERT INTO guidance(id,age,markers)
 SELECT id,NULL,json_object(?1,json(?2)) FROM catalog WHERE id=?3 AND stamp=?4 AND json_extract(metadata,'$.seconds')+1>=?5
 ON CONFLICT(id) DO UPDATE SET markers=json_set(coalesce(guidance.markers,'{}'),?6,json(?2))
 WHERE json_type(guidance.markers,?6) IS NULL",params![key,marker,id,data["stamp"].as_str().ok_or(BAD)?,end,format!("$.{key}")]).map_err(|_|FAIL)?;
        if changes == 0 {
            return Err(StatusCode::CONFLICT);
        }
        log("info", "Marca visual guardada por el administrador");
        return Ok(Json(json!(true)));
    }
    let series = data["series"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 512)
        .ok_or(BAD)?;
    let season = data["season"].as_u64().filter(|x| *x <= 9999).ok_or(BAD)?;
    let _permit = ANALYSIS
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let mut cmd = Command::new("python3");
    cmd.args([
        "intro_scan.py",
        "--json",
        &format!("--series={series}"),
        "--season",
        &season.to_string(),
    ])
    .kill_on_drop(true);
    if key == "credits" {
        cmd.arg("--credits");
    }
    let result = tokio::time::timeout(Duration::from_secs(900), cmd.output())
        .await
        .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
        .map_err(|_| FAIL)?;
    if !result.status.success() {
        return Err(FAIL);
    }
    let rows: Value = serde_json::from_slice(&result.stdout).map_err(|_| FAIL)?;
    Ok(Json(
        json!({"rows":rows,"incomplete":!result.stderr.is_empty()}),
    ))
}

pub async fn dispatch(
    Extension(u): Extension<User>,
    Json(data): Json<Value>,
) -> Result<Json<Value>, Error> {
    u.admin()?;
    let id = data["id"].as_i64().ok_or(BAD)?;
    let external = data["external"]
        .as_u64()
        .filter(|n| *n > 0 && *n < 10_000_000_000)
        .ok_or(BAD)?;
    let _permit = CHECK
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let kind: String = db()?
        .query_row(
            "SELECT kind FROM wishes WHERE seq=? AND status='Aceptada'",
            [id],
            |r| r.get(0),
        )
        .map_err(|_| BAD)?;
    let service = if kind == "Serie" { "SONARR" } else { "RADARR" };
    let mode = if data["confirm"] == true {
        "add"
    } else {
        "lookup"
    };
    let result = tokio::time::timeout(
        Duration::from_secs(22),
        Command::new("python3")
            .args(["integrations.py", service, &external.to_string(), mode])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| FAIL)?
    .map_err(|_| FAIL)?;
    let state: Value = serde_json::from_slice(&result.stdout).map_err(|_| FAIL)?;
    if state["added"] == true {
        log("info", &format!("Solicitud {id} enviada a {service}"))
    }
    Ok(Json(state))
}
