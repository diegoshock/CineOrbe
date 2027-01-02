"""Family lifecycle with two independent Chromium sessions and temporary media."""

import os
import secrets
import shutil
import subprocess
import tempfile
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from discovery_test import fixtures, env, root, url

base = url + "/api/"


def capture(page, name):
    if dest := os.getenv("CAPTURE_DIR"):
        page.mouse.move(2, 2)
        page.wait_for_timeout(550)
        page.screenshot(path=Path(dest) / (name + "-18.png"))


def test(browser):
    admin = browser.new_page(viewport=dict(width=1320, height=880))
    child = browser.new_page(viewport=dict(width=390, height=840))
    api = admin.request
    admin.set_default_timeout(9500)
    child.set_default_timeout(9500)
    pw = secrets.token_hex(16)
    assert child.request.get(base + "family").status == 401
    assert api.post(base + "setup", data=dict(name="Casa", password=pw)).ok
    assert api.post(
        base + "admin",
        data=dict(name="Luna", password=pw, id=0, folder="Peliculas", limit=10),
    ).ok
    assert child.request.post(base + "login", data=dict(id=2, password=pw)).ok
    for _ in range(200):
        if api.get(base + "admin").json()["ready"] == 5:
            break
        admin.wait_for_timeout(200)
    titles = api.get(base + "library").json()
    assert len(titles) == 5
    for n, i in enumerate(titles):
        item = base + "items/" + i["id"]
        assert api.post(item, data={"guidance": {"age": 16 if n == 4 else 7}}).ok
        assert api.post(item, data=dict(collection="Noche de cine")).ok
    assert child.request.post(base + "services", data={}).status == 403
    assert set(api.post(base + "services", data={}).json()) == {
        "SONARR",
        "RADARR",
        "BAZARR",
        "PROWLARR",
    }

    def room(client, action, index=0, code=""):
        return client.post(
            base + "rooms",
            data=dict(
                item=titles[index]["id"],
                action=action,
                code=code,
                playing=False,
                position=8,
            ),
        )

    assert room(child.request, "create").status == 403
    code = room(api, "create").json()["code"]
    assert room(child.request, "join", code=code).json()["position"] == 8
    assert room(child.request, "update", code=code).status == 403
    assert room(child.request, "join", 1, code).status == 404
    assert room(api, "leave", code=code).ok
    assert room(child.request, "join", code=code).status == 404
    hidden = room(api, "create", 4).json()["code"]
    assert room(child.request, "join", 4, hidden).status == 404
    admin.goto(url)
    admin.locator(".hero").wait_for()
    capture(admin, "beta")
    admin.get_by_role("button", name="Familia", exact=True).click()
    admin.get_by_text("Listas", exact=True).click()
    admin.get_by_text("Compartir", exact=True).click()
    expect(admin.get_by_text("Lista compartida", exact=True)).to_be_visible()
    child.goto(url)
    child.get_by_text("Hola, Luna").wait_for()
    assert child.evaluate("document.documentElement.scrollWidth<=innerWidth")
    capture(child, "kids")
    child.get_by_role("button", name="Familia", exact=True).click()
    panel = child.locator(".familyPanel")
    panel.get_by_text("Marcar como leídos").click()
    expect(panel.get_by_text("Estás al día")).to_be_visible()
    panel.get_by_text("Listas", exact=True).click()
    expect(panel.locator(".familyActions button")).to_have_count(4)
    assert titles[4]["id"] not in child.request.get(base + "family").text()
    assert panel.evaluate("el=>el.scrollWidth<=el.clientWidth")
    capture(child, "listas")
    panel.get_by_text("Solicitudes", exact=True).click()
    panel.get_by_label("Título solicitado").fill("El viaje de Luna")
    panel.get_by_text("Solicitar", exact=True).click()
    expect(panel.get_by_text("Pendiente", exact=True)).to_be_visible()
    assert (
        child.request.post(
            base + "family", data=dict(action="respond", id=1, status="Aceptada")
        ).status
        == 403
    )
    admin.get_by_text("Solicitudes", exact=True).click()
    admin.get_by_text("Aceptar", exact=True).click()
    expect(admin.get_by_text("Aceptada", exact=True)).to_be_visible()
    capture(admin, "familia")
    panel.get_by_text("Avisos", exact=True).click()
    expect(panel.get_by_text("Solicitud actualizada · Aceptada")).to_be_visible()
    assert api.post(
        base + "items/" + titles[0]["id"], data={"guidance": {"age": 15}}
    ).ok
    assert len(child.request.get(base + "family").json()["received"][0]["items"]) == 3
    admin.get_by_text("Listas", exact=True).click()
    admin.get_by_text("Dejar de compartir").click()
    expect(admin.get_by_text("Acceso retirado")).to_be_visible()
    assert child.request.get(base + "family").json()["received"] == []
    child.get_by_label("Cerrar Familia").click()
    child.get_by_label("Personalizar", exact=True).click()
    child.get_by_text("Foto personalizada").click()
    child.get_by_label("Elegir foto").set_input_files(str(root / "public/icon-192.png"))
    child.locator(".portrait img").wait_for()
    child.get_by_text("Guardar preferencias").click()
    child.locator(".prefs").wait_for(state="hidden")
    child.reload()
    child.locator(".tools .customAvatar").wait_for()
    live = base + "live/" + titles[1]["id"]
    assert child.request.post(
        live, data=dict(mode="Direct Play", client="fixture", paused=False)
    ).ok
    child.wait_for_timeout(1200)
    assert child.request.post(
        live, data=dict(mode="Direct Play", client="fixture", paused=True)
    ).ok
    assert child.request.get(base + "family").json()["activity"][0]["seconds"] >= 1
    assert api.get(base + "family").json()["activity"] == []
    print(
        "Kids, shared lists, permission changes, requests, alerts, avatars and statistics OK"
    )


with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    os.chdir(tmp)
    fixtures()
    for file in ["dist", "metadata.py", "integrations.py"]:
        Path(file).symlink_to(root / file)
    server = subprocess.Popen([root / "target/debug/cineorbe"], env=env)
    try:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        test(browser)
        browser.close()
    finally:
        server.terminate()
        server.wait()
        os.chdir(root)
