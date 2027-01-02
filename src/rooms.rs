use super::*;
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
struct Room {
    owner: i64,
    item: String,
    at: Instant,
    position: f64,
    playing: bool,
}
static ROOMS: LazyLock<Mutex<HashMap<String, Room>>> = LazyLock::new(Default::default);
pub async fn sync(
    Extension(u): Extension<User>,
    Json(data): Json<Value>,
) -> Result<Json<Value>, Error> {
    let item = data["item"].as_str().ok_or(BAD)?;
    find(&u, item)?;
    let action = data["action"].as_str().ok_or(BAD)?;
    let mut rooms = ROOMS.lock().map_err(|_| FAIL)?;
    rooms.retain(|_, v| v.at.elapsed() < Duration::from_secs(30));
    let code = if action == "create" {
        if u.limit.is_some() {
            return Err(StatusCode::FORBIDDEN);
        }
        if rooms.len() >= 128 {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        format!("{:016x}", rand::random::<u64>())
    } else {
        data["code"].as_str().ok_or(BAD)?.to_owned()
    };
    let missing = StatusCode::NOT_FOUND;
    if action != "create" {
        let r = rooms.get(&code).filter(|r| r.item == item).ok_or(missing)?;
        if action == "join" {
            let position = r.position
                + if r.playing {
                    r.at.elapsed().as_secs_f64()
                } else {
                    0.
                };
            return Ok(Json(json!({"position":position,"playing":r.playing})));
        }
        if r.owner != u.id {
            return Err(StatusCode::FORBIDDEN);
        }
        if action == "leave" {
            rooms.remove(&code);
            return Ok(Json(Value::Null));
        }
        if action != "update" {
            return Err(BAD);
        }
    }
    let position = data["position"]
        .as_f64()
        .filter(|x| (0.0..=604800.).contains(x))
        .ok_or(BAD)?;
    let playing = data["playing"].as_bool().ok_or(BAD)?;
    rooms.insert(
        code.clone(),
        Room {
            owner: u.id,
            item: item.to_owned(),
            at: Instant::now(),
            position,
            playing,
        },
    );
    Ok(Json(json!({"code":code})))
}
