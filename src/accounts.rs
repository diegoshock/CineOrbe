use super::*;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::http::{HeaderMap, header};
use rand::{RngCore, rngs::OsRng};
use rusqlite::params;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const DENIED: Error = StatusCode::UNAUTHORIZED;
const BUSY: Error = StatusCode::TOO_MANY_REQUESTS;
static HASHERS: Semaphore = Semaphore::const_new(2);
static FAILURES: LazyLock<Mutex<HashMap<i64, Vec<Instant>>>> = LazyLock::new(Default::default);

#[derive(Clone)]
pub struct User {
    pub id: i64,
    pub folder: String,
    pub limit: Option<i64>,
}
impl User {
    pub fn admin(&self) -> Result<(), Error> {
        if self.id == 1 {
            Ok(())
        } else {
            Err(StatusCode::FORBIDDEN)
        }
    }
    pub fn allows(&self, p: &std::path::Path) -> bool {
        self.folder.is_empty() || p.starts_with(std::path::Path::new("media").join(&self.folder))
    }
}
pub fn init(db: &Connection) {
    db.execute_batch("CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY,hash TEXT NOT NULL,folder TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS factors(id INTEGER PRIMARY KEY,secret TEXT NOT NULL,recovery TEXT NOT NULL,last INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS enrollment(id INTEGER PRIMARY KEY,token TEXT NOT NULL,secret TEXT NOT NULL,recovery TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS invitation(id INTEGER PRIMARY KEY,hash TEXT NOT NULL,folder TEXT NOT NULL,age INTEGER,expires INTEGER NOT NULL);
 DELETE FROM enrollment WHERE expires<=unixepoch();
 CREATE TABLE IF NOT EXISTS family(id INTEGER PRIMARY KEY, age INTEGER, pin TEXT);
 CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY,avatar INTEGER NOT NULL,options TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS guidance(id TEXT PRIMARY KEY,age INTEGER,markers TEXT);
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,id INTEGER NOT NULL,expires INTEGER NOT NULL);
 CREATE TRIGGER IF NOT EXISTS clear_enrollment AFTER DELETE ON sessions BEGIN DELETE FROM enrollment WHERE token=old.token; END;
 DELETE FROM sessions WHERE expires<=unixepoch();").unwrap()
}
pub fn token(headers: &HeaderMap) -> String {
    let raw = headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .find_map(|c| c.trim().strip_prefix("cineorbe="))
        .unwrap_or("");
    digest(raw)
}
fn digest(raw: &str) -> String {
    format!("{:x}", Sha256::digest(raw))
}
fn user(headers: &HeaderMap) -> Result<Option<User>, Error> {
    db()?.query_row("SELECT id,folder,age FROM sessions JOIN accounts USING(id) LEFT JOIN family USING(id) WHERE token=? AND expires>unixepoch() AND id NOT IN (SELECT id FROM suspended)",[token(headers)],|r|Ok(User{id:r.get(0)?,folder:r.get(1)?,limit:r.get(2)?})).optional().map_err(|_|FAIL)
}
pub async fn protect(mut req: Request, next: axum::middleware::Next) -> Result<Response, Error> {
    let u = user(req.headers())?.ok_or(DENIED)?;
    req.extensions_mut().insert(u);
    Ok(next.run(req).await)
}
pub async fn state(headers: HeaderMap) -> Result<Json<Value>, Error> {
    let db = db()?;
    let current = user(&headers)?.map(|u| u.id);
    let mut q=db.prepare("SELECT p.id,p.name,a.folder,f.age,f.pin IS NOT NULL,coalesce(pref.avatar,0),p.id IN(SELECT id FROM factors),json_extract(pref.options,'$.photo') FROM profiles p LEFT JOIN accounts a USING(id) LEFT JOIN family f USING(id) LEFT JOIN preferences pref USING(id) ORDER BY p.id").map_err(|_|FAIL)?;
    let profiles=q.query_map([],|r|{
 let folder=r.get::<_,Option<String>>(2)?;
 Ok(json!({"photo":r.get::<_,Option<String>>(7)?,"kids":current==Some(r.get::<_,i64>(0)?)&&r.get::<_,Option<i64>>(3)?.is_some_and(|age|age<=12),"mfa":r.get::<_,bool>(6)?,"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"avatar":r.get::<_,i64>(5)?,"pin":r.get::<_,bool>(4)?,"limit":if current==Some(1){r.get::<_,Option<i64>>(3)?}else{None},"enabled":folder.is_some(),"folder":if current==Some(1){folder}else{None}}))
 }).map_err(|_|FAIL)?.collect::<Result<Vec<_>,_>>().map_err(|_|FAIL)?;
    Ok(Json(
        json!({"current":current,"keyRequired":env::var("CINEORBE_ENGINE").as_deref()==Ok("1"),"setup":profiles[0]["enabled"]==false,"profiles":profiles}),
    ))
}
fn field<'a>(data: &'a Value, key: &str) -> Result<&'a str, Error> {
    data[key].as_str().ok_or(BAD)
}
async fn hash(password: &str) -> Result<String, Error> {
    if !(10..=128).contains(&password.chars().count()) {
        return Err(BAD);
    }
    let permit = HASHERS.try_acquire().map_err(|_| BUSY)?;
    let secret = password.to_owned();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        Argon2::default()
            .hash_password(secret.as_bytes(), &SaltString::generate(&mut OsRng))
            .map(|v| v.to_string())
            .map_err(|_| FAIL)
    })
    .await
    .map_err(|_| FAIL)?
}
fn name(data: &Value) -> Result<&str, Error> {
    let s = field(data, "name")?.trim();
    if s.is_empty() || s.chars().count() > 32 || s.chars().any(char::is_control) {
        return Err(BAD);
    }
    Ok(s)
}
fn issue(
    headers: &HeaderMap,
    id: i64,
    expected: &str,
    pin: Option<&str>,
    otp: &str,
) -> Result<Response, Error> {
    let mut b = [0u8; 32];
    OsRng.fill_bytes(&mut b);
    let raw = digest(&format!("{b:?}"));
    let mut conn = db()?;
    let db = conn.transaction().map_err(|_| FAIL)?;
    db.execute(
        "DELETE FROM sessions WHERE token=? OR expires<=unixepoch()",
        [token(headers)],
    )
    .map_err(|_| FAIL)?;
    if db.execute("INSERT INTO sessions SELECT ?,id,unixepoch()+43200 FROM accounts LEFT JOIN family USING(id) WHERE id=? AND hash=? AND pin IS ? AND id NOT IN (SELECT id FROM suspended)",params![digest(&raw),id,expected,pin]).map_err(|_|FAIL)?!=1{return Err(DENIED)}
    let recovered = check_factor(&db, id, otp)?;
    let agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("Desconocido")
        .chars()
        .take(180)
        .collect::<String>();
    db.execute(
        "INSERT INTO devices VALUES(?,hex(randomblob(16)),?,unixepoch())",
        params![digest(&raw), agent],
    )
    .map_err(|_| FAIL)?;
    db.commit().map_err(|_| FAIL)?;
    if recovered {
        ops::log(
            "warn",
            &format!("Segundo factor desactivado mediante recuperación · perfil {id}"),
        );
    }
    ops::log("info", &format!("Inicio de sesión · perfil {id}"));
    let secure = if env::var("CINEORBE_SECURE").as_deref() == Ok("1") {
        "; Secure"
    } else {
        ""
    };
    Ok((
        [(
            header::SET_COOKIE,
            format!("cineorbe={raw}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200{secure}"),
        )],
        Json(id),
    )
        .into_response())
}
pub async fn setup(headers: HeaderMap, Json(data): Json<Value>) -> Result<Response, Error> {
    if env::var("CINEORBE_ENGINE").as_deref() == Ok("1") {
        let key = std::fs::read_to_string("data/setup-key").map_err(|_| StatusCode::FORBIDDEN)?;
        if key.trim().len() != 32 || field(&data, "key")?.trim() != key.trim() {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    let name = name(&data)?;
    let pass = hash(field(&data, "password")?).await?;
    let mut db = db()?;
    let tx = db.transaction().map_err(|_| FAIL)?;
    tx.execute("INSERT INTO accounts VALUES(1,?,'')", [&pass])
        .map_err(|_| StatusCode::CONFLICT)?;
    tx.execute("UPDATE profiles SET name=? WHERE id=1", [name])
        .map_err(|_| StatusCode::CONFLICT)?;
    tx.commit().map_err(|_| FAIL)?;
    if env::var("CINEORBE_ENGINE").as_deref() == Ok("1") {
        let _ = std::fs::remove_file("data/setup-key");
    }
    issue(&headers, 1, &pass, None, "")
}
fn throttle(id: i64) -> Result<(), Error> {
    {
        let mut guard = FAILURES.lock().unwrap();
        let attempts = guard.entry(id).or_default();
        attempts.retain(|t| t.elapsed() < Duration::from_secs(60));
        if attempts.len() >= 6 {
            return Err(BUSY);
        }
        attempts.push(Instant::now());
    }
    Ok(())
}
pub async fn login(headers: HeaderMap, Json(data): Json<Value>) -> Result<Response, Error> {
    let id = data["id"].as_i64().ok_or(BAD)?;
    let secret = field(&data, "password")?.to_owned();
    let code = data["pin"].as_str().unwrap_or("").to_string();
    let (expected, pin): (String, Option<String>) = db()?
        .query_row(
            "SELECT hash,pin FROM accounts LEFT JOIN family USING(id) WHERE id=? AND id NOT IN (SELECT id FROM suspended)",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| DENIED)?;
    let permit = HASHERS.try_acquire().map_err(|_| BUSY)?;
    throttle(id)?;
    let verified = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        Argon2::default()
            .verify_password(
                secret.as_bytes(),
                &PasswordHash::new(&expected).map_err(|_| FAIL)?,
            )
            .map_err(|_| DENIED)?;
        if let Some(encoded) = &pin {
            Argon2::default()
                .verify_password(
                    format!("cineorbe-pin:{code}").as_bytes(),
                    &PasswordHash::new(encoded).map_err(|_| FAIL)?,
                )
                .map_err(|_| DENIED)?;
        }
        Ok::<_, Error>((expected, pin))
    })
    .await
    .map_err(|_| FAIL)?;
    let result = verified.and_then(|(hash, pin)| {
        issue(
            &headers,
            id,
            &hash,
            pin.as_deref(),
            data["otp"].as_str().unwrap_or("").trim(),
        )
    });
    if result.is_ok() {
        FAILURES.lock().unwrap().remove(&id);
    } else {
        ops::log(
            "warn",
            &format!("Intento de acceso rechazado · perfil {id}"),
        );
    }
    result
}
pub async fn logout(headers: HeaderMap, Json(_): Json<Value>) -> Result<(), Error> {
    db()?
        .execute("DELETE FROM sessions WHERE token=?", [token(&headers)])
        .map_err(|_| FAIL)?;
    Ok(())
}
pub async fn manage(
    Extension(u): Extension<User>,
    Json(data): Json<Value>,
) -> Result<Json<i64>, Error> {
    u.admin()?;
    let folder = field(&data, "folder")?;
    if !folder.is_empty() && !folders().contains(&folder.to_owned()) {
        return Err(BAD);
    }
    let id = data["id"].as_i64().ok_or(BAD)?;
    if id == 1 {
        return Err(BAD);
    }
    let name = name(&data)?;
    let limit = age(&data["limit"])?;
    let code = data["pin"].as_str().unwrap_or("");
    let pin = if code.is_empty() {
        None
    } else {
        if !(4..=8).contains(&code.len()) || !code.bytes().all(|b| b.is_ascii_digit()) {
            return Err(BAD);
        }
        Some(hash(&format!("cineorbe-pin:{code}")).await?)
    };
    let pass = field(&data, "password")?;
    let encoded = if pass.is_empty() && id != 0 {
        None
    } else {
        Some(hash(pass).await?)
    };
    let mut db = db()?;
    let tx = db.transaction().map_err(|_| FAIL)?;
    let id = if id == 0 {
        tx.execute("INSERT INTO profiles(name) VALUES(?)", [name])
            .map_err(|_| StatusCode::CONFLICT)?;
        tx.last_insert_rowid()
    } else {
        if tx
            .execute("UPDATE profiles SET name=? WHERE id=?", params![name, id])
            .map_err(|_| StatusCode::CONFLICT)?
            != 1
        {
            return Err(BAD);
        }
        id
    };
    if let Some(encoded) = encoded {
        tx.execute(
            "INSERT OR REPLACE INTO accounts VALUES(?,?,?)",
            params![id, encoded, folder],
        )
        .map_err(|_| FAIL)?;
    } else if tx
        .execute(
            "UPDATE accounts SET folder=? WHERE id=?",
            params![folder, id],
        )
        .map_err(|_| FAIL)?
        != 1
    {
        return Err(BAD);
    }
    tx.execute("INSERT INTO family VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET age=CASE WHEN ? THEN excluded.age ELSE family.age END,pin=CASE WHEN ? THEN NULL ELSE coalesce(excluded.pin,family.pin) END",
        params![id,limit,pin,data.get("limit").is_some(),data["clearPin"]==true]).map_err(|_|FAIL)?;
    tx.execute("DELETE FROM sessions WHERE id=?", [id])
        .map_err(|_| FAIL)?;
    tx.commit().map_err(|_| FAIL)?;
    Ok(Json(id))
}
pub fn folders() -> Vec<String> {
    let mut list = std::fs::read_dir("media")
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| !catalog::audio_root(name))
        .collect::<Vec<_>>();
    list.sort();
    list
}
pub async fn stats(Extension(u): Extension<User>) -> Result<Json<Value>, Error> {
    u.admin()?;
    catalog::stats()
}

pub fn age(input: &Value) -> Result<Option<i64>, Error> {
    if input.is_null() {
        return Ok(None);
    }
    input
        .as_i64()
        .filter(|n| (0..=18).contains(n))
        .map(Some)
        .ok_or(BAD)
}
pub async fn settings(Extension(u): Extension<User>) -> Result<Json<Value>, Error> {
    let raw: Option<String> = db()?
        .query_row("SELECT options FROM preferences WHERE id=?", [u.id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(|_| FAIL)?;
    Ok(Json(
        raw.and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(json!({})),
    ))
}
pub async fn save_settings(
    Extension(u): Extension<User>,
    Json(data): Json<Value>,
) -> Result<(), Error> {
    let avatar = data["avatar"].as_u64().filter(|v| *v < 8).ok_or(BAD)?;
    let color = field(&data, "color")?;
    if color.len() != 7
        || !color.starts_with('#')
        || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(BAD);
    }
    let rows = [
        "continue",
        "recent",
        "sagas",
        "recommend",
        "trends",
        "premieres",
        "libraries",
    ];
    let mut order = Vec::new();
    if let Some(requested) = data["order"].as_array() {
        for row in requested.iter().filter_map(Value::as_str) {
            if rows.contains(&row) && !order.contains(&row) {
                order.push(row);
            }
        }
    }
    for row in rows {
        if !order.contains(&row) {
            order.push(row);
        }
    }
    let language = |key: &str| {
        data[key]
            .as_str()
            .filter(|s| matches!(*s, "es" | "en" | "fr" | "pt" | "de" | "it" | "ja" | "ko"))
            .unwrap_or("")
    };
    let sub = if data["subLang"] == "off" {
        "off"
    } else {
        language("subLang")
    };
    let size = data["cueSize"]
        .as_u64()
        .filter(|n| matches!(n, 80 | 100 | 125 | 150))
        .unwrap_or(100);
    let photo = data["photo"].as_str().unwrap_or("");
    if !photo.is_empty() {
        use base64::Engine;
        if photo.len() > 48000 {
            return Err(BAD);
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(photo.strip_prefix("data:image/jpeg;base64,").ok_or(BAD)?)
            .map_err(|_| BAD)?;
        if !bytes.starts_with(b"\xff\xd8\xff") || !bytes.ends_with(b"\xff\xd9") {
            return Err(BAD);
        }
    }
    let options = json!({"ambient":data["ambient"]!=false,"glass":data["glass"].as_u64().unwrap_or(12).clamp(5,35),"photo":photo,"audioLang":language("audioLang"),"subLang":sub,"cueSize":size,"yellow":data["yellow"]==true,"solid":data["solid"]==true,"order":order,"avatar":avatar,"color":color,"tv":data["tv"]==true,"autoplay":data["autoplay"]!=false,
    "hidden":(std::iter::once("hero").chain(rows).filter(|k|data["hidden"].as_array().is_some_and(|a|a.iter().any(|v|v==*k))).collect::<Vec<_>>())});
    db()?
        .execute(
            "INSERT OR REPLACE INTO preferences VALUES(?,?,?)",
            params![u.id, avatar, options.to_string()],
        )
        .map_err(|_| FAIL)?;
    Ok(())
}

fn random_key() -> String {
    let mut bytes = [0u8; 20];
    OsRng.fill_bytes(&mut bytes);
    totp_rs::Secret::Raw(bytes.to_vec())
        .to_encoded()
        .to_string()
}
fn step(secret: String, code: &str) -> Result<i64, Error> {
    let bytes = totp_rs::Secret::Encoded(secret)
        .to_bytes()
        .map_err(|_| FAIL)?;
    let otp = totp_rs::TOTP::new(totp_rs::Algorithm::SHA1, 6, 0, 30, bytes).map_err(|_| FAIL)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| FAIL)?
        .as_secs()
        / 30;
    [now, now.saturating_sub(1), now + 1]
        .into_iter()
        .find(|n| otp.check(code, n * 30))
        .map(|n| n as i64)
        .ok_or(DENIED)
}
fn check_factor(c: &Connection, id: i64, code: &str) -> Result<bool, Error> {
    let factor: Option<(String, String)> = c
        .query_row(
            "SELECT secret,recovery FROM factors WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| FAIL)?;
    let Some((secret, recovery)) = factor else {
        return Ok(false);
    };
    if digest(code) == recovery {
        c.execute("DELETE FROM factors WHERE id=?", [id])
            .map_err(|_| FAIL)?;
        c.execute("DELETE FROM sessions WHERE id=?", [id])
            .map_err(|_| FAIL)?;
        return Ok(true);
    }
    let tick = step(secret, code)?;
    if c.execute(
        "UPDATE factors SET last=?1 WHERE id=?2 AND last<?1",
        params![tick, id],
    )
    .map_err(|_| FAIL)?
        != 1
    {
        return Err(DENIED);
    }
    Ok(false)
}
pub async fn security(
    Extension(u): Extension<User>,
    headers: HeaderMap,
    Json(data): Json<Value>,
) -> Result<Json<Value>, Error> {
    let id = u.id;
    let current = token(&headers);
    let action = field(&data, "action")?;
    if action == "begin" {
        throttle(id)?;
        let password = field(&data, "password")?.to_owned();
        let hash: String = db()?
            .query_row("SELECT hash FROM accounts WHERE id=?", [id], |r| r.get(0))
            .map_err(|_| FAIL)?;
        let permit = HASHERS.try_acquire().map_err(|_| BUSY)?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            Argon2::default()
                .verify_password(
                    password.as_bytes(),
                    &PasswordHash::new(&hash).map_err(|_| FAIL)?,
                )
                .map_err(|_| BAD)
        })
        .await
        .map_err(|_| FAIL)??;
    }
    let mut conn = db()?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAIL)?;
    if !tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE token=? AND id=? AND expires>unixepoch())",
            params![current, id],
            |r| r.get::<_, bool>(0),
        )
        .map_err(|_| FAIL)?
    {
        return Err(DENIED);
    }
    let mut result = json!({});
    match action {
        "begin" => {
            let secret = random_key();
            let recovery = random_key();
            if tx.execute("INSERT OR REPLACE INTO enrollment SELECT ?1,?2,?3,?4,unixepoch()+600 WHERE NOT EXISTS(SELECT 1 FROM factors WHERE id=?1)",params![id,current,secret,digest(&recovery)]).map_err(|_|FAIL)?!=1{return Err(BAD)}
            result = json!({"secret":secret,"recovery":recovery});
        }
        "confirm" => {
            throttle(id)?;
            let secret: String = tx
                .query_row(
                    "SELECT secret FROM enrollment WHERE id=? AND token=? AND expires>unixepoch()",
                    params![id, current],
                    |r| r.get(0),
                )
                .map_err(|_| BAD)?;
            let tick = step(secret, field(&data, "otp")?).map_err(|_| BAD)?;
            tx.execute(
                "INSERT INTO factors SELECT id,secret,recovery,? FROM enrollment WHERE id=?",
                params![tick, id],
            )
            .map_err(|_| BAD)?;
            tx.execute("DELETE FROM enrollment WHERE id=?", [id])
                .map_err(|_| FAIL)?;
            tx.execute(
                "DELETE FROM sessions WHERE id=? AND token<>?",
                params![id, current],
            )
            .map_err(|_| FAIL)?;
        }
        "revoke"=>{
            if tx.execute("DELETE FROM sessions WHERE id=? AND token<>? AND token=(SELECT token FROM devices WHERE device=?)",params![id,current,field(&data,"device")?]).map_err(|_|FAIL)?!=1{return Err(BAD)}
        }
        "others" => {
            tx.execute(
                "DELETE FROM sessions WHERE id=? AND token<>?",
                params![id, current],
            )
            .map_err(|_| FAIL)?;
        }
        "invite" => {
            u.admin()?;
            let folder = field(&data, "folder")?;
            if !folders().iter().any(|s| s == folder) {
                return Err(BAD);
            }
            let limit = age(&data["limit"])?;
            let code = random_key();
            tx.execute(
                "INSERT OR REPLACE INTO invitation VALUES(1,?,?,?,unixepoch()+3600)",
                params![digest(&code), folder, limit],
            )
            .map_err(|_| FAIL)?;
            result = json!({"code":code});
        }
        "cancel" => {
            u.admin()?;
            tx.execute("DELETE FROM invitation", []).map_err(|_| FAIL)?;
        }
        _ => return Err(BAD),
    }
    tx.commit().map_err(|_| FAIL)?;
    let event = match action {
        "confirm" => "Segundo factor activado",
        "others" => "Otras sesiones cerradas",
        "revoke" => "Dispositivo desconectado",
        "invite" => "Invitación creada",
        "cancel" => "Invitación revocada",
        _ => "Configuración de segundo factor iniciada",
    };
    ops::log("info", &format!("{event} · perfil {id}"));
    Ok(Json(result))
}
pub async fn redeem(Json(data): Json<Value>) -> Result<Json<i64>, Error> {
    let code = digest(field(&data, "code")?.trim());
    let name = name(&data)?;
    if !db()?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM invitation WHERE hash=? AND expires>unixepoch())",
            [&code],
            |r| r.get::<_, bool>(0),
        )
        .map_err(|_| FAIL)?
    {
        return Err(BAD);
    }
    let pass = hash(field(&data, "password")?).await?;
    let mut c = db()?;
    let tx = c.transaction().map_err(|_| FAIL)?;
    let (folder, limit): (String, Option<i64>) = tx
        .query_row(
            "DELETE FROM invitation WHERE hash=? AND expires>unixepoch() RETURNING folder,age",
            [code],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| BAD)?;
    if !folders().contains(&folder) {
        return Err(BAD);
    }
    tx.execute("INSERT INTO profiles(name) VALUES(?)", [name])
        .map_err(|_| StatusCode::CONFLICT)?;
    let id = tx.last_insert_rowid();
    tx.execute(
        "INSERT INTO accounts VALUES(?,?,?)",
        params![id, pass, folder],
    )
    .map_err(|_| FAIL)?;
    tx.execute("INSERT INTO family VALUES(?,?,NULL)", params![id, limit])
        .map_err(|_| FAIL)?;
    tx.commit().map_err(|_| FAIL)?;
    ops::log("info", &format!("Invitación aceptada · perfil {id}"));
    Ok(Json(id))
}

pub async fn devices(
    Extension(u): Extension<User>,
    headers: HeaderMap,
) -> Result<Json<Value>, Error> {
    let c = db()?;
    let mut q=c.prepare("SELECT device,agent,started,token=? FROM devices JOIN sessions USING(token) WHERE id=? AND expires>unixepoch() ORDER BY started DESC").map_err(|_|FAIL)?;
    let entries=q.query_map(params![token(&headers),u.id],|r|Ok(json!({"device":r.get::<_,String>(0)?,"agent":r.get::<_,String>(1)?,"started":r.get::<_,i64>(2)?,"current":r.get::<_,bool>(3)?}))).map_err(|_|FAIL)?.collect::<Result<Vec<_>,_>>().map_err(|_|FAIL)?;
    Ok(Json(json!(entries)))
}
