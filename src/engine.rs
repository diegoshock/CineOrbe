use super::*;
use std::{
    collections::HashMap,
    fs,
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};

type LiveSessions = HashMap<(i64, String), (Instant, Value)>;
static LIVE: LazyLock<Mutex<LiveSessions>> = LazyLock::new(Default::default);
static SUBS: Semaphore = Semaphore::const_new(2);
static HW_FAILURE: Mutex<Option<Instant>> = Mutex::new(None);
pub static ENCODER: LazyLock<String> = LazyLock::new(detect);

fn device(cmd: &mut Command, encoder: &str) {
    if matches!(encoder, "h264_vaapi" | "h264_qsv") {
        cmd.args([
            if encoder == "h264_qsv" {
                "-qsv_device"
            } else {
                "-vaapi_device"
            },
            &env::var("DRI_DEVICE").unwrap_or_else(|_| "/dev/dri/renderD128".into()),
        ]);
    }
}
fn detect() -> String {
    let preference = env::var("ENCODER").unwrap_or_else(|_| "auto".into());
    for encoder in ["h264_nvenc", "h264_qsv", "h264_vaapi"] {
        if preference != "auto" && preference != encoder {
            continue;
        }
        let mut cmd = std::process::Command::new("timeout");
        cmd.args(["10", "ffmpeg", "-nostdin", "-loglevel", "error"]);
        if matches!(encoder, "h264_vaapi" | "h264_qsv") {
            cmd.args([
                if encoder == "h264_qsv" {
                    "-qsv_device"
                } else {
                    "-vaapi_device"
                },
                &env::var("DRI_DEVICE").unwrap_or_else(|_| "/dev/dri/renderD128".into()),
            ]);
        }
        cmd.args(["-f", "lavfi", "-i", "color=size=320x240", "-frames:v", "1"]);
        if encoder == "h264_vaapi" {
            cmd.args(["-vf", "format=nv12,hwupload"]);
        } else if encoder == "h264_qsv" {
            cmd.args(["-vf", "format=nv12"]);
        }
        if cmd
            .args(["-c:v", encoder, "-f", "null", "-"])
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
        {
            return encoder.into();
        }
    }
    "libx264".into()
}

pub async fn heartbeat(
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<(), Error> {
    find(&u, &id)?;
    let client = data["client"]
        .as_str()
        .filter(|c| c.len() <= 48)
        .ok_or(BAD)?;
    let key = (u.id, client.to_owned());
    let mut live = LIVE.lock().unwrap();
    live.retain(|_, (t, _)| t.elapsed().as_secs() < 20);
    let elapsed = live
        .get(&key)
        .filter(|(at, last)| {
            last["id"] == id && last["paused"] == false && at.elapsed().as_secs() < 12
        })
        .map(|(at, _)| at.elapsed().as_secs_f64())
        .unwrap_or_default();
    if data["stop"] == true {
        live.remove(&key);
        return Ok(());
    }
    if live.len() >= 512 && !live.contains_key(&key) {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let mode = data["mode"]
        .as_str()
        .filter(|s| matches!(*s, "Direct Play" | "Direct Stream" | "HLS" | "Adaptativa"))
        .ok_or(BAD)?;
    live.insert(key,(Instant::now(),json!({"id":id,"seconds":data["seconds"].as_f64().unwrap_or_default(),"mode":mode,"paused":data["paused"]==true,"height":data["height"].as_u64().unwrap_or_default()})));
    drop(live);
    if elapsed > 0.0
        && let Ok(c) = db()
    {
        let _=c.execute("INSERT INTO activity VALUES(?,date('now'),?) ON CONFLICT(profile,day) DO UPDATE SET seconds=seconds+excluded.seconds",rusqlite::params![u.id,elapsed]);
    }
    Ok(())
}
pub fn sessions(c: &Connection) -> Vec<Value> {
    let mut live = LIVE.lock().unwrap();
    live.retain(|_, (t, _)| t.elapsed().as_secs() < 20);
    live.iter().filter_map(|((profile,client),(_,v))|{
        let mut entry=v.clone();
        c.query_row("SELECT profiles.name,catalog.path FROM profiles,catalog WHERE profiles.id=? AND catalog.id=?",rusqlite::params![profile,v["id"].as_str()?],|r|{
            entry["name"]=json!(r.get::<_,String>(0)?);
            entry["path"]=json!(r.get::<_,String>(1)?);
            entry["client"]=json!(client);
            Ok(entry)
        }).ok()
    }).collect()
}

fn sidecars(p: &std::path::Path) -> Vec<PathBuf> {
    let mut files = vec![];
    let stem = p.file_stem().unwrap().to_string_lossy();
    if let Ok(entries) = fs::read_dir(p.parent().unwrap()) {
        for e in entries.flatten() {
            let file = e.path();
            let name = e.file_name();
            let Some(suffix) = name
                .to_str()
                .and_then(|s| s.strip_prefix(stem.as_ref()))
                .and_then(|s| s.strip_prefix('.'))
            else {
                continue;
            };
            let (lang, ext) = suffix.rsplit_once('.').unwrap_or(("", suffix));
            if lang.len() <= 24
                && lang
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c))
                && matches!(ext.to_lowercase().as_str(), "srt" | "vtt" | "ass" | "ssa")
                && e.file_type().is_ok_and(|f| f.is_file())
            {
                files.push(file)
            }
        }
    }
    files.sort();
    files
}
async fn probe(p: &std::path::Path) -> Result<(Vec<Value>, Value), Error> {
    let output = tokio::time::timeout(
        Duration::from_secs(20),
        Command::new("ffprobe")
            .kill_on_drop(true)
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=index,codec_type,codec_name,pix_fmt,height:stream_tags=language,title:chapter=start_time,end_time:chapter_tags=title",
                "-of",
                "json",
            ])
            .arg(p)
            .output(),
    )
    .await
    .map_err(|_| FAIL)?
    .map_err(|_| FAIL)?;
    let mut data: Value = serde_json::from_slice(&output.stdout).map_err(|_| FAIL)?;
    let mut markers = json!({});
    for chapter in data["chapters"].as_array().into_iter().flatten() {
        let key = match chapter["tags"]["title"]
            .as_str()
            .unwrap_or("")
            .trim_start_matches(|c: char| c.is_ascii_digit() || " .:-–#".contains(c))
            .trim()
            .to_lowercase()
            .as_str()
        {
            "intro" | "opening credits" | "main titles" | "cabecera" | "opening"
            | "introducción" | "apertura" => "intro",
            "credits"
            | "closing credits"
            | "títulos de crédito"
            | "end credits"
            | "créditos"
            | "créditos finales"
            | "ending" => "credits",
            _ => continue,
        };
        let point = |name: &str| chapter[name].as_str()?.parse::<f64>().ok();
        if let (Some(start), Some(end)) = (point("start_time"), point("end_time"))
            && start >= 0.
            && end > start
            && end.is_finite()
        {
            markers[key] = json!([start, end]);
        }
    }
    Ok((
        data["streams"]
            .as_array_mut()
            .map(std::mem::take)
            .ok_or(FAIL)?,
        markers,
    ))
}
fn text_stream(v: &Value) -> bool {
    v["codec_type"] == "subtitle"
        && matches!(
            v["codec_name"].as_str(),
            Some("subrip" | "ass" | "ssa" | "mov_text" | "webvtt" | "text")
        )
}
pub async fn tracks(
    Extension(u): Extension<User>,
    Path(id): Path<String>,
) -> Result<Json<Value>, Error> {
    let p = find(&u, &id)?;
    let (streams, markers) = probe(&p).await?;
    let mut subtitles = vec![];
    for (n, file) in sidecars(&p).iter().enumerate() {
        subtitles.push(
            json!({"key":format!("e{n}"),"label":file.file_name().unwrap().to_string_lossy()}),
        )
    }
    for v in streams.iter().filter(|v| text_stream(v)) {
        subtitles.push(json!({"key":format!("s{}",v["index"]),"label":format!("{} · {}",v["tags"]["language"].as_str().unwrap_or("Integrado"),v["tags"]["title"].as_str().unwrap_or(v["codec_name"].as_str().unwrap_or("Texto")))}))
    }
    Ok(Json(
        json!({"markers":markers,"subtitles":subtitles,"audio":streams.iter().filter(|s|s["codec_type"]=="audio").map(|s|format!("{} · {}",s["tags"]["language"].as_str().unwrap_or("Audio"),s["codec_name"].as_str().unwrap_or(""))).collect::<Vec<_>>(),"copy":streams.iter().find(|v|v["codec_type"]=="video").is_some_and(copyable)}),
    ))
}
fn copyable(v: &Value) -> bool {
    v["codec_name"] == "h264" && matches!(v["pix_fmt"].as_str(), Some("yuv420p" | "yuvj420p"))
}

pub async fn subtitle(
    Extension(u): Extension<User>,
    Path((id, key)): Path<(String, String)>,
) -> Result<Response, Error> {
    let p = find(&u, &id)?;
    let _permit = SUBS
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let mut cmd = Command::new("ffmpeg");
    cmd.kill_on_drop(true)
        .args(["-nostdin", "-v", "error", "-protocol_whitelist", "file"]);
    if let Some(n) = key.strip_prefix('e') {
        let files = sidecars(&p);
        let file = files.get(n.parse::<usize>().map_err(|_| BAD)?).ok_or(BAD)?;
        if file.metadata().map_err(|_| BAD)?.len() > 16_000_000 {
            return Err(BAD);
        }
        cmd.args([
            "-f",
            match file
                .extension()
                .unwrap()
                .to_string_lossy()
                .to_ascii_lowercase()
                .as_str()
            {
                "srt" => "srt",
                "vtt" => "webvtt",
                _ => "ass",
            },
            "-i",
        ])
        .arg(file);
    } else {
        let index = key
            .strip_prefix('s')
            .ok_or(BAD)?
            .parse::<u32>()
            .map_err(|_| BAD)?;
        if !probe(&p)
            .await?
            .0
            .iter()
            .any(|s| s["index"] == index && text_stream(s))
        {
            return Err(BAD);
        }
        cmd.arg("-i").arg(p).args(["-map", &format!("0:{index}")]);
    }
    let out = tokio::time::timeout(
        Duration::from_secs(120),
        cmd.args(["-fs", "16777216", "-f", "webvtt", "-"]).output(),
    )
    .await
    .map_err(|_| FAIL)?
    .map_err(|_| FAIL)?;
    if !out.status.success() {
        return Err(BAD);
    }
    Ok(([("content-type", "text/vtt; charset=utf-8")], out.stdout).into_response())
}

fn renditions(height: u64, adaptive: bool) -> Vec<(String, u64, u64)> {
    if !adaptive {
        return vec![(
            "index".into(),
            height,
            match height {
                360 => 700,
                480 => 1200,
                720 => 2800,
                1080 => 5500,
                _ => 0,
            },
        )];
    }
    let mut out = vec![];
    for (h, k) in [(360, 700), (480, 1200), (720, 2800), (1080, 5500)] {
        out.push((format!("v{h}"), h, k));
        if h >= height {
            break;
        }
    }
    out
}
pub async fn convert(
    Extension(u): Extension<User>,
    Path((id, audio)): Path<(String, u8)>,
    Json(options): Json<Value>,
) -> Result<Json<String>, Error> {
    let p = find(&u, &id)?;
    let height = options["height"].as_u64().unwrap_or(0);
    let mode = options["mode"].as_str().unwrap_or("fixed");
    if !matches!(mode, "fixed" | "copy" | "auto") || !matches!(height, 0 | 360 | 480 | 720 | 1080) {
        return Err(BAD);
    }
    let limit = ops::ceiling(&db()?)?;
    let height = if limit > 0 && mode == "fixed" && (height == 0 || height > limit) {
        limit
    } else {
        height
    };
    let suffix = match mode {
        "auto" if limit > 0 => format!("-{limit}-auto"),
        "copy" => "-copy".into(),
        "auto" => "-auto".into(),
        _ if height > 0 => format!("-{height}"),
        _ => String::new(),
    };
    let key = format!("{id}-{audio}{suffix}");
    let dir = format!("cache/hls/{key}");
    let tmp = format!("cache/tmp-{key}");
    let playlist = format!("{tmp}/index.m3u8");
    let url = format!("/hls/{key}/index.m3u8");
    if PathBuf::from(&dir).join("index.m3u8").is_file()
        || (ENCODING.lock().unwrap().as_ref() == Some(&dir) && PathBuf::from(&playlist).is_file())
    {
        touch(&dir);
        return Ok(Json(url));
    }
    let permit = JOB
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let (streams, _) = probe(&p).await?;
    let video = streams
        .iter()
        .find(|v| v["codec_type"] == "video")
        .ok_or(BAD)?;
    let count = streams
        .iter()
        .filter(|v| v["codec_type"] == "audio")
        .count();
    if audio as usize >= count.max(1) {
        return Err(BAD);
    }
    let copy = mode == "copy";
    let adaptive = mode == "auto";
    if copy && !copyable(video) {
        return Err(BAD);
    }
    let levels = renditions(
        if adaptive {
            video["height"]
                .as_u64()
                .unwrap_or(720)
                .min(if limit > 0 { limit } else { 1080 })
        } else {
            height
        },
        adaptive,
    );
    if PathBuf::from(&tmp).exists() {
        fs::remove_dir_all(&tmp).map_err(|_| FAIL)?;
    }
    fs::create_dir(&tmp).map_err(|_| FAIL)?;
    *ENCODING.lock().unwrap() = Some(dir.clone());
    *ops::JOB_STATE.lock().unwrap() = json!({"key":format!("{:016x}",rand::random::<u64>()),"path":p.to_string_lossy(),"profile":u.id,"mode":mode,"height":height,"audio":audio,"cancel":false,"encoder":"…","elapsed":0});
    let mut job = tokio::spawn(async move {
        let _permit = permit;
        let _encoding = Encoding;
        let started = Instant::now();
        ops::log("info", &format!("Conversión iniciada · {}", p.display()));
        let mut encoder = if copy {
            "copy"
        } else if HW_FAILURE
            .lock()
            .unwrap()
            .is_some_and(|t| t.elapsed().as_secs() < 300)
        {
            "libx264"
        } else {
            ENCODER.as_str()
        };
        loop {
            let mut cmd = Command::new("ffmpeg");
            cmd.kill_on_drop(true).args([
                "-nostdin",
                "-loglevel",
                "error",
                "-y",
                "-filter_threads",
                "2",
            ]);
            device(&mut cmd, encoder);
            cmd.arg("-i").arg(&p);
            let mut master = String::from("#EXTM3U\n#EXT-X-VERSION:3\n");
            for (name, h, k) in &levels {
                cmd.args([
                    "-map",
                    "0:v:0",
                    "-map",
                    &format!("0:a:{audio}?"),
                    "-c:v",
                    encoder,
                ]);
                if !copy {
                    let mut filter = if *h > 0 {
                        format!("scale=-2:trunc(min(ih\\,{h})/2)*2,")
                    } else {
                        String::new()
                    };
                    filter.push_str(if encoder == "h264_vaapi" {
                        "format=nv12,hwupload"
                    } else if encoder == "h264_qsv" {
                        "format=nv12"
                    } else {
                        "format=yuv420p"
                    });
                    cmd.args([
                        "-vf",
                        &filter,
                        "-threads",
                        "2",
                        "-force_key_frames",
                        "expr:gte(t,n_forced*3)",
                    ]);
                    if encoder == "libx264" {
                        cmd.args(["-preset", "veryfast", "-sc_threshold", "0"]);
                    }
                    if *k > 0 {
                        cmd.args([
                            "-b:v",
                            &format!("{k}k"),
                            "-maxrate",
                            &format!("{k}k"),
                            "-bufsize",
                            &format!("{}k", k * 2),
                        ]);
                    }
                }
                cmd.args([
                    "-c:a",
                    "aac",
                    "-ac",
                    "2",
                    "-b:a",
                    "128k",
                    "-f",
                    "hls",
                    "-hls_time",
                    "3",
                    "-hls_playlist_type",
                    "event",
                    "-hls_flags",
                    "temp_file",
                    "-hls_segment_filename",
                    &format!("{tmp}/{name}{}%d.ts", if adaptive { "-" } else { "" }),
                    &format!("{tmp}/{name}.m3u8"),
                ]);
                master.push_str(&format!(
                    "#EXT-X-STREAM-INF:BANDWIDTH={}\n{name}.m3u8\n",
                    (k + 160) * 1100
                ));
            }
            let mut child = cmd.spawn().map_err(|_| FAIL)?;
            let mut published = false;
            let status = loop {
                let cancel = {
                    let mut state = ops::JOB_STATE.lock().unwrap();
                    state["elapsed"] = json!(started.elapsed().as_secs());
                    state["encoder"] = json!(encoder);
                    state["cancel"] == true
                };
                if cancel {
                    let _ = child.kill().await;
                    let _ = fs::remove_dir_all(&tmp);
                    ops::log("info", "Conversión detenida por administración");
                    return Err(StatusCode::CONFLICT);
                }
                if adaptive
                    && !published
                    && levels
                        .iter()
                        .all(|(name, _, _)| PathBuf::from(format!("{tmp}/{name}.m3u8")).is_file())
                {
                    fs::write(format!("{tmp}/master.part"), &master)
                        .and_then(|_| {
                            fs::rename(format!("{tmp}/master.part"), format!("{tmp}/index.m3u8"))
                        })
                        .map_err(|_| FAIL)?;
                    published = true;
                }
                if let Some(s) = child.try_wait().map_err(|_| FAIL)? {
                    break s;
                }
                tokio::time::sleep(Duration::from_millis(120)).await;
            };
            if status.success() {
                if adaptive && !published {
                    fs::write(format!("{tmp}/index.m3u8"), master).map_err(|_| FAIL)?;
                }
                fs::rename(&tmp, &dir).map_err(|_| FAIL)?;
                ops::log("info", "Conversión completada");
                return Ok::<(), Error>(());
            }
            if copy || encoder == "libx264" || PathBuf::from(format!("{tmp}/index.m3u8")).exists() {
                ops::log(
                    "error",
                    &format!("FFmpeg terminó con {status} · {encoder} · {}", p.display()),
                );
                return Err(FAIL);
            }
            ops::log("error", "Falló la GPU. Se reintenta por CPU");
            *HW_FAILURE.lock().unwrap() = Some(Instant::now());
            ops::log(
                "warn",
                "Falló el codificador de hardware. Se usará CPU durante cinco minutos.",
            );
            encoder = "libx264";
        }
    });
    loop {
        tokio::select! {
            result=&mut job=>{result.map_err(|_|FAIL)??;break;}
            _=tokio::time::sleep(Duration::from_millis(200))=>{if PathBuf::from(&playlist).is_file(){break}}
        }
    }
    Ok(Json(url))
}

pub fn touch(dir: &str) {
    if let Ok(file) = fs::File::open(dir) {
        let _ = file.set_modified(SystemTime::now());
    }
}
fn cleanup() {
    let hours = env::var("CACHE_HOURS")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(24)
        .clamp(1, 720);
    for (root, prefix) in [("cache/hls", ""), ("cache", "tmp-")] {
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(key) = name.to_str().and_then(|s| s.strip_prefix(prefix)) else {
                continue;
            };
            let Some((id, track)) = key.split_once('-') else {
                continue;
            };
            if id.len() != 64
                || !id.bytes().all(|b| b.is_ascii_hexdigit())
                || !valid_track(track)
                || !entry.file_type().is_ok_and(|f| f.is_dir())
            {
                continue;
            }
            if LIVE
                .lock()
                .unwrap()
                .values()
                .any(|(t, v)| t.elapsed().as_secs() < 20 && v["id"] == id)
            {
                continue;
            }
            if entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age.as_secs() > hours * 3600)
            {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
}
pub async fn maintain() {
    tokio::task::spawn_blocking(|| LazyLock::force(&ENCODER))
        .await
        .ok();
    loop {
        let _ = tokio::task::spawn_blocking(|| {
            if let Ok(_permit) = JOB.try_acquire() {
                cleanup()
            }
        })
        .await;
        tokio::time::sleep(Duration::from_secs(900)).await;
    }
}
fn valid_track(track: &str) -> bool {
    let (audio, mode) = track.split_once('-').unwrap_or((track, "0"));
    audio.parse::<u8>().is_ok()
        && matches!(
            mode,
            "0" | "360"
                | "480"
                | "720"
                | "1080"
                | "auto"
                | "copy"
                | "360-auto"
                | "480-auto"
                | "720-auto"
                | "1080-auto"
        )
}
pub fn valid_segment(track: &str, file: &str) -> bool {
    if !valid_track(track) {
        return false;
    }
    if file == "index.m3u8" {
        return true;
    }
    let prefixes: &[&str] = if track.ends_with("-auto") {
        &["v360", "v480", "v720", "v1080"]
    } else {
        &["index"]
    };
    prefixes.iter().any(|prefix| {
        file.strip_prefix(prefix).is_some_and(|tail| {
            tail == ".m3u8"
                || tail
                    .trim_start_matches('-')
                    .strip_suffix(".ts")
                    .is_some_and(|n| n.parse::<u32>().is_ok())
        })
    })
}

static PREVIEWS: Semaphore = Semaphore::const_new(2);

pub async fn preview(
    Extension(u): Extension<User>,
    Path((id, second)): Path<(String, u32)>,
) -> Result<Response, Error> {
    let file = find(&u, &id)?;
    let _slot = PREVIEWS
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new("ffmpeg")
            .kill_on_drop(true)
            .args([
                "-nostdin",
                "-loglevel",
                "error",
                "-threads",
                "1",
                "-ss",
                &second.to_string(),
                "-i",
            ])
            .arg(file)
            .args([
                "-map",
                "0:v:0",
                "-frames:v",
                "1",
                "-filter_threads",
                "1",
                "-vf",
                "scale=256:144:force_original_aspect_ratio=decrease",
                "-threads",
                "1",
                "-c:v",
                "mjpeg",
                "-f",
                "image2pipe",
                "pipe:1",
            ])
            .output(),
    )
    .await
    .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
    .map_err(|_| FAIL)?;
    if !output.status.success() || output.stdout.is_empty() {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok((
        [
            ("content-type", "image/jpeg"),
            ("cache-control", "private, no-store"),
        ],
        output.stdout,
    )
        .into_response())
}
