"""Exercise admin operations on an isolated catalog with real restarts."""

from pathlib import Path
import os
import secrets
import subprocess
import tempfile
import sqlite3
import time
from playwright.sync_api import sync_playwright, expect
import shutil

root = Path.cwd()
url = "http://127.0.0.1:8080"
ops = url + "/api/operations"
password = secrets.token_hex(16)
env = {
    k: v
    for k, v in os.environ.items()
    if k
    not in ("CINEORBE_PASSWORD", "CINEORBE_ENGINE", "TMDB_TOKEN", "CINEORBE_NETWORK")
}


def start():
    proc = subprocess.Popen([root / "target/debug/cineorbe"], env=env)
    time.sleep(0.75)
    assert proc.poll() is None
    return proc


def stop(proc):
    proc.terminate()
    proc.wait()


def test(pw):
    for file in ["dist", "metadata.py"]:
        Path(file).symlink_to(root / file)
    Path("media").mkdir()
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=15",
            "-t",
            "15",
            "-c:v",
            "libvpx",
            "-deadline",
            "realtime",
            "media/Clip.webm",
        ],
        check=True,
    )
    # Pace only HLS input so the conversion stays active while testing cancellation.
    ffmpeg = shutil.which("ffmpeg")
    Path("ffmpeg").write_text(
        f'#!/bin/bash\nif [[ "$*" == *"-f hls"* ]]; then set -- -re "$@"; fi\nexec {ffmpeg} "$@"\n'
    )
    Path("ffmpeg").chmod(0o700)
    env["PATH"] = os.getcwd() + ":" + os.environ["PATH"]
    server = start()
    try:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page(viewport={"width": 1340, "height": 940})
        owner = page.request
        child = pw.request.new_context()

        def command(action, **kwargs):
            return owner.post(ops, data={"action": action, **kwargs})

        def read():
            r = owner.get(ops)
            assert r.ok, r.status
            return r.json()

        def login(api, profile=1):
            return api.post(
                url + "/api/login", data={"id": profile, "password": password}
            )

        assert owner.post(
            url + "/api/setup", data={"name": "Principal", "password": password}
        ).ok
        assert owner.post(
            url + "/api/admin",
            data={"id": 0, "name": "Invitado", "folder": "", "password": password},
        ).ok
        assert login(child, 2).ok
        assert child.get(ops).status == 403
        assert child.post(ops,data={"action":"bandwidth","height":360}).status==403
        assert command("bandwidth",height=999).status==400
        assert child.post(ops, data={"action": "backup"}).status == 403
        state = read()
        assert len(state["devices"]) == 2 and state["own"]
        assert command("revoke", name=state["own"]).status == 400
        assert command(
            "revoke",
            name=next(d["device"] for d in state["devices"] if d["name"] == "Invitado"),
        ).ok
        assert child.get(url + "/api/library").status == 401
        assert login(child, 2).ok
        other = pw.request.new_context()
        assert login(other).ok
        assert read()["people"][0]["sessions"] == 2
        assert command("logoutOthers", id=1).ok
        assert other.get(ops).status == 401 and owner.get(ops).ok
        assert child.get(url + "/api/library").ok
        assert child.post(ops, data={"action": "logoutOthers", "id": 1}).status == 403
        assert command("block", id=1, block=True).status == 400
        assert command("block", id=2, block=True).ok
        assert child.get(url + "/api/library").status == 401
        assert login(child, 2).status == 401
        assert command("block", id=2, block=False).ok
        assert login(child, 2).ok
        assert command("schedule", scan=0, hours=12).status == 400
        page.goto(url)
        page.get_by_label("Administración", exact=True).click()
        expect(page.locator(".meter")).to_have_count(6)
        cap=page.get_by_label("Perfil máximo de vídeo HLS")
        cap.select_option("720")
        expect(cap).to_have_value("720")
        assert read()["ceiling"] == 720
        page.locator(".diagnostics summary").click()
        expect(page.locator(".diagnostics")).to_contain_text("Cineorbe 3.0.0-beta.4")
        if dest := os.getenv("CAPTURE_DIR"):
            page.wait_for_timeout(500)
            page.screenshot(path=Path(dest) / "diagnostico-14.png")
            page.locator(".diagnostics summary").click()
            page.wait_for_timeout(5500)
            page.screenshot(path=Path(dest) / "rendimiento-14.png")
            page.locator(".diagnostics summary").click()
        page.locator(".diagnostics summary").click()
        page.get_by_text("Tareas programadas", exact=True).click()
        page.locator("input[name=scan]").fill("1200")
        page.locator("select[name=hours]").select_option("6")
        page.get_by_text("Guardar programación").click()
        page.get_by_text("Cambios guardados en el servidor.").wait_for()
        assert read()["scan"] == 1200 and read()["hours"] == 6
        page.get_by_text("Tareas programadas", exact=True).click()
        page.get_by_text("Copias y restauración", exact=True).click()
        page.get_by_text("Crear copia ahora").click()
        page.get_by_text("Copia creada y verificada.").wait_for(timeout=10000)
        state = read()
        name = state["backups"][0]["name"]
        with sqlite3.connect("data/backups/" + name) as c:
            assert not c.execute("select count(*) from sessions").fetchone()[0]
            assert not c.execute("select count(*) from devices").fetchone()[0]
            # Simulate a snapshot from before second-factor enrollment existed.
            c.executescript("DROP TRIGGER clear_enrollment; DROP TABLE enrollment; DROP TABLE factors; DROP TABLE invitation;")
        assert command("restore", name="../library.db").status == 400
        assert command("restore", name=name).ok
        assert command("undo").ok and not read()["pending"]
        assert command("schedule", scan=300, hours=0).ok
        assert command("restore", name=name).ok
        assert read()["pending"] == name
        stop(server)
        server = start()
        assert owner.get(ops).status == 401 and login(owner).ok
        state = read()
        assert state["ceiling"] == 720
        assert state["scan"] == 1200 and not state["pending"], state
        assert any(b["name"].startswith("previa-") for b in state["backups"])
        assert command("schedule", scan=1800, hours=6).ok
        assert command("restore", name=name).ok
        stop(server)
        Path("data/backups", name).write_bytes(b"damaged")
        with sqlite3.connect("data/library.db") as c:
            c.execute("UPDATE schedule SET next=1")
        server = start()
        state = read()
        assert state["scan"] == 1800 and not state["pending"]
        assert any(b["name"].startswith("auto-") for b in state["backups"])
        assert any("rechazada" in e["message"] for e in state["events"])
        item = owner.get(url + "/api/library").json()[0]["id"]
        page.goto(url)
        page.evaluate(
            """id=>{window.work=fetch('/api/convert/'+id+'/0',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.status)}""",
            item,
        )
        for _ in range(100):
            job = read()["job"]
            if job:
                break
            time.sleep(0.1)
        assert job
        assert command("cancel", name="stale").status == 409
        assert command("cancel", name=job["key"]).ok
        assert page.evaluate("window.work") == 409
        assert not read()["job"]
        assert not list(Path("cache").glob("tmp-*"))
        print(
            "Verified role checks, revocation, suspension, scheduling, restore, damaged copy, cancellation and dashboard"
        )
        browser.close()
    finally:
        stop(server)


with tempfile.TemporaryDirectory() as d, sync_playwright() as pw:
    try:
        os.chdir(d)
        test(pw)
    finally:
        os.chdir(root)
