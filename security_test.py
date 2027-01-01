"""Exercise opt-in MFA and restricted invitations using disposable profiles and PyOTP."""

import os
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path

import pyotp
from playwright.sync_api import expect, sync_playwright

root = Path.cwd()
url = "http://127.0.0.1:8080"
base = url + "/api/"
password = secrets.token_hex(18)
env = {
    k: v
    for k, v in os.environ.items()
    if not k.startswith("CINEORBE_") and k != "TMDB_TOKEN"
}
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    path = Path(tmp)
    (path / "media/Cine").mkdir(parents=True)
    (path / "dist").symlink_to(root / "dist")
    server = subprocess.Popen([root / "target/debug/cineorbe"], cwd=tmp, env=env)
    try:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page()
        api = page.request
        guest = browser.new_page()
        login = dict(id=1, password=password)
        assert api.post(base + "setup", data=dict(name="Casa", password=password)).ok
        old = pw.request.new_context()
        assert old.post(base + "login", data=login).ok
        page.goto(url)
        page.get_by_label("Personalizar", exact=True).click()
        page.get_by_text("Seguridad y sesiones").click()
        page.get_by_label("Contraseña actual").fill(password)
        page.get_by_text("Configurar segundo factor").click()
        keys = page.locator(".security code")
        expect(keys).to_have_count(2)
        otp = pyotp.TOTP(keys.first.inner_text())
        recovery = keys.last.inner_text()
        enrolled = otp.at(time.time() - 30)
        page.get_by_label("Código de la aplicación").fill(enrolled)
        page.get_by_text("Confirmar en 10 minutos").click()
        expect(page.locator(".security")).to_contain_text("Segundo factor activo")
        assert old.get(base + "library").status == 401
        assert old.post(base + "login", data=login).status == 401
        code = otp.now()
        assert old.post(base + "login", data=dict(login, otp=code)).ok
        assert (
            guest.request.post(base + "login", data=dict(login, otp=code)).status == 401
        )
        page.get_by_text("Seguridad y sesiones").click()
        page.get_by_text("Seguridad y sesiones").click()
        expect(page.locator(".myDevice")).to_have_count(2)
        if dest := os.getenv("CAPTURE_DIR"):
            page.locator(".security").evaluate(
                "el=>el.scrollIntoView({block:'center'})"
            )
            page.wait_for_timeout(500)
            page.screenshot(path=Path(dest) / "seguridad-17.png")
        page.get_by_text("Desconectar dispositivo").click()
        expect(page.locator(".myDevice")).to_have_count(1)
        assert old.get(base + "library").status == 401
        page.get_by_text("Cerrar mis otras sesiones").click()
        expect(page.locator(".security [role=status]")).to_contain_text("cerraron")
        page.get_by_label("Cerrar preferencias").click()
        page.get_by_label("Administración", exact=True).click()
        page.get_by_text("Invitar a una persona").click()
        page.locator("select[name=scope]").select_option("Cine")
        page.locator("input[name=ageCap]").fill("12")
        assert old.get(base + "library").status == 401
        if dest := os.getenv("CAPTURE_DIR"):
            page.locator(".security").evaluate(
                "el=>el.scrollIntoView({block:'center'})"
            )
            page.wait_for_timeout(600)
            page.screenshot(path=Path(dest) / "invitacion-17.png")
        page.get_by_text("Generar invitación").click()
        invite = page.locator(".security code").inner_text()
        guest.goto(url)
        guest.get_by_text("Tengo una invitación").click()
        guest.locator("input[name=code]").fill(invite)
        guest.locator("input[name=name]").fill("Visitante")
        guest.locator("input[name=password]").fill(password)
        guest.get_by_text("Aceptar invitación").click()
        expect(guest.get_by_text("Visitante", exact=True)).to_be_visible()
        assert (
            guest.request.post(
                base + "redeem", data=dict(code=invite, name="Otro", password=password)
            ).status
            == 400
        )
        assert guest.request.post(base + "login", data=dict(id=2, password=password)).ok
        assert (
            guest.request.post(
                base + "security", data=dict(action="invite", folder="Cine")
            ).status
            == 403
        )
        owner_device = api.get(base + "security").json()[0]["device"]
        assert (
            guest.request.post(
                base + "security", data=dict(action="revoke", device=owner_device)
            ).status
            == 400
        )
        account = api.get(base + "session").json()["profiles"][1]
        assert account["folder"] == "Cine" and account["limit"] == 12
        data = dict(action="invite", folder="Cine")
        for expired in [False, True]:
            token = api.post(base + "security", data=data).json()["code"]
            if expired:
                with sqlite3.connect(path / "data/library.db") as c:
                    c.execute("UPDATE invitation SET expires=0")
            else:
                assert api.post(base + "security", data=dict(action="cancel")).ok
            assert (
                old.post(
                    base + "redeem",
                    data=dict(code=token, name="Otro", password=password),
                ).status
                == 400
            )
        assert old.post(base + "login", data=dict(login, otp=recovery)).ok
        assert api.get(base + "library").status == 401
        assert not old.get(base + "session").json()["profiles"][0]["mfa"]
        browser.close()
        print(
            "MFA, recovery, replay protection, revocation and restricted invitations OK"
        )
    finally:
        server.terminate()
        server.wait()
    server = subprocess.Popen(
        [root / "target/debug/cineorbe"], cwd=tmp, env={**env, "CINEORBE_SECURE": "1"}
    )
    try:
        time.sleep(1)
        response = pw.request.new_context().post(base + "login", data=login)
        assert response.ok and "; Secure" in response.headers["set-cookie"]
        assert response.headers["strict-transport-security"] == "max-age=86400"
        print("HTTPS cookie and HSTS headers OK")
    finally:
        server.terminate()
        server.wait()
