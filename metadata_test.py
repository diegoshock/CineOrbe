"""Exercise the scanner without sending user titles or credentials off-host."""

import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from unittest.mock import patch

script = Path(__file__).resolve().with_name("metadata.py")


def response(request, timeout):
    if isinstance(request, str):
        assert request.startswith("https://image.tmdb.org/t/p/")
        return io.BytesIO(b"\xff\xd8\xfffixture")
    url = request.full_url
    assert "language=es-CL" in url
    if "/search/movie?" in url:
        assert "query=La+cumbre" in url and "region=CL" in url
        data = {
            "results": [
                {
                    "id": 42,
                    "title": "Cumbre",
                    "release_date": "2024-03-01",
                    "overview": "Una aventura",
                }
            ]
        }
    elif "/movie/88?" in url:
        data = {
            "id": 88,
            "title": "Cumbre",
            "images": {"posters": [{"iso_639_1": "es", "file_path": "/poster.jpg"}]},
        }
    elif "/find/tt1234567?" in url:
        data = {"tv_results": [{"id": 321}]}
    elif "/tv/321/season/0?" in url:
        data = {
            "poster_path": "/season.jpg",
            "episodes": [
                {"episode_number": 2, "name": "Especial", "overview": "Prólogo"}
            ],
        }
    else:
        assert "/tv/321?" in url
        data = {
            "name": "Serie",
            "overview": "Resumen",
            "genres": [{"name": "Acción"}],
            "credits": {"cast": [{"name": "Ejemplo"}]},
            "images": {"logos": [{"file_path": "/logo.png"}]},
            "videos": {
                "results": [
                    {"site": "YouTube", "type": "Trailer", "key": "abcdefghijk"}
                ]
            },
            "poster_path": "/poster.jpg",
            "backdrop_path": "/backdrop.jpg",
        }
    return io.BytesIO(json.dumps(data).encode())


def scan(file, kind, external=""):
    with patch.dict(
        os.environ,
        LIBRARY_KIND=kind,
        LOCALE="es-CL",
        TMDB_TOKEN="test",
        MATCH_ID=external,
    ), patch.object(sys, "argv", ["metadata.py", "demo", str(file)]):
        runpy.run_path(str(script))
    return json.loads(Path("data/assets/demo.json").read_text())


with tempfile.TemporaryDirectory() as temp, patch(
    "urllib.request.urlopen", side_effect=response
) as network:
    old = Path.cwd()
    try:
        os.chdir(temp)
        Path("data/assets").mkdir(parents=True)
        with patch.dict(os.environ, LOCALE="es-CL", TMDB_TOKEN="test"), patch.object(
            sys, "argv", ["metadata.py", "--search", "movie", "La cumbre"]
        ), patch("sys.stdout", new_callable=io.StringIO) as output:
            try:
                runpy.run_path(str(script))
            except SystemExit as end:
                assert end.code == 0
            assert json.loads(output.getvalue()) == [
                {
                    "id": 42,
                    "title": "Cumbre",
                    "year": "2024",
                    "overview": "Una aventura",
                }
            ]
        network.reset_mock()
        clip = Path("Historia.S00E02.webm")
        subprocess.run(
            [
                "ffmpeg",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x90",
                "-t",
                "1",
                str(clip),
            ],
            check=True,
        )
        clip.with_suffix(".jpg").write_bytes(b"local")
        item = scan(clip, "anime", "tt1234567")
        assert Path("data/assets/demo.jpg").read_bytes() == b"\xff\xd8\xfffixture"
        assert item["posterSource"] == "TMDB"
        with patch.object(
            subprocess,
            "check_output",
            side_effect=subprocess.CalledProcessError(1, "ffprobe"),
        ):
            damaged = scan(clip, "anime", "tt1234567")
        assert damaged["probeFailed"] and damaged["posterSource"] == "TMDB"
        assert (
            item["season"] == 0 and item["episode"] == 2 and item["title"] == "Especial"
        )
        assert item["identity"] == "tmdb:321" and item["overview"] == "Prólogo"
        assert item["cast"] == ["Ejemplo"] and item["trailer"] == "abcdefghijk"
        assert item["logo"] and item["seasonCover"] and item["backdrop"]
        network.reset_mock()
        clip.with_suffix(".nfo").write_text(
            "<movie><title>Local</title><director>A</director><studio>B</studio><set><name>Ejemplo</name></set></movie>"
        )
        item = scan(clip, "personal")
        assert (
            item["title"] == "Local"
            and item["directors"] == ["A"]
            and item["saga"] == "Ejemplo"
            and not item["logo"]
        )
        network.assert_not_called()
        target = Path("La.cumbre.2024.HDR10.webm")
        target.write_bytes(clip.read_bytes())
        target.with_name(target.stem + "-logo.png").write_bytes(b"logo")
        target.with_name(target.stem + "-backdrop.jpg").write_bytes(b"art")
        streams = {
            "format": {},
            "streams": [
                {
                    "codec_type": "video",
                    "width": 3840,
                    "height": 1600,
                    "color_transfer": "smpte2084",
                }
            ],
        }
        with patch.object(subprocess, "check_output", return_value=json.dumps(streams)):
            item = scan(target, "movie")
        assert item["title"] == "La cumbre" and item["review"] == "sin coincidencia"
        assert item["hdr"] == "HDR PQ" and item["logo"] and item["backdrop"]
        assert not item["matched"] and not item["identity"]
        film = scan(target, "movie", "tmdb:88")
        assert film["posterSource"] == "TMDB" and film["posterRevision"]
    finally:
        os.chdir(old)
