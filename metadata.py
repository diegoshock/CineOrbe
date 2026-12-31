"""Read local tracks and optionally fetch Spanish metadata from TMDB."""
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

key, source = sys.argv[1:]
base = Path("data/assets") / key
probe = json.loads(subprocess.check_output([
    "ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", source
], timeout=45))
title = Path(source).stem.replace(".", " ").replace("_", " ")
episode = re.search(r"S(\d+)E(\d+)", title, re.I)
meta = dict(seconds=float(probe["format"].get("duration", 0)),
            audio=[s.get("tags", {}).get("language", str(i+1)) for i, s in
                   enumerate(s for s in probe["streams"] if s["codec_type"] == "audio")])
if episode:
    meta.update(series=title[:episode.start()].strip(), season=int(episode[1]), episode=int(episode[2]))
token = os.getenv("TMDB_TOKEN")
poster = base.with_suffix(".jpg")
if token:
    try:
        kind = "tv" if episode else "movie"
        query = urllib.parse.urlencode(dict(language="es-ES", query=meta.get("series", title)))
        request = urllib.request.Request(f"https://api.themoviedb.org/3/search/{kind}?{query}",
                                         headers={"Authorization": f"Bearer {token}"})
        result = json.load(urllib.request.urlopen(request, timeout=8))["results"][0]
        meta["overview"] = result["overview"]
        if result.get("poster_path"):
            poster.write_bytes(urllib.request.urlopen(
                "https://image.tmdb.org/t/p/w500" + result["poster_path"], timeout=10).read())
        if result.get("backdrop_path"):
            base.with_suffix(".wide.jpg").write_bytes(urllib.request.urlopen(
                "https://image.tmdb.org/t/p/w1280" + result["backdrop_path"], timeout=10).read())
            meta["backdrop"] = True
    except (OSError, ValueError, KeyError, IndexError):
        print("TMDB no disponible o sin coincidencias", key)
if not poster.exists():
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-ss",
                    str(meta["seconds"] * .2), "-i", source, "-frames:v", "1",
                    "-vf", "scale=640:-2", "-y", str(poster)], timeout=90)
base.with_suffix(".json").write_text(json.dumps(meta))
