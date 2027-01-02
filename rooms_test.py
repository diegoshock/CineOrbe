"""Test host and guest seeking, pause and resumption on an isolated video."""

import secrets, shutil, subprocess, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from discovery_test import env, root, url

with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
    d = Path(tmp)
    for name in ["metadata.py", "dist"]:
        (d / name).symlink_to(root / name)
    movies = d / "media/Peliculas"
    movies.mkdir(parents=True)
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=black:size=320x180",
            "-t",
            "45",
            "-c:v",
            "libvpx",
            str(movies / "Cumbre.webm"),
        ],
        check=True,
    )
    server = subprocess.Popen([root / "target/debug/cineorbe"], cwd=d, env=env)
    try:
        browser = p.chromium.launch(executable_path=shutil.which("chromium"))
        host, guest = browser.new_page(), browser.new_page()
        pwd = secrets.token_hex(16)
        base = url + "/api/"
        assert host.request.post(
            base + "setup", data=dict(name="Casa", password=pwd)
        ).ok
        assert host.request.post(
            base + "admin",
            data=dict(name="Invitado", password=pwd, id=0, folder="Peliculas"),
        ).ok
        assert guest.request.post(base + "login", data=dict(id=2, password=pwd)).ok
        for page in [host, guest]:
            page.set_default_timeout(12000)
            page.goto(url)
            page.locator(".hero .primary").click()
            page.wait_for_function("document.querySelector('video')?.currentTime>0")
            page.locator(".party summary").click()
        host.locator("video").evaluate("v=>{v.pause();v.currentTime=12}")
        host.get_by_text("Crear sala").click()
        code = host.locator(".party code").inner_text()
        guest.get_by_label("Código de sala").fill(code)
        guest.get_by_text("Unirme", exact=True).click()
        guest.wait_for_function(
            "document.querySelector('video').paused && Math.abs(document.querySelector('video').currentTime-12)<1"
        )
        host.locator("video").evaluate("v=>v.play()")
        guest.wait_for_function(
            "document.querySelector('video').currentTime>13 && !document.querySelector('video').paused"
        )
        host.get_by_text("Salir de la sala").click()
        expect(guest.locator(".party [role=status]")).to_contain_text("Sala cerrada")
        print(
            "Two independent browsers synchronized playback, pause, seek and closure OK"
        )
    finally:
        server.terminate()
        server.wait()
