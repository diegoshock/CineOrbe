"""Run from the repository root after building the server and web client."""
import os
import secrets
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
        password = secrets.token_hex(10)
        page.locator('input[name="password"]').fill(password)
        page.get_by_text("Crear administrador").click()
        page.get_by_role("button",name="Gestionar bibliotecas",exact=True).click()
        subprocess.run([
            "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
            "testsrc2=size=320x180", "-t", "12", "-c:v", "libvpx",
            "Demo.S01E02.webm"
        ], cwd=temp, check=True)
        page.locator('input[type=file]').set_input_files(str(Path(temp)/"Demo.S01E02.webm"))
        page.get_by_text("Demo.S01E02.webm · Importado").wait_for()
        page.locator('input[name=name]').fill("Ana")
        page.locator('input[name=password]').fill(password)
        page.locator('select[name=folder]').select_option("/Importados")
        page.get_by_role("button",name="Crear cuenta",exact=True).click()
        page.get_by_text("Cambios guardados.").wait_for()
        page.get_by_text("+ Crear biblioteca",exact=True).click()
        form=page.locator("details[open] .mount")
        form.locator("input[name=label]").fill("Pruebas")
        form.locator("input[value=Importados]").check()
        form.locator("input[name=locale]").fill("es-CL")
        form.get_by_role("button",name="Guardar",exact=True).click()
        page.locator("summary",has_text="Pruebas").wait_for()
        page.get_by_label("Cerrar panel").click()
        page.locator(".grid button").first.click()
        page.get_by_label("Favorito",exact=True).click()
        expect(page.get_by_label("Favorito",exact=True)).to_have_attribute("aria-pressed","true")
        page.get_by_text("Mi lista y colecciones").click()
        page.get_by_role("button",name="Añadir",exact=True).click()
        page.get_by_text("Mi lista ×",exact=True).wait_for()
        page.get_by_role("button",name="Marcar como visto",exact=True).first.click()
        page.get_by_role("button",name="Marcar como no visto",exact=True).first.click()
        page.get_by_role("button",name="Marcar como visto",exact=True).first.wait_for()
        page.locator(".sheet .primary").click()
        page.wait_for_function('document.querySelector("video")?.currentTime > 1')
        page.get_by_role("button",name="Aplicar audio y calidad").click()
        page.locator(".play-settings strong",has_text="Adaptativa").wait_for()
        page.wait_for_function('document.querySelector("video")?.currentTime > 2 && !document.querySelector("video").paused')
        assert page.request.get("http://127.0.0.1:8080/api/admin").json()["recent"][0]["mode"]=="Adaptativa"
        page.locator("section button").first.click()
        page.get_by_text("Continuar viendo").click()
        page.locator(".grid progress").wait_for()
        page.get_by_text("Series", exact=True).click()
        page.locator(".grid button").first.click()
        expect(page.locator(".sheet h2")).to_have_text("Demo", timeout=45000)
        page.get_by_label("Cerrar ficha").click()
        for account in ["2", "1"]:
            page.get_by_label("Salir", exact=True).click()
            page.locator("select[name=id]").select_option(account)
            page.locator('input[name=password]').fill(password)
            page.get_by_text("Entrar",exact=True).click()
            page.locator(".grid button").first.wait_for()
            page.reload()
            page.get_by_text("Continuar viendo").click()
            if account == "2":
                expect(page.get_by_text("Sin resultados")).to_be_visible()
                expect(page.get_by_label("Administración")).to_have_count(0)
            else:
                page.locator(".grid progress").wait_for()
        browser.close()
    finally:
        server.terminate()
        server.wait()
