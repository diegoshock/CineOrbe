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
 CREATE TABLE IF NOT EXISTS family(id INTEGER PRIMARY KEY, age INTEGER, pin TEXT);
 CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY,avatar INTEGER NOT NULL,options TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS guidance(id TEXT PRIMARY KEY,age INTEGER,markers TEXT);
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,id INTEGER NOT NULL,expires INTEGER NOT NULL);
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
    let mut q=db.prepare("SELECT p.id,p.name,a.folder,f.age,f.pin IS NOT NULL,coalesce(pref.avatar,0) FROM profiles p LEFT JOIN accounts a USING(id) LEFT JOIN family f USING(id) LEFT JOIN preferences pref USING(id) ORDER BY p.id").map_err(|_|FAIL)?;
    let profiles=q.query_map([],|r|{
 let folder=r.get::<_,Option<String>>(2)?;
 Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"avatar":r.get::<_,i64>(5)?,"pin":r.get::<_,bool>(4)?,"limit":if current==Some(1){r.get::<_,Option<i64>>(3)?}else{None},"enabled":folder.is_some(),"folder":if current==Some(1){folder}else{None}}))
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
    issue(&headers, 1, &pass, None)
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
    {
        let mut guard = FAILURES.lock().unwrap();
        let attempts = guard.entry(id).or_default();
        attempts.retain(|t| t.elapsed() < Duration::from_secs(60));
        if attempts.len() >= 6 {
            return Err(BUSY);
        }
        attempts.push(Instant::now());
    }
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
    .map_err(|_| FAIL)??;
    FAILURES.lock().unwrap().remove(&id);
    issue(&headers, id, &verified.0, verified.1.as_deref())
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
    let options = json!({"audioLang":language("audioLang"),"subLang":sub,"cueSize":size,"yellow":data["yellow"]==true,"solid":data["solid"]==true,"order":order,"avatar":avatar,"color":color,"tv":data["tv"]==true,"autoplay":data["autoplay"]!=false,
    "hidden":(std::iter::once("hero").chain(rows).filter(|k|data["hidden"].as_array().is_some_and(|a|a.iter().any(|v|v==*k))).collect::<Vec<_>>())});
    db()?
        .execute(
            "INSERT OR REPLACE INTO preferences VALUES(?,?,?)",
            params![u.id, avatar, options.to_string()],
        )
        .map_err(|_| FAIL)?;
    Ok(())
}
