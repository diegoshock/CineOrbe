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
        page.locator('.panel input[type=file]').set_input_files(str(Path(temp)/"Demo.S01E02.webm"))
        page.get_by_text("Demo.S01E02.webm · Importado").wait_for()
        page.locator('input[name=name]').fill("Ana")
        page.locator('input[name=pin]').fill("0123")
        page.locator('input[name=limit]').fill("10")
        page.locator('input[name=password]').fill(password)
        page.locator('select[name=folder]').select_option("/Importados")
        page.get_by_role("button",name="Crear cuenta",exact=True).click()
        page.get_by_text("Cambios guardados.").wait_for()
        page.get_by_text("+ Crear biblioteca",exact=True).click()
        form=page.locator("details[open] .mount")
        form.locator("input[name=label]").fill("Pruebas")
        form.locator("input[value=Importados]").check()
        form.locator("select[name=locale]").select_option("es-CL")
        form.locator("select[name=provider]").select_option("local")
        form.get_by_role("button",name="Guardar",exact=True).click()
        page.locator("summary",has_text="Pruebas").wait_for()
        page.get_by_label("Cerrar panel").click()
        page.get_by_label("Personalizar",exact=True).click()
        page.get_by_role("combobox",name="Tamaño de subtítulos").select_option("125")
        page.get_by_label("Texto amarillo").check()
        if dest:=os.getenv("CAPTURE_DIR"):
            page.locator(".cuePanel").evaluate("el=>el.scrollIntoView({block:'center'})")
            page.wait_for_timeout(650)
            page.screenshot(path=Path(dest)/"subtitulos-16.png")
        page.get_by_label("Avatar 4",exact=True).click()
        page.get_by_label("Violeta",exact=True).click()
        page.get_by_label("Destacado",exact=True).uncheck()
        page.get_by_label("Subir Recién añadidos").click()
        page.get_by_label("Modo TV",exact=False).check()
        page.get_by_text("Guardar preferencias",exact=True).click()
        page.wait_for_selector("body.tv")
        page.reload()
        page.wait_for_selector("body.tv")
        page.locator(".grid button").first.wait_for()
        assert page.locator(".hero").count()==0
        page.get_by_label("Personalizar",exact=True).click()
        expect(page.get_by_label("Texto amarillo")).to_be_checked()
        expect(page.get_by_label("Subir Recién añadidos")).to_be_disabled()
        page.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'BrowserBack'}))")
        expect(page.locator(".prefs")).not_to_be_visible()
        assert page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--red').trim()")=="#8647de"
        page.get_by_role("button",name="Inicio",exact=True).focus()
        page.keyboard.press("ArrowRight")
        expect(page.get_by_role("button",name="Películas",exact=True)).to_be_focused()
        page.locator(".grid button").first.click()
        page.get_by_label("Favorito",exact=True).click()
        expect(page.get_by_label("Favorito",exact=True)).to_have_attribute("aria-pressed","true")
        page.get_by_text("Mi lista y colecciones").click()
        page.get_by_role("button",name="Añadir",exact=True).click()
        page.get_by_text("Mi lista ×",exact=True).wait_for()
        page.get_by_role("button",name="Marcar como visto",exact=True).first.click()
        page.get_by_role("button",name="Marcar como no visto",exact=True).first.click()
        page.get_by_role("button",name="Marcar como visto",exact=True).first.wait_for()
        page.get_by_text("Edad y saltos de reproducción").first.click()
        page.locator("input[name=age]").first.fill("7")
        page.locator("input[name=introStart]").first.fill("0")
        page.locator("input[name=introEnd]").first.fill("4")
        with page.expect_response(lambda r:"/api/items/" in r.url) as saved:
            page.get_by_text("Guardar edad y saltos").first.click()
        assert saved.value.ok
        page.wait_for_timeout(400)
        page.locator(".sheet .primary").click()
        page.get_by_role("button",name="Saltar introducción").click()
        page.wait_for_function('document.querySelector("video")?.currentTime >= 4')
        page.get_by_label("Pausar",exact=True).click()
        seek = page.get_by_label("Posición",exact=True)
        seek.focus()
        page.keyboard.press("ArrowLeft")
        page.wait_for_function('document.querySelector(".preview img")?.naturalWidth > 0')
        page.keyboard.press("Escape")
        expect(page.locator(".preview")).to_have_count(0)
        page.keyboard.press("ArrowLeft")
        page.keyboard.press("Enter")
        page.wait_for_function('document.querySelector("video").currentTime < 1')
        page.get_by_label("Reproducir",exact=True).click()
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
        base="http://127.0.0.1:8080/api/"
        item=page.request.get(base+"library").json()[0]["id"]
        assert page.request.post(base+"bookmarks/"+item,data={"second":5,"remove":False}).ok
        for account in ["2", "1"]:
            page.get_by_label("Salir", exact=True).click()
            page.locator(".person").filter(has=page.locator(f'input[value="{account}"]')).click()
            page.locator('input[name=password]').fill(password)
            if account=="2":
                page.locator("input[name=pin]").fill("0123")
            page.get_by_text("Entrar",exact=True).click()
            page.locator(".grid button").first.wait_for()
            page.reload()
            page.get_by_text("Continuar viendo").click()
            state=page.request.get(base+"progress/"+item)
            assert state.ok and state.json()["marks"]==([] if account=="2" else [5])
            if account == "2":
                expect(page.get_by_text("Sin resultados")).to_be_visible()
                expect(page.get_by_label("Administración")).to_have_count(0)
            else:
                page.locator(".grid progress").wait_for()
        page.wait_for_function("!!navigator.serviceWorker.controller",timeout=8000)
        page.evaluate("navigator.serviceWorker.ready.then(() => true)")
        page.context.set_offline(True)
        page.reload()
        expect(page.get_by_role("link",name="Reconectar")).to_be_visible()
        assert page.evaluate("caches.keys()") == []
        browser.close()
    finally:
        server.terminate()
        server.wait()
