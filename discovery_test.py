"""Run the catalog UI against temporary fixtures. Optional local art and capture paths."""

import os
import secrets
import shutil
import subprocess
import tempfile
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root = Path.cwd()
env = {
    k: v
    for k, v in os.environ.items()
    if k
    not in ("CINEORBE_PASSWORD", "CINEORBE_ENGINE", "TMDB_TOKEN", "CINEORBE_NETWORK")
}
url = "http://127.0.0.1:8080"


def fixtures():
    folder = Path("media/Peliculas")
    folder.mkdir(parents=True)
    images = sorted(Path(os.getenv("DEMO_ART", "empty")).glob("*.jpg"))
    for n, title in enumerate(
        ["Cumbre", "Entre la niebla", "La casa del lago", "Mar abierto", "Órbita"]
    ):
        clip = folder / f"{n}-{title}.webm"
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                f"color=size=320x180:color=0x28214{n}",
                "-t",
                "1",
                "-c:v",
                "libvpx",
                str(clip),
            ],
            check=True,
        )
        clip.with_suffix(".nfo").write_text(
            f"""<movie><title>{title}</title><year>{2025-n}</year>
        <plot>Dos hermanos vuelven a los Andes para recorrer la última ruta de su padre. A seis mil metros de altura, cada paso cuenta.</plot>
        <genre>Aventura</genre><genre>Drama</genre><director>{'Inés Soto' if n<2 else 'Noa Paz'}</director>
        <actor><name>{'Álex Ríos' if n in [0,2] else 'Sofía Lago'}</name></actor>
        <studio>{'Faro Sur' if n<3 else 'Luz Austral'}</studio></movie>"""
        )
        if images:
            shutil.copy(images[n % len(images)], clip.with_suffix(".jpg"))
            wide = os.getenv("DEMO_WIDE") if not n else None
            shutil.copy(
                wide or images[n % len(images)],
                clip.with_name(clip.stem + "-fanart.jpg"),
            )


def test(pw):
    fixtures()
    for name in ["dist", "metadata.py"]:
        Path(name).symlink_to(root / name)
    server = subprocess.Popen([root / "target/debug/cineorbe"], env=env)
    password = secrets.token_hex(14)
    try:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page(viewport={"width": 1360, "height": 890})
        page.set_default_timeout(10000)
        page.goto(url)
        api = page.request

        def shot(name):
            if dest := os.getenv("CAPTURE_DIR"):
                page.mouse.move(5, 5)
                page.wait_for_timeout(750)
                page.screenshot(path=Path(dest) / (name + "-15.png"))

        assert api.post(
            url + "/api/setup", data={"name": "Principal", "password": password}
        ).ok
        for _ in range(100):
            if api.get(url + "/api/admin").json()["ready"] == 5:
                break
            page.wait_for_timeout(200)
        assert api.get(url + "/api/admin").json()["ready"] == 5
        for n, name in enumerate(["Luna", "Diego"]):
            assert api.post(
                url + "/api/admin",
                data={
                    "id": 0,
                    "name": name,
                    "password": password,
                    "folder": "",
                    "limit": 9 if n == 0 else None,
                },
            ).ok
        film = next(
            i for i in api.get(url + "/api/library").json() if i["title"] == "Cumbre"
        )
        assert api.post(
            url + "/api/items/" + film["id"], data={"guidance": {"age": 7}}
        ).ok
        hidden = next(
            i for i in api.get(url + "/api/library").json() if i["title"] == "Órbita"
        )
        preview = url + "/api/preview/" + hidden["id"] + "/0"
        assert api.get(preview).body().startswith(bytes.fromhex("ffd8"))
        item_url = url + "/api/items/" + film["id"]
        assert api.post(item_url, data={"edits": {"age": "1"}}).status == 400
        assert api.post(item_url, data={"edits": {"trailer": "bad"}}).status == 400
        assert api.post(
            url + "/api/items/" + hidden["id"], data={"edits": {"saga": "Horizontes"}}
        ).ok
        page.reload()
        page.locator(".hero").wait_for()
        page.get_by_label("Pausar carrusel").click()
        expect(page.locator(".hero h1")).to_have_text("Cumbre")
        shot("inicio")
        page.set_viewport_size({"width": 390, "height": 844})
        shot("vidrio")
        page.get_by_label("Personalizar", exact=True).click()
        page.locator(".homeOrder").evaluate("el=>el.scrollIntoView({block:'center'})")
        shot("orden")
        page.keyboard.press("Escape")
        assert page.locator("nav").bounding_box()["y"] > 700
        page.set_viewport_size({"width": 1360, "height": 890})
        page.get_by_label("Siguiente", exact=True).click()
        expect(page.locator(".hero h1")).to_have_text("Entre la niebla")
        page.get_by_label("Anterior", exact=True).click()
        page.get_by_text("Más información").click()
        expect(page.locator(".sheet h2")).to_have_text("Cumbre")
        shot("ficha")
        page.get_by_text("Editar ficha e imágenes").click()
        page.get_by_text("Buscar coincidencias", exact=True).click()
        expect(page.locator(".editor [role=status]")).to_contain_text("Selecciona un proveedor")
        page.locator(".editor [name=saga]").fill("Horizontes")
        page.locator(".editor [name=trailer]").fill("https://youtu.be/abcdefghijk")
        page.locator(".editor [name=year]").fill("2024")
        page.get_by_text("Guardar ficha").click()
        expect(page.locator(".editor [role=status]")).to_have_text("Ficha guardada")
        expect(page.locator(".trailer")).to_have_attribute(
            "href", "https://www.youtube.com/watch?v=abcdefghijk"
        )
        assert not page.locator(".previewFilm iframe").count()
        page.route(
            "https://www.youtube-nocookie.com/**",
            lambda route: route.fulfill(body="Preview"),
        )
        page.get_by_text("Ver tráiler", exact=True).click()
        expect(page.locator(".previewFilm iframe")).to_have_attribute(
            "src", "https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1"
        )
        page.get_by_text("Cerrar tráiler", exact=True).click()
        expect(page.locator(".previewFilm iframe")).to_have_count(0)
        art_url = url + "/api/art/" + film["id"] + "/poster"
        page.get_by_label("Carátula", exact=True).set_input_files(
            {
                "name": "test.jpg",
                "mimeType": "image/jpeg",
                "buffer": api.get(preview).body(),
            }
        )
        expect(page.get_by_text("Restaurar carátula")).to_be_visible()
        assert api.get(art_url).ok
        page.locator(".editor").evaluate("el=>el.scrollIntoView()")
        shot("editor")
        page.get_by_text("Restaurar carátula").click()
        expect(page.locator(".editor [role=status]")).to_have_text(
            "Imagen automática restaurada"
        )
        assert api.get(art_url).status == 404
        page.get_by_text("Editar ficha e imágenes").click()
        page.get_by_label("Favorito", exact=True).click()
        expect(page.get_by_label("Favorito", exact=True)).to_have_attribute(
            "aria-pressed", "true"
        )
        page.locator(".credits").get_by_text("Álex Ríos").click()
        expect(page.locator(".filmography")).to_contain_text("2 títulos")
        shot("filmografia")
        expect(page.locator(".grid button")).to_have_count(2)
        page.get_by_label("Año", exact=True).select_option("2023")
        expect(page.locator(".grid button")).to_have_count(1)
        page.get_by_text("Limpiar", exact=True).click()
        box = page.get_by_label("Búsqueda global", exact=True)
        box.fill("faro sur")
        expect(page.locator(".grid button")).to_have_count(3)
        box.fill("soto ines")
        expect(page.locator(".grid button")).to_have_count(2)
        page.locator(".suggestions button").first.click()
        expect(page.get_by_label("Buscar en", exact=True)).to_have_value("directors")
        page.get_by_role("button", name="Inicio", exact=True).click()
        expect(
            page.locator(".shelf", has_text="Para ti").locator(".grid button")
        ).to_have_count(4)
        smart = page.get_by_label("Colecciones", exact=True)
        smart.select_option("Descubre · Favoritos pendientes")
        expect(page.locator(".grid button")).to_have_count(1)
        smart.select_option("")
        page.set_viewport_size({"width": 390, "height": 844})
        page.get_by_text("Más información").click()
        shot("movil")
        assert page.locator(".sheet").evaluate("d=>d.scrollWidth<=d.clientWidth")
        page.get_by_label("Cerrar ficha").click()
        page.locator(".sagas button").click()
        expect(page.locator(".grid button")).to_have_count(2)
        folder = Path("media/Peliculas")
        shutil.copy(folder / "0-Cumbre.webm", folder / "Copia.webm")
        assert api.post(url + "/api/scan", data={}).ok
        for _ in range(150):
            if api.get(url + "/api/admin").json()["ready"] == 6:
                break
            page.wait_for_timeout(200)
        page.set_viewport_size({"width": 1360, "height": 890})
        page.get_by_role("button", name="Inicio", exact=True).click()
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.get_by_text("Nuevos archivos", exact=False).wait_for()
        page.get_by_text("Revisar biblioteca", exact=True).click()
        expect(page.locator(".auditFile")).to_have_count(2)
        page.locator(".auditFile").first.evaluate(
            "el=>el.scrollIntoView({block:'center'})"
        )
        shot("biblioteca")
        page.locator(".auditFile").first.click()
        page.locator(".sheet summary", has_text="Posibles duplicados").click()
        page.get_by_text("Comparar archivos completos").click()
        expect(page.get_by_text("Archivos idénticos")).to_be_visible()
        compare = url + "/api/compare/" + film["id"] + "/" + hidden["id"]
        assert api.post(compare, data={}).json() is False
        page.get_by_label("Cerrar ficha").click()
        page.get_by_label("Salir", exact=True).click()
        page.locator(".person").first.wait_for()
        page.set_viewport_size({"width": 1360, "height": 890})
        shot("perfiles")
        page.locator(".person", has_text="Luna").click()
        page.locator("input[name=password]").fill(password)
        page.get_by_text("Entrar", exact=True).click()
        page.get_by_label("Buscar", exact=True).click()
        assert api.post(compare, data={}).status == 403
        assert api.post(item_url, data={"edits": {}}).status == 403
        assert api.post(art_url, data=b"").status == 403
        assert (
            api.post(
                url + "/api/candidates/" + film["id"], data={"query": "Test"}
            ).status
            == 403
        )
        assert api.get(preview).status in (403, 404)
        box.fill("Luz Austral")
        expect(page.get_by_text("Sin resultados")).to_be_visible()
        expect(page.locator(".suggestions button")).to_have_count(0)
        print(
            "Credits, accent-insensitive search, year, carousel, recommendations, profiles and restrictions OK"
        )
        browser.close()
    finally:
        server.terminate()
        server.wait()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as d, sync_playwright() as pw:
        try:
            os.chdir(d)
            test(pw)
        finally:
            os.chdir(root)
