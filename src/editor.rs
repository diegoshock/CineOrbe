use super::*;
use axum::body::Bytes;
use rusqlite::params;

pub fn save(c: &Connection, id: &str, edits: &Value) -> Result<(), Error> {
    for (field, v) in edits.as_object().ok_or(BAD)? {
        let text = v.as_str().ok_or(BAD)?;
        let valid = match field.as_str() {
            "title" | "saga" => text.chars().count() <= 160,
            "overview" => text.chars().count() <= 4000,
            "year" => text.len() == 4 && text.bytes().all(|b| b.is_ascii_digit()),
            "trailer" => {
                text.len() == 11
                    && text
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            }
            _ => false,
        };
        if !valid || text.trim().is_empty() {
            return Err(BAD);
        }
    }
    c.execute(
        "INSERT OR REPLACE INTO edits VALUES(?,?)",
        params![id, edits.to_string()],
    )
    .map_err(|_| FAIL)?;
    Ok(())
}

static SEARCH: Semaphore = Semaphore::const_new(2);
pub async fn candidates(
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<Json<Value>, Error> {
    u.admin()?;
    find(&u, &id)?;
    let q = data["query"].as_str().ok_or(BAD)?.trim();
    if q.is_empty() || q.len() > 512 {
        return Err(BAD);
    }
    let (locale,category,provider):(String,String,String)=db()?.query_row(
        "SELECT coalesce(locale,'es-ES'),
            CASE WHEN kind='series' OR json_extract(metadata,'$.series') IS NOT NULL
                 THEN 'tv' ELSE 'movie' END,coalesce(provider,'legacy')
         FROM catalog JOIN libraries USING(root) LEFT JOIN locales USING(root) LEFT JOIN providers USING(root)
         WHERE id=? AND kind NOT IN ('personal','music') AND coalesce(json_extract(metadata,'$.music'),0)=0",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))
    ).map_err(|_|BAD)?;
    if provider == "local"
        || (matches!(provider.as_str(), "legacy" | "tmdb")
            && env::var("TMDB_TOKEN").unwrap_or_default().trim().is_empty())
    {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    let _permit = SEARCH
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(22),
        Command::new("python3")
            .arg("metadata.py")
            .args(["--search", &category, q])
            .env("POSTER_PROVIDER", provider)
            .env("LOCALE", locale)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
    .map_err(|_| FAIL)?;
    if !result.status.success() {
        return Err(StatusCode::BAD_GATEWAY);
    }
    Ok(Json(
        serde_json::from_slice(&result.stdout).map_err(|_| FAIL)?,
    ))
}

pub async fn art(
    Extension(u): Extension<User>,
    Path((id, slot)): Path<(String, String)>,
) -> Result<Response, Error> {
    find(&u, &id)?;
    let (mime, bytes): (String, Vec<u8>) = db()?
        .query_row(
            "SELECT mime,bytes FROM custom_art WHERE id=? AND slot=?",
            params![id, slot],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| StatusCode::NOT_FOUND)?;
    Ok((
        [
            ("content-type", mime.as_str()),
            ("x-content-type-options", "nosniff"),
            ("content-security-policy", "default-src 'none'; sandbox"),
        ],
        bytes,
    )
        .into_response())
}

pub async fn replace_art(
    Extension(u): Extension<User>,
    Path((id, slot)): Path<(String, String)>,
    body: Bytes,
) -> Result<(), Error> {
    u.admin()?;
    find(&u, &id)?;
    if !matches!(slot.as_str(), "poster" | "wide" | "logo") {
        return Err(BAD);
    }
    if body.is_empty() {
        db()?
            .execute(
                "DELETE FROM custom_art WHERE id=? AND slot=?",
                params![id, slot],
            )
            .map_err(|_| FAIL)?;
        return Ok(());
    }
    let mime = if body.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if body.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else {
        return Err(BAD);
    };
    db()?
        .execute(
            "INSERT OR REPLACE INTO custom_art VALUES(?,?,?, ?,lower(hex(randomblob(8))))",
            params![id, slot, mime, body.as_ref()],
        )
        .map_err(|_| FAIL)?;
    Ok(())
}
