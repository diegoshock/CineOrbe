"""Enrich a catalog item without writing to the mounted library."""
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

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


probe = json.loads(subprocess.check_output([
    "ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", source
], timeout=45))
stream = next(s for s in probe["streams"] if s["codec_type"] == "video")
title = video.stem.replace(".", " ").replace("_", " ").strip()
episode = re.search(r"\b(?:S(\d+)\s*E(\d+)|(\d+)x(\d+))\b", title, re.I)
year = re.search(r"\b(19\d{2}|20\d{2})\b", title)
nfo = read_nfo(video.with_suffix(".nfo"), video.parent / "movie.nfo")
series_root = video.parent
if re.match(r"^(season|temporada|s)\s*\d+", series_root.name, re.I) and len(series_root.parts)>3:
    series_root = series_root.parent
is_series = kind == "series" or (kind == "auto" and (episode or nfo.findtext("episode")))
show = read_nfo(series_root / "tvshow.nfo") if is_series else ET.Element("empty")
meta = dict(seconds=float(probe["format"].get("duration", 0)),
            width=stream.get("width"), height=stream.get("height"), codec=stream.get("codec_name"),
            audio=[s.get("tags", {}).get("language", str(i+1)) for i, s in
                   enumerate(s for s in probe["streams"] if s["codec_type"] == "audio")],
            genres=[g.text for g in nfo.findall("genre")+show.findall("genre") if g.text],
            overview=nfo.findtext("plot") or show.findtext("plot") or "",
            year=nfo.findtext("year") or show.findtext("year") or (year[1] if year else ""))
if is_series:
    season = (episode[1] or episode[3]) if episode else "1"
    number = (episode[2] or episode[4]) if episode else ""
    season = nfo.findtext("season") or season
    number = nfo.findtext("episode") or number
    prefix = title[:episode.start()].strip(" -") if episode else ""
    meta.update(series=show.findtext("title") or nfo.findtext("showtitle") or prefix or series_root.name,
                season=int(season) if season.isdecimal() else 1,
                episode=int(number) if number.isdecimal() else None)
clean = re.split(r"\s+[\[(]?(?:19\d{2}|20\d{2}|720p|1080p|2160p|bluray)\b", title, flags=re.I)[0]
meta["title"] = nfo.findtext("title") or (title if is_series or kind=="personal" else clean)
poster = base.with_suffix(".jpg")
wide = base.with_suffix(".wide.jpg")
art = {}
for dest, candidates in [
    (poster, [video.with_name(video.stem+"-poster.jpg"), video.with_suffix(".jpg"), series_root/"poster.jpg"]),
    (wide, [video.with_name(video.stem+"-fanart.jpg"), series_root/"fanart.jpg",series_root/"backdrop.jpg"])
]:
    for candidate in candidates:
        if regular(candidate, 24_000_000):
            art[dest] = candidate.read_bytes()
            break

token = os.getenv("TMDB_TOKEN")
if token and kind != "personal" and (not meta["overview"] or len(art)<2):
    try:
        category = "tv" if is_series else "movie"
        args = dict(language="es-ES", query=meta.get("series", meta["title"]))
        if not is_series and meta["year"]:
            args["year"] = meta["year"]
        url = f"https://api.themoviedb.org/3/search/{category}?" + urllib.parse.urlencode(args)
        request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
        result = json.load(urllib.request.urlopen(request, timeout=8))["results"][0]
        meta["overview"] = meta["overview"] or result["overview"]
        for dest, field, size in [(poster,"poster_path","w500"),(wide,"backdrop_path","w1280")]:
            if dest not in art and result.get(field):
                art[dest] = urllib.request.urlopen(
                    f"https://image.tmdb.org/t/p/{size}"+result[field], timeout=10).read()
    except (OSError, ValueError, KeyError, IndexError):
        print("TMDB no disponible o sin coincidencias", key)
for dest, data in art.items():
    save(dest, data)
meta["backdrop"] = wide in art
if poster not in art:
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-ss",
                    str(meta["seconds"] * .2), "-i", source, "-frames:v", "1",
                    "-vf", "scale=640:-2", "-y", str(poster)], timeout=90)
save(base.with_suffix(".json"), json.dumps(meta).encode())
