"""Enrich a catalog item without writing to the mounted library."""

import unicodedata
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
import http.client
import math
import xml.etree.ElementTree as ET
from pathlib import Path

import hashlib
import time

locale = os.getenv("LOCALE", "es-ES")
token = os.getenv("TMDB_TOKEN", "").strip()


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
        try:
            return json.loads(cache.read_bytes())
        except ValueError:
            pass
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(request, timeout=8) as response:
        data = response.read(8000000)
    result = json.loads(data)
    if not searching:
        save(cache, data)
    return result


provider = os.getenv("POSTER_PROVIDER", "legacy")
region = locale[-2:].upper()
failed_sources = set()


def public_json(url):
    folder = Path("data/assets")
    cache = folder / ("lookup-" + hashlib.sha256(url.encode()).hexdigest() + ".cache")
    if cache.exists() and time.time() - cache.stat().st_mtime < 86400:
        try:
            return json.loads(cache.read_bytes())
        except ValueError:
            pass
    if "itunes.apple.com/" in url:
        clock = folder / "apple-rate"
        if clock.exists():
            time.sleep(max(0, min(3.1, 3.1 - time.time() + clock.stat().st_mtime)))
        clock.touch()
    req = urllib.request.Request(
        url, headers={"Accept-Language": locale, "User-Agent": "Cineorbe/3.0"}
    )
    with urllib.request.urlopen(req, timeout=7) as response:
        body = response.read(4000000)
    obj = json.loads(body)
    if not searching:
        save(cache, body)
    return obj


def remote_candidates(source, category, query, identifier=""):
    if source == "apple":
        params = {"id": identifier[6:]} if identifier else {"term": query}
        endpoint = "lookup" if identifier else "search"
        url = (
            "https://itunes.apple.com/"
            + endpoint
            + "?"
            + urllib.parse.urlencode(dict(**params, country=region))
        )
        for row in public_json(url)["results"]:
            kind = row.get("kind")
            if category == "movie" and kind != "feature-movie":
                continue
            if (
                category == "tv"
                and kind != "tv-episode"
                and row.get("collectionType") != "TV Season"
            ):
                continue
            number = (
                row.get("trackId") if category == "movie" else row.get("collectionId")
            )
            title = (
                row.get("trackName") if category == "movie" else row.get("artistName")
            )
            image = row.get("artworkUrl100", "")
            if (
                not number
                or not title
                or not re.fullmatch(
                    r"https://is\d+(?:-ssl)?\.mzstatic\.com/image/[^?#]+", image
                )
            ):
                continue
            yield dict(
                id="apple:" + str(number),
                title=title,
                year=row.get("releaseDate", "")[:4],
                overview=row.get("longDescription", "")[:230],
                source="Apple",
                image=image.replace("100x100bb", "600x600bb"),
            )
    else:
        category = "series" if category == "tv" else "movie"
        if identifier:
            if not re.fullmatch(r"tt\d{1,12}", identifier):
                return
            rows = [
                public_json(
                    f"https://v3-cinemeta.strem.io/meta/{category}/{identifier}.json"
                )["meta"]
            ]
        else:
            term = urllib.parse.quote(query, safe="")
            rows = public_json(
                f"https://v3-cinemeta.strem.io/catalog/{category}/top/search={term}.json"
            )["metas"]
        for row in rows:
            code = row.get("imdb_id") or row.get("id", "")
            if (
                not re.fullmatch(r"tt\d{1,12}", code)
                or not row.get("name")
                or row.get("type", category) != category
            ):
                continue
            yield dict(
                id=code,
                title=row["name"],
                year=str(row.get("releaseInfo") or row.get("year") or "")[:4],
                overview=(row.get("description") or "")[:230],
                source="Cinemeta",
                image=f"https://images.metahub.space/poster/medium/{code}/img",
            )


def sources():
    return ["apple", "cinemeta"] if provider == "auto" else [provider]


def choices(source, category, query, identifier=""):
    try:
        return list(remote_candidates(source, category, query, identifier))
    except (
        OSError,
        http.client.HTTPException,
        ValueError,
        KeyError,
        IndexError,
        TypeError,
        AttributeError,
    ):
        failed_sources.add(source)
        return []


def normalized_title(value):
    return "".join(
        c for c in unicodedata.normalize("NFKD", value).casefold() if c.isalnum()
    )


def public_poster():
    category = "tv" if is_series else "movie"
    query = (meta.get("series") or meta["title"]).strip()
    year = show.findtext("year") if is_series else meta["year"]
    ident = external if re.fullmatch(r"(?:tt|apple:)\d{1,12}", external) else ""
    allowed = sources()
    if ident:
        src = "apple" if ident.startswith("apple:") else "cinemeta"
        if src in allowed:
            allowed = [src]
        elif manual:
            return False
        else:
            ident = ""
    for source in allowed:
        rows = choices(source, category, query, ident)
        if ident:
            hits = [r for r in rows if r["id"] == ident]
        else:
            hits = [
                r
                for r in rows
                if normalized_title(r["title"]) == normalized_title(query)
                and (not year or r["year"] == year)
            ]
        unique = {r["id"]: r for r in hits}
        if len(unique) != 1:
            if unique:
                meta["review"] = "ambiguo"
            continue
        hit = next(iter(unique.values()))
        try:
            shared = Path("data/assets") / (
                "series-" + hashlib.sha256(hit["image"].encode()).hexdigest() + ".cache"
            )
            if (
                is_series
                and shared.is_file()
                and time.time() - shared.stat().st_mtime < 86400
            ):
                body = shared.read_bytes()
            else:
                with urllib.request.urlopen(hit["image"], timeout=9) as response:
                    body = response.read(24000001)
            if len(body) > 24000000 or not body.startswith(
                (b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")
            ):
                failed_sources.add(source)
                continue
        except (OSError, http.client.HTTPException):
            failed_sources.add(source)
            continue
        if is_series and (
            not shared.exists() or time.time() - shared.stat().st_mtime >= 86400
        ):
            save(shared, body)
        art[poster] = body
        meta.update(posterSource=hit["source"], identity=hit["id"], posterRegion=region)
        meta.pop("review", None)
        return True
    return False


searching = sys.argv[1] == "--search"
if searching:
    category, query = sys.argv[2:]
    if provider in ("auto", "apple", "cinemeta"):
        hits = {}
        for src in sources():
            for hit in choices(src, category, query)[:8]:
                hit.pop("image")
                hits[hit["id"]] = hit
        if not hits and failed_sources:
            sys.exit(1)
        print(json.dumps(list(hits.values())))
        sys.exit(0)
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


# Only the scanner supplies a stable asset ID derived from path, size and mtime.
info_path = base.with_suffix(".json")
old = {}
if info_path.is_file():
    try:
        saved = json.loads(info_path.read_bytes())
        if isinstance(saved, dict):
            old = saved
    except (OSError, ValueError):
        pass
fields = ("seconds", "hdr", "width", "height", "codec", "audio", "sample", "size")
reuse = (
    os.getenv("REUSE_PROBE") == "1"
    and re.fullmatch(r"[a-f0-9]{64}", key)
    and not old.get("probeFailed")
    and all(k in old for k in fields)
    and old["size"] == video.stat().st_size
    and old.get("codec")
)
probe_failed = False
stream = {}
probe = {"format": {}, "streams": []}
if not reuse:
    try:
        raw = subprocess.check_output(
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
            stderr=subprocess.DEVNULL,
        )
        probe = json.loads(raw)
        stream = next(
            (
                v
                for v in probe["streams"]
                if v.get("codec_type") == "video"
                and not v.get("disposition", {}).get("attached_pic")
            ),
            {},
        )
    except (
        subprocess.SubprocessError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
    ):
        probe = {"format": {}, "streams": []}
    probe_failed = not stream
    if probe_failed:
        print("Vídeo no legible por FFprobe", key)
try:
    seconds = float(probe.get("format", {}).get("duration") or 0)
except (ValueError, TypeError):
    seconds = 0
title = video.stem.replace(".", " ").replace("_", " ").strip()
episode = re.search(r"\b(?:S(\d+)\s*E(\d+)|(\d+)x(\d+))\b", title, re.I)
# A leading number can be the film's name (e.g. 1917 or 2001).
year = re.search(r"(?<=\s)[(\[]?((?:19|20)\d{2})\b", title)
nfo = read_nfo(video.with_suffix(".nfo"), video.parent / "movie.nfo")
series_root = video.parent
if (
    re.match(r"^(season|temporada|s)\s*\d+", series_root.name, re.I)
    and len(series_root.parts) > 3
):
    series_root = series_root.parent
is_series = kind == "series" or (
    kind in ("auto", "anime", "documentary") and (episode or nfo.findtext("episode"))
)
show = read_nfo(series_root / "tvshow.nfo") if is_series else ET.Element("empty")
meta = dict(
    seconds=seconds if math.isfinite(seconds) and seconds > 0 else 0,
    probeFailed=probe_failed,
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
    prefix = re.sub(r"\s+[\[(]?(?:19|20)\d{2}[\])]?$", "", prefix).strip()
    meta.update(
        series=show.findtext("title")
        or nfo.findtext("showtitle")
        or prefix
        or series_root.name,
        season=int(season) if season.isdecimal() else 1,
        episode=int(number) if number.isdecimal() else None,
    )
clean = re.split(
    r"\s+[\[(]?(?:19\d{2}|20\d{2}|480p|720p|1080p|2160p|4k|uhd|bluray|hdr10|hdr|sdr|remux|web[- ]?dl|webrip|b[dr]rip|blu-ray|[xh]26[45]|hevc|dvdrip|hdtv|av1)\b",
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


if reuse:
    meta.update({k: old[k] for k in fields})
else:
    size = video.stat().st_size
    with video.open("rb") as f:
        sample = f.read(65536)
        f.seek(max(0, size - 65536))
        sample += f.read(65536)
    meta.update(size=size, sample=hashlib.sha256(sample).hexdigest())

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
    if not re.fullmatch(r"/[\w-]+\.(jpg|png)", path or ""):
        return
    try:
        with urllib.request.urlopen(
            "https://image.tmdb.org/t/p/" + size + path, timeout=10
        ) as response:
            blob = response.read(24000001)
            if len(blob) <= 24000000 and blob.startswith(
                (b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")
            ):
                art[dest] = blob
                if dest == poster:
                    meta["posterSource"] = "TMDB"
            elif dest == poster:
                failed_sources.add("tmdb")
    except (OSError, http.client.HTTPException):
        if dest == poster:
            failed_sources.add("tmdb")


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
    meta["characters"] = {
        v["name"]: v["character"][:120]
        for v in credits.get("cast", [])[:10]
        if v.get("name") and v.get("character")
    }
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
    posters = info.get("images", {}).get("posters", [])
    paths = [
        entry.get("file_path")
        for language in (locale[:2], "en", None)
        for entry in posters
        if entry.get("iso_639_1") == language
    ]
    image(
        poster,
        info.get("poster_path")
        or next((candidate for candidate in paths if candidate), None),
        "w500",
    )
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


if provider in ("auto", "apple", "cinemeta") and kind not in ("personal", "music"):
    meta["matched"] = public_poster()
elif token and provider in ("legacy", "tmdb") and kind not in ("personal", "music"):
    try:
        enrich()
        meta["matched"] = meta.get("posterSource") == "TMDB"
    except (
        OSError,
        http.client.HTTPException,
        ValueError,
        KeyError,
        IndexError,
        TypeError,
        AttributeError,
    ):
        meta["matched"] = False
        if not meta.get("review"):
            failed_sources.add("tmdb")
if failed_sources and meta.get("matched") is False:
    attempts = min(5, int(old.get("retryCount", 0)) + 1)
    meta.update(
        retryAt=int(time.time()) + min(21600, 900 * 2 ** (attempts - 1)),
        retryCount=attempts,
    )
    if (
        old.get("posterSource") in ("Cinemeta", "Apple", "TMDB")
        and (not manual or manual == old.get("identity"))
        and (not meta.get("identity") or meta["identity"] == old.get("identity"))
    ):
        keep_poster = poster not in art and regular(poster, 24000000)
        for dest in (poster, wide, logo, cover):
            if dest not in art and regular(dest, 24000000):
                art[dest] = dest.read_bytes()
        for field in ("posterSource", "posterRegion", "identity"):
            if field in old and (field == "identity" or keep_poster):
                meta[field] = old[field]
for dest in [poster, wide, logo, cover]:
    if dest in art:
        if not regular(dest, 24000000) or dest.read_bytes() != art[dest]:
            save(dest, art[dest])
    else:
        dest.unlink(missing_ok=True)
meta.update(backdrop=wide in art, logo=logo in art, seasonCover=cover in art)
if poster in art:
    meta.setdefault("posterSource", "Local")
    meta["posterRevision"] = hashlib.sha256(art[poster]).hexdigest()[:16]
if poster not in art and stream and kind == "personal":
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-ss",
            str(meta["seconds"] * 0.2),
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
