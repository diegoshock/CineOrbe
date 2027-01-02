"""Opt-in live catalog test. Sends only public fixture names, never a user's library."""

import os
import secrets
import shutil
import tempfile
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from discovery_test import env, root, url

with tempfile.TemporaryDirectory() as folder, sync_playwright() as p:
    d = Path(folder)
    for name in ("dist", "metadata.py"):
        (d / name).symlink_to(root / name)
    films = d / "media/Peliculas"
    films.mkdir(parents=True)
    (films / "The.Matrix.1999.mkv").touch()
    server = subprocess.Popen([root / "target/debug/cineorbe"], cwd=d, env=env)
    try:
        browser = p.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page(viewport=dict(width=1200, height=940))
        api = page.request
        base = url + "/api/"
        assert api.post(
            base + "setup", data=dict(name="Casa", password=secrets.token_hex(16))
        ).ok
        for _ in range(80):
            if api.get(base + "admin").json()["ready"] == 1:
                break
            page.wait_for_timeout(250)
        assert not api.get(base + "admin").json()["tmdb"]
        page.goto(url)
        page.get_by_label("Administración", exact=True).click()
        page.locator("summary", has_text="Peliculas").first.click()
        form = page.locator("details[open] .mount")
        form.locator("[name=provider]").select_option("auto")
        form.locator("[name=locale]").select_option("es-CL")
        if dest := os.getenv("CAPTURE_DIR"):
            form.locator(".providerFields").screenshot(
                path=Path(dest) / "proveedores.png"
            )
        form.get_by_role("button", name="Guardar", exact=True).click()
        for _ in range(150):
            film = api.get(base + "library").json()[0]
            if film["poster"]:
                break
            page.wait_for_timeout(300)
        assert film["poster"] and film["meta"]["posterRegion"] == "CL", film
        assert (
            api.get(url + "/assets-media/" + film["id"] + ".jpg")
            .body()
            .startswith(b"\xff\xd8")
        )
        lib = next(
            l
            for l in api.get(base + "admin").json()["libraries"]
            if l["root"] == "Peliculas"
        )
        assert lib["provider"] == "auto" and lib["locale"] == "es-CL"
        results = api.post(
            base + "candidates/" + film["id"], data={"query": "matrix"}
        ).json()
        assert any(r["id"] == "tt0133093" for r in results)
        assert any(r["id"].startswith("apple:") for r in results)
        print(
            "Live keyless searches, browser settings, region and JPEG OK",
            film["meta"]["posterSource"],
        )
    finally:
        server.terminate()
        server.wait()
