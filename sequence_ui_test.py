"""Real detector, isolated SQLite catalog and two independent browser sessions."""

import os, secrets, shutil, subprocess, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from discovery_test import env, root, url

with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
    d = Path(folder)
    for name in ["dist", "metadata.py", "intro_scan.py", "integrations.py"]:
        (d / name).symlink_to(root / name)
    media = d / "media/Series/Luna"
    media.mkdir(parents=True)
    for n in range(1, 4):
        path = media / f"Luna S01E0{n}.mkv"
        source = f"color=blue:s=180x160:r=4:d={38+n}[a];nullsrc=s=180x160:r=4:d=24,geq=lum='128+90*sin(X/14+sin(Y/24+T*2)*4+T*3)':cb=128:cr=128[b];color=red:s=180x160:r=4:d=2[c];[a][b][c]concat=n=3:v=1:a=0"
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                source,
                "-c:v",
                "mpeg4",
                str(path),
            ],
            check=True,
        )
    server = subprocess.Popen([root / "target/debug/cineorbe"], cwd=d, env=env)
    try:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page()
        guest = browser.new_page()
        api = page.request
        pwd = secrets.token_hex(16)
        base = url + "/api/"
        assert api.post(base + "setup", data=dict(name="Casa", password=pwd)).ok
        assert api.post(
            base + "admin", data=dict(name="Luna", password=pwd, id=0, folder="Series")
        ).ok
        assert guest.request.post(base + "login", data=dict(id=2, password=pwd)).ok
        for endpoint in ["sequences", "dispatch"]:
            assert guest.request.post(base + endpoint, data={}).status == 403
        for _ in range(150):
            if api.get(base + "admin").json()["ready"] == 3:
                break
            page.wait_for_timeout(300)
        assert api.get(base + "admin").json()["ready"] == 3
        page.goto(url)
        page.get_by_label("Administración", exact=True).click()
        page.get_by_text("Introducciones y créditos", exact=True).click()
        page.get_by_label("Nombre exacto de la serie").fill("Luna")
        page.get_by_label("Secuencia", exact=True).select_option("credits")
        page.get_by_text("Analizar temporada").click()
        buttons = page.get_by_text("Guardar marca", exact=True)
        expect(buttons).to_have_count(3, timeout=60000)
        if dest := os.getenv("CAPTURE_DIR"):
            buttons.first.scroll_into_view_if_needed()
            page.wait_for_timeout(350)
            page.locator(".detect").filter(has_text="Analizar temporada").screenshot(path=Path(dest)/"detector.png")
        buttons.first.click()
        expect(buttons).to_have_count(2)
        rows = api.get(base + "library").json()
        assert sum(1 for r in rows if (r.get("markers") or {}).get("credits")) == 1
        print(
            "Admin preview, credit detection, individual save and restricted access OK"
        )
    finally:
        server.terminate()
        server.wait()
