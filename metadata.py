"""Enrich a catalog item without writing to the mounted library."""

import unicodedata
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

import hashlib
import time

locale = os.getenv("LOCALE", "es-ES")
token = os.getenv("TMDB_TOKEN")


def api(path, **params):
    url = (
        "https://api.themoviedb.org/3/"
        + path
        + "?"
        + urllib.parse.urlencode(dict(language=locale, **params))
    )
    cache = Path("data/assets") / (
        "tmdb-" + hashlib.sha256(url.encode()).hexdigest() + ".cache"
    )
    if cache.is_file() and time.time() - cache.stat().st_mtime < 86400:
        return json.loads(cache.read_bytes())
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(request, timeout=8) as response:
        data = response.read(8000000)
    result = json.loads(data)
    if not searching:
        save(cache, data)
    return result


searching = sys.argv[1] == "--search"
if searching:
    category, query = sys.argv[2:]
    results = api("search/" + category, query=query, region=locale[-2:])["results"]
    print(
        json.dumps(
            [
                dict(
                    id=int(v["id"]),
                    title=v.get("title") or v.get("name"),
                    year=(v.get("release_date") or v.get("first_air_date") or "")[:4],
                    overview=(v.get("overview") or "")[:200],
                )
                for v in results[:8]
            ]
        )
    )
    sys.exit(0)

key, source = sys.argv[1:]
base = Path("data/assets") / key
video = Path(source)
kind = os.getenv("LIBRARY_KIND") or "auto"


def regular(path, limit):
    return path.is_file() and not path.is_symlink() and path.stat().st_size < limit


def read_nfo(*paths):
    for path in paths:
        if regular(path, 2_000_000):
            try:
                return ET.parse(path).getroot()
            except (ET.ParseError, OSError):
                continue
    return ET.Element("empty")


def save(target, data):
    tmp = target.with_suffix(target.suffix + ".part")
    tmp.write_bytes(data)
    tmp.replace(target)


probe = json.loads(
    subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_format",
            "-show_streams",
            "-of",
            "json",
            source,
        ],
        timeout=45,
    )
)
stream = next(
    (
        s
        for s in probe["streams"]
        if s["codec_type"] == "video"
        and not s.get("disposition", {}).get("attached_pic")
    ),
    {},
)
music = video.suffix.lower() in {".mp3", ".flac", ".m4a", ".wav", ".ogg", ".opus"}
title = video.stem.replace(".", " ").replace("_", " ").strip()
episode = re.search(r"\b(?:S(\d+)\s*E(\d+)|(\d+)x(\d+))\b", title, re.I)
year = re.search(r"\b(19\d{2}|20\d{2})\b", title)
nfo = read_nfo(video.with_suffix(".nfo"), video.parent / "movie.nfo")
series_root = video.parent
if (
    re.match(r"^(season|temporada|s)\s*\d+", series_root.name, re.I)
    and len(series_root.parts) > 3
):
    series_root = series_root.parent
is_series = not music and (
    kind == "series"
    or (
        kind in ("auto", "anime", "documentary")
        and (episode or nfo.findtext("episode"))
    )
)
show = read_nfo(series_root / "tvshow.nfo") if is_series else ET.Element("empty")
meta = dict(
    seconds=float(probe["format"].get("duration", 0)),
    hdr=(
        "Dolby Vision"
        if any(
            "DOVI" in v.get("side_data_type", "")
            for v in stream.get("side_data_list", [])
        )
        else {"smpte2084": "HDR PQ", "arib-std-b67": "HLG"}.get(
            stream.get("color_transfer")
        )
    ),
    width=stream.get("width"),
    height=stream.get("height"),
    codec=stream.get("codec_name"),
    audio=[
        s.get("tags", {}).get("language", str(i + 1))
        for i, s in enumerate(s for s in probe["streams"] if s["codec_type"] == "audio")
    ],
    genres=[g.text for g in nfo.findall("genre") + show.findall("genre") if g.text],
    overview=nfo.findtext("plot") or show.findtext("plot") or "",
    year=nfo.findtext("year") or show.findtext("year") or (year[1] if year else ""),
)
if is_series:
    season = (episode[1] or episode[3]) if episode else "1"
    number = (episode[2] or episode[4]) if episode else ""
    season = nfo.findtext("season") or season
    number = nfo.findtext("episode") or number
    prefix = title[: episode.start()].strip(" -") if episode else ""
    meta.update(
        series=show.findtext("title")
        or nfo.findtext("showtitle")
        or prefix
        or series_root.name,
        season=int(season) if season.isdecimal() else 1,
        episode=int(number) if number.isdecimal() else None,
    )
clean = re.split(
    r"\s+[\[(]?(?:19\d{2}|20\d{2}|480p|720p|1080p|2160p|4k|uhd|bluray|hdr10|hdr|sdr|remux|web[- ]dl)\b",
    title,
    flags=re.I,
)[0]
meta["title"] = nfo.findtext("title") or (
    title if is_series or kind == "personal" else clean
)
poster = base.with_suffix(".jpg")
wide = base.with_suffix(".wide.jpg")
art = {}
for dest, candidates in [
    (
        poster,
        [
            video.with_name(video.stem + "-poster.jpg"),
            video.with_suffix(".jpg"),
            *([series_root / "cover.jpg", series_root / "folder.jpg"] if music else []),
            series_root / "poster.jpg",
        ],
    ),
    (
        wide,
        [
            video.with_name(video.stem + "-fanart.jpg"),
            video.with_name(video.stem + "-backdrop.jpg"),
            series_root / "fanart.jpg",
            series_root / "backdrop.jpg",
        ],
    ),
]:
    for candidate in candidates:
        if regular(candidate, 24_000_000):
            art[dest] = candidate.read_bytes()
            break


size = video.stat().st_size
with video.open("rb") as f:
    sample = f.read(65536)
    f.seek(max(0, size - 65536))
    sample += f.read(65536)
meta.update(size=size, sample=hashlib.sha256(sample).hexdigest(), music=music)
if music:
    audio = next((s for s in probe["streams"] if s["codec_type"] == "audio"), {})
    tags = {
        k.lower(): v
        for k, v in {**audio.get("tags", {}), **probe["format"].get("tags", {})}.items()
    }

    def ordinal(name):
        match = re.match(r"^([0-9]{1,5})(?:/|$)", tags.get(name, ""))
        return int(match[1]) if match else 0

    meta.update(
        title=tags.get("title", title),
        artist=tags.get("artist") or tags.get("album_artist"),
        albumArtist=tags.get("album_artist") or tags.get("artist"),
        track=ordinal("track"),
        disc=ordinal("disc") or 1,
        codec=audio.get("codec_name"),
        height=None,
        width=None,
        album=tags.get("album"),
        genres=[tags["genre"]] if tags.get("genre") else [],
        year=tags.get("date", "")[:4],
    )


record = show if is_series else nfo
logo = base.with_suffix(".logo.png")
cover = base.with_suffix(".season.jpg")
for dest, file in [
    (logo, video.with_name(video.stem + "-logo.png")),
    (logo, series_root / "logo.png"),
    (cover, video.parent / "season.jpg"),
]:
    if dest not in art and regular(file, 24000000):
        art[dest] = file.read_bytes()


def fields(tag):
    return list(
        dict.fromkeys(x.text for x in record.findall(tag) + nfo.findall(tag) if x.text)
    )[:12]


def trailer(value):
    match = re.search(
        r"(?:youtu\.be/|youtube\.com/watch\?v=|video_id=)([\w-]{11})", value or ""
    )
    return match[1] if match else None


meta.update(
    cast=fields("actor/name"),
    directors=fields("director"),
    studios=fields("studio"),
    saga=record.findtext("set/name") or record.findtext("set"),
    showPlot=show.findtext("plot"),
    trailer=trailer(record.findtext("trailer")),
)
manual = os.getenv("MATCH_ID")
tmdb = record.findtext("uniqueid[@type='tmdb']") or record.findtext("tmdbid")
imdb = (
    record.findtext("uniqueid[@type='imdb']")
    or record.findtext("imdbid")
    or record.findtext("id")
)
match = re.search(r"\b(tmdb[-: ]\d+|tt\d+)\b", video.stem, re.I)
external = manual or (
    "tmdb:" + tmdb if tmdb else imdb or (match[1].lower() if match else "")
)
external = re.sub(r"^tmdb[- ]", "tmdb:", external)
meta["identity"] = external if re.fullmatch(r"tmdb[-: ]\d+|tt\d+", external) else None


def image(dest, path, size):
    if dest in art or not re.fullmatch(r"/[\w-]+\.(jpg|png)", path or ""):
        return
    try:
        with urllib.request.urlopen(
            "https://image.tmdb.org/t/p/" + size + path, timeout=10
        ) as response:
            art[dest] = response.read(24000000)
    except OSError:
        pass


def enrich():
    category = "tv" if is_series else "movie"
    if re.fullmatch(r"tt\d+", external):
        identifier = api("find/" + external, external_source="imdb_id")[
            category + "_results"
        ][0]["id"]
    elif re.fullmatch(r"tmdb[-: ]\d+", external):
        identifier = int(external[5:])
    else:
        args = dict(query=meta.get("series", meta["title"]), region=locale[-2:])
        if not is_series and meta["year"]:
            args["year"] = meta["year"]

        def normalized(text):
            return "".join(
                c
                for c in unicodedata.normalize("NFKD", text or "").casefold()
                if c.isalnum()
            )

        field = "name" if is_series else "title"
        date = "first_air_date" if is_series else "release_date"
        wanted = normalized(args["query"])
        candidates = [
            row
            for row in api("search/" + category, **args)["results"]
            if wanted
            and wanted
            in (normalized(row.get(field)), normalized(row.get("original_" + field)))
        ]
        reference = show.findtext("year") if is_series else meta["year"]
        if reference:
            candidates = [
                row for row in candidates if (row.get(date) or "")[:4] == reference
            ]
        # Repeated search rows for the same TMDB ID are a single match.
        candidates = list({r["id"]: r for r in candidates if r.get("id")}.values())
        if len(candidates) != 1:
            meta["review"] = "ambiguo" if candidates else "sin coincidencia"
            raise ValueError("Revisar identificación")
        identifier = candidates[0]["id"]
    path = f"{category}/{int(identifier)}"
    info = api(
        path,
        append_to_response="credits,videos,images",
        include_image_language=locale[:2] + ",en,null",
    )
    meta["identity"] = "tmdb:" + str(identifier)
    name = info.get("name" if is_series else "title")
    if name and (manual or not record.findtext("title")):
        meta["series" if is_series else "title"] = name
    meta["year"] = (
        record.findtext("year")
        or (info.get("first_air_date" if is_series else "release_date") or "")[:4]
        or meta["year"]
    )
    credits = info.get("credits", {})
    meta["characters"] = {v["name"]: v["character"][:120] for v in credits.get("cast", [])[:10]
                          if v.get("name") and v.get("character")}
    for field, values in [
        ("cast", credits.get("cast", [])),
        (
            "directors",
            [p for p in credits.get("crew", []) if p.get("job") == "Director"]
            or info.get("created_by", []),
        ),
        ("studios", info.get("production_companies", [])),
        ("genres", info.get("genres", [])),
    ]:
        meta[field] = meta[field] or [v["name"] for v in values[:10]]
    meta["saga"] = meta["saga"] or (info.get("belongs_to_collection") or {}).get("name")
    meta["trailer"] = meta["trailer"] or next(
        (
            v["key"]
            for v in info.get("videos", {}).get("results", [])
            if v["site"] == "YouTube"
            and v["type"] == "Trailer"
            and re.fullmatch(r"[\w-]{11}", v["key"])
        ),
        None,
    )
    image(poster, info.get("poster_path"), "w500")
    image(wide, info.get("backdrop_path"), "w1280")
    image(
        logo,
        next(
            (
                v["file_path"]
                for v in info.get("images", {}).get("logos", [])
                if v["file_path"].endswith(".png")
            ),
            None,
        ),
        "w500",
    )
    if is_series:
        meta["showPlot"] = meta["showPlot"] or info.get("overview")
        season = api(path + "/season/" + str(meta["season"]))
        image(cover, season.get("poster_path"), "w500")
        for ep in season["episodes"]:
            if ep["episode_number"] == meta["episode"]:
                meta["title"] = nfo.findtext("title") or ep.get("name") or title
                meta["overview"] = nfo.findtext("plot") or ep.get("overview") or ""
    else:
        meta["overview"] = meta["overview"] or info.get("overview")


if token and kind not in ("personal", "music") and not music:
    try:
        enrich()
        meta["matched"] = True
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        meta["matched"] = False
        print("TMDB no disponible o sin coincidencias", key)
for dest in [poster, wide, logo, cover]:
    if dest in art:
        save(dest, art[dest])
    else:
        dest.unlink(missing_ok=True)
meta.update(backdrop=wide in art, logo=logo in art, seasonCover=cover in art)
if poster not in art and stream:
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-ss",
            str(meta["seconds"] * 0.2 if not music else 0),
            "-i",
            source,
            "-frames:v",
            "1",
            "-vf",
            "scale=640:-2",
            "-y",
            str(poster),
        ],
        timeout=90,
    )
save(base.with_suffix(".json"), json.dumps(meta).encode())
