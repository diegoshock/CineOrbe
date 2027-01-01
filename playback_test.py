"""Test the playback API using isolated media, cache and database."""

import json
import shutil
from playwright.sync_api import sync_playwright, expect
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import urllib.request
import http.cookiejar
from urllib.error import HTTPError

root = Path.cwd()
client = urllib.request.build_opener(
    urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
)


def request(path, data=None):
    req = urllib.request.Request(
        "http://127.0.0.1:8080" + path,
        None if data is None else json.dumps(data).encode(),
        {"Content-Type": "application/json"},
    )
    with client.open(req, timeout=40) as r:
        raw = r.read()
        return (
            json.loads(raw)
            if r.headers.get_content_type() == "application/json" and raw
            else raw
        )


def wait(func):
    for _ in range(150):
        if func():
            return
        time.sleep(0.2)
    raise AssertionError(func)


def test():
    for name in ("dist", "metadata.py"):
        Path(name).symlink_to(root / name)
    Path("media").mkdir()
    Path("media/Demo.es.srt").write_text("1\n00:00:00,200 --> 00:00:02,900\nEjemplo\n")
    Path("chapters.txt").write_text(
        ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=3000\ntitle=Intro\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=6000\nEND=8000\ntitle=Credits\n"
    )
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=960x540:rate=24",
            "-f",
            "lavfi",
            "-i",
            "anullsrc",
            "-i",
            "media/Demo.es.srt",
            "-i",
            "chapters.txt",
            "-map_chapters",
            "3",
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-map",
            "1:a",
            "-map",
            "2:s",
            "-metadata:s:a:1",
            "language=spa",
            "-t",
            "8",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-g",
            "72",
            "-c:a",
            "aac",
            "-c:s",
            "srt",
            "media/Demo.mkv",
        ],
        check=True,
    )
    stale = Path("cache/hls") / ("a" * 64 + "-0")
    stale.mkdir(parents=True)
    os.utime(stale, (1, 1))
    keep = stale.with_name("personal")
    keep.mkdir()
    os.utime(keep, (1, 1))
    env = {
        k: v
        for k, v in os.environ.items()
        if k
        not in (
            "CINEORBE_NETWORK",
            "CINEORBE_PASSWORD",
            "TMDB_TOKEN",
            "CINEORBE_ENGINE",
        )
    }
    server = subprocess.Popen(
        [root / "target/debug/cineorbe"], env={**env, "ENCODER": "libx264"}
    )
    try:
        time.sleep(1)
        assert server.poll() is None
        password = secrets.token_hex(16)
        request("/api/setup", {"name": "Admin", "password": password})
        wait(lambda: not stale.exists())
        assert keep.is_dir()
        wait(lambda: request("/api/admin")["ready"] == 1)
        item = request("/api/library")[0]["id"]
        tracks = request("/api/tracks/" + item)
        assert tracks["markers"] == {"intro": [0, 3], "credits": [6, 8]}
        assert (
            tracks["copy"] and len(tracks["audio"]) == 2 and "spa" in tracks["audio"][1]
        )
        assert len(tracks["subtitles"]) == 2
        for sub in tracks["subtitles"]:
            vtt = request("/api/subtitles/" + item + "/" + sub["key"])
            assert vtt.startswith(b"WEBVTT") and b"Ejemplo" in vtt
        request(
            "/api/live/" + item,
            {"client": "demo", "seconds": 2, "mode": "Direct Play", "height": 540},
        )
        assert request("/api/admin")["recent"][0]["height"] == 540
        request("/api/live/" + item, {"client": "demo", "stop": True})
        assert not request("/api/admin")["recent"]
        try:
            request("/api/convert/" + item + "/3", {"mode": "copy"})
            raise AssertionError("invalid track accepted")
        except HTTPError as err:
            assert err.code == 400
        for mode in ["copy", "auto", "fixed"]:
            path = request(
                "/api/convert/" + item + "/1",
                {"mode": mode, "height": 360 if mode == "fixed" else 0},
            )
            wait(lambda: not request("/api/admin")["busy"])
            manifest = request(path).decode()
            if mode == "auto":
                assert manifest.count("#EXT-X-STREAM-INF") == 3, manifest
                names = [s for s in manifest.splitlines() if s.endswith(".m3u8")]
            else:
                names = ["index.m3u8"]
            folder = path.rsplit("/", 1)[0] + "/"
            for name in names:
                data = request(folder + name).decode()
                assert "#EXT-X-ENDLIST" in data
                segment = next(s for s in data.splitlines() if s.endswith(".ts"))
                Path("segment.ts").write_bytes(request(folder + segment))
                streams = json.loads(
                    subprocess.check_output(
                        [
                            "ffprobe",
                            "-v",
                            "error",
                            "-of",
                            "json",
                            "-show_streams",
                            "segment.ts",
                        ]
                    )
                )["streams"]
                assert (
                    streams[0]["codec_name"] == "h264"
                    and streams[1]["codec_name"] == "aac"
                )
                assert streams[0]["height"] == (
                    540
                    if mode == "copy"
                    else 360 if mode == "fixed" else min(540, int(name[1:-5]))
                )
        request("/api/progress/" + item, 3)
        assert request("/api/operations")["people"][0]["started"] == 1
        request("/api/progress/" + item, 0)
        assert request("/api/operations")["people"][0]["finished"] == 1
        request("/api/operations", {"action": "bandwidth", "height": 480})
        endpoint = "/api/convert/" + item + "/1"
        limited = request(endpoint, {"mode": "auto"})
        wait(lambda: not request("/api/admin")["busy"])
        assert "-480-auto/" in limited
        assert request(limited).count(b"#EXT-X-STREAM-INF") == 2
        assert b"#EXTINF" in request(limited.replace("index", "v480"))
        assert request(endpoint, {"mode": "fixed", "height": 1080}).endswith(
            "-480/index.m3u8"
        )
        wait(lambda: not request("/api/admin")["busy"])
        request("/api/operations", {"action": "bandwidth", "height": 0})
        assert request(endpoint, {"mode": "auto"}).endswith("-auto/index.m3u8")
        request(
            "/api/preferences",
            dict(
                avatar=1,
                color="#dc143c",
                audioLang="es",
                subLang="es",
                cueSize=125,
                yellow=True,
                solid=True,
            ),
        )
        base = "http://127.0.0.1:8080"
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
            page = browser.new_page(viewport={"width": 1360, "height": 960})
            assert page.request.post(
                base + "/api/login", data={"id": 1, "password": password}
            ).ok
            page.goto(base)
            page.locator(".grid button").first.click()
            request("/api/progress/" + item, 3.5)
            with page.expect_response(
                lambda r: "/api/progress/" in r.url and r.request.method == "GET"
            ) as synced:
                page.locator(".sheet .primary").click()
            assert synced.value.json()["time"] == 3.5
            expect(
                page.get_by_role("combobox", name="Audio", exact=True)
            ).to_have_value("1")
            expect(
                page.get_by_role("combobox", name="Subtítulos", exact=True)
            ).to_have_value("e0")
            page.wait_for_function('document.querySelector("video")?.currentTime>=3.5')
            page.locator("video").evaluate("v=>v.pause()")
            expect(page.locator(".play-settings strong")).to_contain_text(
                "Direct Stream"
            )
            page.get_by_text("Marcadores · 0").click()
            page.get_by_text("Guardar posición").click()
            expect(page.get_by_text("Marcadores · 1")).to_be_visible()
            marks = request("/api/progress/" + item)["marks"]
            assert len(marks) == 1 and marks[0] >= 3
            if dest := os.getenv("CAPTURE_DIR"):
                page.locator(".theater").scroll_into_view_if_needed()
                page.screenshot(path=Path(dest) / "reproductor-16.png")
            page.locator("video").evaluate("v=>v.currentTime=0")
            page.keyboard.press("MediaTrackNext")
            page.wait_for_function(
                "n=>document.querySelector('video').currentTime>=n", arg=marks[0]
            )
            page.get_by_label("Eliminar marcador", exact=False).click()
            expect(page.get_by_text("Marcadores · 0")).to_be_visible()
            assert not request("/api/progress/" + item)["marks"]
            browser.close()
        print(
            "Direct Stream, adaptive HLS, alternate audio, subtitles, cleanup and sessions OK"
        )
    finally:
        server.terminate()
        server.wait()


with tempfile.TemporaryDirectory() as temp:
    try:
        os.chdir(temp)
        test()
    finally:
        os.chdir(root)
