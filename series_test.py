"""Check next episode, cancellation and fullscreen with a temporary series."""

import os
import secrets
import shutil
import subprocess
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path.cwd()
url = "http://127.0.0.1:8080"
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    work = Path(tmp)
    for name in ("dist", "metadata.py"):
        (work / name).symlink_to(root / name)
    folder = work / "media/Series/Ruta"
    folder.mkdir(parents=True)
    first = folder / "Ruta.S01E01.webm"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=10",
            "-t",
            "15",
            "-c:v",
            "libvpx",
            "-deadline",
            "realtime",
            first,
        ],
        check=True,
    )
    shutil.copy(first, folder / "Ruta.S01E02.webm")
    env = {
        k: v
        for k, v in os.environ.items()
        if k
        not in (
            "CINEORBE_PASSWORD",
            "CINEORBE_ENGINE",
            "CINEORBE_NETWORK",
            "TMDB_TOKEN",
        )
    }
    server = subprocess.Popen([root / "target/debug/cineorbe"], cwd=work, env=env)
    try:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page()
        page.goto(url)
        assert page.request.post(
            url + "/api/setup", data={"name": "Test", "password": secrets.token_hex(15)}
        ).ok
        page.reload()
        page.get_by_text("Series", exact=True).first.click()
        page.locator(".grid button").first.click()
        page.locator(".episode").first.click()
        page.wait_for_function("document.querySelector('video')?.currentTime > 0")
        page.get_by_label("Pantalla completa").click()
        page.wait_for_function("!!document.fullscreenElement")
        video = page.locator("video")
        source = video.evaluate("v=>v.src")
        video.evaluate("v=>v.currentTime=7")
        page.get_by_text("Cancelar", exact=True).click()
        video.evaluate("v=>v.currentTime=v.duration-.3")
        page.wait_for_function("document.querySelector('video').ended")
        assert video.evaluate("v=>v.src") == source
        page.get_by_label("Pantalla completa").click()
        page.wait_for_function("!document.fullscreenElement")
        page.get_by_text("← Biblioteca").click()
        page.locator(".grid button").first.click()
        page.locator(".episode").first.click()
        page.wait_for_function("document.querySelector('video')?.currentTime > 0")
        page.get_by_label("Pantalla completa").click()
        page.wait_for_function("!!document.fullscreenElement")
        video.evaluate("v=>v.currentTime=v.duration-2")
        expect(page.locator(".upNext")).to_be_visible()
        page.wait_for_function(
            "src=>document.querySelector('video').src!==src && document.querySelector('video').currentTime>0",
            arg=source,
        )
        assert page.evaluate("!!document.fullscreenElement")
        print("Countdown, cancellation and fullscreen autoplay OK")
        browser.close()
    finally:
        server.terminate()
        server.wait()
