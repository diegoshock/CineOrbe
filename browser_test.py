"""Run from the repository root after building the server and web client."""
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright, expect


root = Path.cwd()
env = os.environ.copy()
for name in ["CINEORBE_PASSWORD", "CINEORBE_NETWORK", "TMDB_TOKEN"]:
    env.pop(name, None)

with tempfile.TemporaryDirectory() as temp, sync_playwright() as playwright:
    for name in ["dist", "metadata.py"]:
        (Path(temp) / name).symlink_to(root / name)
    server = subprocess.Popen([root / "target/debug/cineorbe"], cwd=temp, env=env)
    try:
        browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page(viewport={"width": 390, "height": 840})
        assert server.poll() is None
        page.goto("http://127.0.0.1:8080")
        page.locator("article").wait_for()
        subprocess.run([
            "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
            "testsrc2=size=320x180", "-t", "12", "-c:v", "libvpx",
            "media/Demo.S01E02.webm"
        ], cwd=temp, check=True)
        page.locator("article button").click()
        page.locator(".grid button").click()
        page.wait_for_function('document.querySelector("video")?.currentTime > 1')
        page.locator("section button").first.click()
        page.get_by_text("Continuar viendo").click()
        page.locator(".grid progress").wait_for()
        page.get_by_text("Series", exact=True).click()
        expect(page.locator("section h2")).to_have_text("Demo · Temporada 1", timeout=95000)
        page.get_by_text("+ Perfil", exact=True).click()
        page.get_by_label("Nombre del perfil").fill("Ana")
        page.get_by_text("Crear perfil", exact=True).click()
        expect(page.get_by_label("Perfil activo")).to_have_value("2")
        page.get_by_text("Continuar viendo").click()
        expect(page.get_by_text("Sin resultados")).to_be_visible()
        page.reload()
        expect(page.get_by_label("Perfil activo")).to_have_value("2")
        page.get_by_label("Perfil activo").select_option("1")
        page.get_by_text("Continuar viendo").click()
        page.locator(".grid progress").wait_for()
        browser.close()
    finally:
        server.terminate()
        server.wait()
