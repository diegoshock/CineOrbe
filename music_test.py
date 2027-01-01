"""Real browser integration with silent FLAC fixtures. No external media."""

import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import time
from playwright.sync_api import sync_playwright, expect

root = Path.cwd()
url = "http://127.0.0.1:8080"
env = {
    k: v
    for k, v in os.environ.items()
    if k
    not in {"TMDB_TOKEN", "CINEORBE_PASSWORD", "CINEORBE_NETWORK", "CINEORBE_ENGINE"}
}


def fixtures(work):
    art = sorted(Path(os.getenv("DEMO_ART", "empty")).glob("*.jpg"))
    for n, (name, author, title) in enumerate(
        [
            ("Altura", "Alba Sur", "Umbral"),
            ("Niebla", "Bruma", "Luz de abril"),
            ("El refugio", "Costa Azul", "Ventana"),
            ("Marea", "Índigo", "Agua"),
            ("Neón", "Norte", "Las calles"),
        ]
    ):
        folder = work / "media/Musica" / name
        folder.mkdir(parents=True)
        if art:
            shutil.copy(art[n % len(art)], folder / "cover.jpg")
        for number, track in enumerate(
            [title, "Al amanecer"] if n == 0 else [title], 1
        ):
            subprocess.run(
                [
                    "ffmpeg",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "anullsrc",
                    "-t",
                    "165",
                    "-metadata",
                    "album=" + name,
                    "-metadata",
                    "title=" + track,
                    "-metadata",
                    "artist=" + author,
                    "-metadata",
                    f"track={number}/2",
                    folder / (str(number) + ".flac"),
                ],
                check=True,
            )
    movie = work / "media/Peliculas"
    movie.mkdir()
    subprocess.run(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=s=160x90",
            "-t",
            "10",
            movie / "Prueba.webm",
        ],
        check=True,
    )


def test(work, pw):
    for file in ("metadata.py", "dist"):
        (work / file).symlink_to(root / file)
    fixtures(work)
    server = subprocess.Popen([root / "target/debug/cineorbe"], cwd=work, env=env)
    try:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page(viewport={"width": 1360, "height": 900})
        page.set_default_timeout(12000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        api = page.request
        password = secrets.token_hex(15)
        assert api.post(
            url + "/api/setup", data={"name": "Principal", "password": password}
        ).ok
        assert api.post(
            url + "/api/admin",
            data={"id": 0, "name": "Cine", "folder": "Peliculas", "password": password},
        ).ok
        for _ in range(150):
            if api.get(url + "/api/admin").json()["ready"] == 7:
                break
            time.sleep(0.2)
        items = api.get(url + "/api/library").json()
        song = next(i for i in items if i["title"] == "Umbral")
        assert song["meta"]["track"] == 1 and song["meta"]["album"] == "Altura"
        assert song["poster"] == bool(os.getenv("DEMO_ART"))
        page.goto(url)

        def button(name):
            return page.get_by_role("button", name=name, exact=True)

        def shot(name):
            if dest := os.getenv("CAPTURE_DIR"):
                page.mouse.move(1, 1)
                page.wait_for_timeout(450)
                page.screenshot(path=Path(dest) / (name + "-11.png"))

        button("Música").click()
        expect(page.locator(".albumRail button")).to_have_count(5)
        expect(page.locator(".trackRow b").first).to_have_text("Umbral")
        button("Favorito Umbral").click()
        button("Favoritas").click()
        expect(page.locator(".musicLibrary .trackRow")).to_have_count(1)
        button("Reproducir todo").click()
        page.wait_for_function("document.querySelector('audio')?.currentTime>0.1")
        button("Todas").click()
        button("Añadir a la cola Al amanecer").click()
        button("Añadir a la cola Agua").click()
        page.get_by_label("Posición de la pista").click()
        page.wait_for_function("document.querySelector('audio').currentTime>40")
        page.evaluate("window.scrollTo(0,0)")
        shot("musica")
        page.set_viewport_size({"width": 390, "height": 844})
        page.evaluate("window.scrollTo(0,0)")
        shot("musica-movil")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        button("Abrir cola").click()
        button("Subir Agua").click()
        expect(page.locator(".queueDialog b").nth(1)).to_have_text("Agua")
        button("Quitar Al amanecer").click()
        button("Cerrar cola").click()
        button("Inicio").click()
        page.wait_for_function(
            "document.querySelector('audio').currentTime>40 && !document.querySelector('audio').paused"
        )
        page.locator("audio").evaluate("el=>el.currentTime=el.duration-.3")
        expect(page.locator(".musicDock>.trackText b")).to_have_text("Agua")
        page.wait_for_function("document.querySelector('audio').currentTime>0.1")
        button("Pausar música").click()
        page.get_by_label("Posición de la pista").click()
        page.wait_for_function("document.querySelector('audio').currentTime>40")
        page.reload()
        page.wait_for_function("document.querySelector('audio')?.currentTime>40")
        expect(page.locator(".musicDock>.trackText b")).to_have_text("Agua")
        assert page.locator("audio").evaluate("el=>el.paused")
        page.locator("audio").evaluate(
            "el=>Object.defineProperty(el,'remote',{value:{prompt:async()=>window.remoteCalled=true}})"
        )
        button("Transmitir a otro dispositivo").click()
        assert page.evaluate("window.remoteCalled")
        button("Música").click()
        button("Últimas escuchas").click()
        expect(page.locator(".musicLibrary .trackRow")).to_have_count(2)
        button("Sin escuchar").click()
        expect(page.locator(".musicLibrary .trackRow")).to_have_count(4)
        button("Reproducir música").click()
        button("Películas").click()
        page.locator(".grid button").first.click()
        page.locator(".sheet .primary").click()
        page.wait_for_function("document.querySelector('video')?.currentTime>0")
        assert page.locator("audio").evaluate("el=>el.paused")
        button("← Biblioteca").click()
        button("Salir").click()
        expect(page.locator("audio")).to_have_count(0)
        assert api.post(url + "/api/login", data={"id": 2, "password": password}).ok
        assert api.get(url + "/media/" + song["id"] + "/video").status in [403, 404]
        page.reload()
        expect(page.locator("nav")).to_be_visible()
        expect(page.locator("audio")).to_have_count(0)
        assert not errors, errors
        print(
            "Track order, queue, continuous playback, smart lists, remote prompt mock, mobile, isolation OK"
        )
        browser.close()
    finally:
        server.terminate()
        server.wait()


with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    test(Path(tmp), pw)
