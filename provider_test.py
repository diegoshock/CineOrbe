"""Offline provider regression fixtures."""

import io, json, os, runpy, sys, tempfile
from pathlib import Path
from unittest.mock import patch
import subprocess

script = Path("metadata.py").resolve()


def response(req, timeout):
    if isinstance(req, str):
        assert req in (
            "https://images.metahub.space/poster/medium/tt1234567/img",
            "https://is1-ssl.mzstatic.com/image/poster/600x600bb.jpg",
        )
        return io.BytesIO(b"\xff\xd8\xffsample")
    assert not req.has_header("Authorization")
    url = req.full_url
    if "itunes.apple.com/search?" in url:
        assert "country=CL" in url
        result = {
            "results": [
                dict(
                    trackId=42,
                    trackName="Luna",
                    kind="feature-movie",
                    releaseDate="2020-01-01",
                    artworkUrl100="https://is1-ssl.mzstatic.com/image/poster/100x100bb.jpg",
                )
            ]
        }
    else:
        assert url.startswith("https://v3-cinemeta.strem.io/catalog/movie/")
        result = {
            "metas": [
                dict(id="tt1234567", name="Luna", type="movie", releaseInfo="2020")
            ]
        }
    return io.BytesIO(json.dumps(result).encode())


def scan(name, provider, kind):
    file = Path("Luna.2020.mkv")
    file.touch()
    with patch.dict(
        os.environ,
        POSTER_PROVIDER=provider,
        LOCALE="es-CL",
        TMDB_TOKEN="",
        MATCH_ID="",
        LIBRARY_KIND=kind,
    ), patch.object(sys, "argv", ["metadata.py", name, str(file)]):
        runpy.run_path(str(script))
    return json.loads(Path("data/assets/" + name + ".json").read_text())


with tempfile.TemporaryDirectory() as tmp, patch(
    "urllib.request.urlopen", side_effect=response
) as network, patch.object(
    subprocess, "check_output", return_value=b'{"streams":[],"format":{}}'
):
    here = Path.cwd()
    try:
        os.chdir(tmp)
        Path("data/assets").mkdir(parents=True)
        scan("private", "auto", "personal")
        scan("local", "local", "movie")
        network.assert_not_called()
        assert scan("regional", "auto", "movie")["identity"] == "apple:42"
        assert scan("world", "cinemeta", "movie")["identity"] == "tt1234567"
        network.side_effect = OSError()
        assert scan("world", "cinemeta", "movie")["posterSource"] == "Cinemeta"
        print("Regional artwork, fallback cache, personal and offline isolation OK")
    finally:
        os.chdir(here)
