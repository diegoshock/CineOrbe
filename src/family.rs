use super::*;
use rusqlite::params;

pub fn init() {
    db().unwrap().execute_batch("
 CREATE TABLE IF NOT EXISTS shares(owner INTEGER,recipient INTEGER,name TEXT, PRIMARY KEY(owner,recipient,name));
 CREATE TRIGGER IF NOT EXISTS forget_shares AFTER DELETE ON collections
 WHEN NOT EXISTS(SELECT 1 FROM collections WHERE profile=old.profile AND name=old.name)
 BEGIN DELETE FROM shares WHERE owner=old.profile AND name=old.name; END;
 CREATE INDEX IF NOT EXISTS received ON shares(recipient);
 CREATE TABLE IF NOT EXISTS wishes(seq INTEGER PRIMARY KEY,profile INTEGER,title TEXT,kind TEXT,status TEXT,created INTEGER);
 CREATE INDEX IF NOT EXISTS personal_wishes ON wishes(profile,seq);
 CREATE TABLE IF NOT EXISTS notices(seq INTEGER PRIMARY KEY AUTOINCREMENT,profile INTEGER,message TEXT,created INTEGER,seen INTEGER DEFAULT 0);
 CREATE INDEX IF NOT EXISTS inbox ON notices(profile,seq);
 CREATE TABLE IF NOT EXISTS activity(profile INTEGER,day TEXT,seconds REAL,PRIMARY KEY(profile,day));
 ").unwrap()
}

fn rows(c: &Connection, sql: &str, id: i64) -> Result<Vec<Value>, Error> {
    let mut q = c.prepare(sql).map_err(|_| FAIL)?;
    q.query_map([id], |r| r.get::<_, String>(0))
        .map_err(|_| FAIL)?
        .map(|r| serde_json::from_str(&r.map_err(|_| FAIL)?).map_err(|_| FAIL))
        .collect()
}

pub async fn home(Extension(u): Extension<User>) -> Result<Json<Value>, Error> {
    let c = db()?;
    let id = u.id;
    let wishes=rows(&c,"SELECT json_object('id',seq,'name',p.name,'title',title,'kind',kind,'status',status,'at',created)
 FROM wishes w JOIN profiles p ON p.id=w.profile WHERE ?1=1 OR profile=?1 ORDER BY status='Pendiente' DESC,seq DESC LIMIT 150",id)?;
    let notices = rows(
        &c,
        "SELECT json_object('id',seq,'at',created,'message',message,'seen',seen) FROM notices WHERE profile=? ORDER BY seq DESC LIMIT 50",
        id,
    )?;
    let people=rows(&c,"SELECT json_object('id',id,'name',name) FROM profiles JOIN accounts USING(id) LEFT JOIN family USING(id)
 WHERE id<>?1 AND (?1=1 OR age IS NULL) AND id NOT IN (SELECT id FROM suspended) ORDER BY name",id)?;
    let sent = rows(
        &c,
        "SELECT json_object('id',recipient,'person',p.name,'list',s.name) FROM shares s JOIN profiles p ON p.id=recipient WHERE owner=? ORDER BY s.name",
        id,
    )?;
    // Evaluate both profiles' current restrictions on every read, including after a library or age change.
    let received=rows(&c,"SELECT json_object('id',owner,'person',p.name,'list',s.name,'items',json_group_array(c.id))
 FROM shares s JOIN profiles p ON p.id=owner JOIN accounts a ON a.id=owner JOIN accounts b ON b.id=recipient
 LEFT JOIN family f ON f.id=owner LEFT JOIN family r ON r.id=recipient
 JOIN collections x ON x.profile=owner AND x.name=s.name JOIN catalog c ON c.id=x.id
 JOIN libraries l ON l.root=c.root LEFT JOIN guidance g ON g.id=c.id
 WHERE recipient=? AND owner NOT IN (SELECT id FROM suspended) AND l.kind!='disabled'
 AND (r.age IS NULL OR (owner=1 AND g.age<=r.age)) AND (f.age IS NULL OR g.age<=f.age)
 AND (a.folder='' OR c.root=a.folder) AND (b.folder='' OR c.root=b.folder)
 GROUP BY owner,s.name ORDER BY s.name",id)?;
    let activity = rows(
        &c,
        "SELECT json_object('day',day,'seconds',round(seconds)) FROM activity WHERE profile=? AND day>=date('now','-6 days') ORDER BY day",
        id,
    )?;
    Ok(Json(
        json!({"people":people,"sent":sent,"received":received,"wishes":wishes,"notices":notices,"activity":activity}),
    ))
}

fn notify(c: &Connection, id: i64, message: &str) -> Result<(), Error> {
    c.execute(
        "INSERT INTO notices(profile,message,created) VALUES(?,?,unixepoch())",
        params![id, message],
    )
    .map_err(|_| FAIL)?;
    c.execute("DELETE FROM notices WHERE profile=?1 AND seq NOT IN (SELECT seq FROM notices WHERE profile=?1 ORDER BY seq DESC LIMIT 50)",[id]).map_err(|_|FAIL)?;
    Ok(())
}
pub async fn change(Extension(u): Extension<User>, Json(data): Json<Value>) -> Result<(), Error> {
    let mut connection = db()?;
    let c = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAIL)?;
    let id = u.id;
    let number = |k: &str| data[k].as_i64().filter(|v| *v > 0).ok_or(BAD);
    let text = |k: &str, max: usize| {
        data[k]
            .as_str()
            .map(str::trim)
            .filter(|s| {
                !s.is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control)
            })
            .ok_or(BAD)
    };
    match data["action"].as_str().ok_or(BAD)? {
        "read" => {
            c.execute(
                "UPDATE notices SET seen=1 WHERE profile=? AND seq<=?",
                params![id, number("id")?],
            )
            .map_err(|_| FAIL)?;
        }
        "request" => {
            let title = text("title", 120)?;
            let kind = text("kind", 16)?;
            if !matches!(kind, "Película" | "Serie") {
                return Err(BAD);
            }
            let count=c.execute("INSERT INTO wishes(profile,title,kind,status,created) SELECT ?1,?2,?3,'Pendiente',unixepoch()
 WHERE (SELECT count(*) FROM wishes WHERE profile=?1 AND created>unixepoch()-86400)<20
 AND NOT EXISTS(SELECT 1 FROM wishes WHERE profile=?1 AND title=?2 COLLATE NOCASE AND kind=?3 AND status IN ('Pendiente','Aceptada'))",params![id,title,kind]).map_err(|_|FAIL)?;
            if count == 0 {
                return Err(StatusCode::CONFLICT);
            }
            notify(&c, 1, "Nueva solicitud en Familia")?;
        }
        "respond" => {
            u.admin()?;
            let status = text("status", 16)?;
            if !matches!(status, "Aceptada" | "Disponible" | "Rechazada") {
                return Err(BAD);
            }
            let who=c.query_row("UPDATE wishes SET status=?1 WHERE seq=?2 AND (status='Pendiente' OR (status='Aceptada' AND ?1!='Aceptada')) RETURNING profile",params![status,number("id")?],|r|r.get(0)).map_err(|_|BAD)?;
            notify(&c, who, &format!("Solicitud actualizada · {status}"))?;
        }
        "share" | "unshare" => {
            let target = number("id")?;
            let list = text("list", 60)?;
            if target == id {
                return Err(BAD);
            }
            if data["action"] == "share" {
                let n=c.execute("INSERT OR IGNORE INTO shares SELECT ?1,?2,?3 WHERE EXISTS(SELECT 1 FROM collections WHERE profile=?1 AND name=?3) AND EXISTS(SELECT 1 FROM accounts LEFT JOIN family USING(id) WHERE id=?2 AND (?1=1 OR age IS NULL) AND id NOT IN (SELECT id FROM suspended))",params![id,target,list]).map_err(|_|FAIL)?;
                if n == 0 {
                    return Err(StatusCode::CONFLICT);
                }
                notify(&c, target, "Han compartido una lista contigo")?;
            } else {
                c.execute(
                    "DELETE FROM shares WHERE owner=? AND recipient=? AND name=?",
                    params![id, target, list],
                )
                .map_err(|_| FAIL)?;
            }
        }
        _ => return Err(BAD),
    }
    c.commit().map_err(|_| FAIL)
}
