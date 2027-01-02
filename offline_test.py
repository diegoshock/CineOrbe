"""Exercise offline playback in an isolated mobile browser with no account."""

import http.server
import subprocess
import tempfile
import threading
import shutil
from pathlib import Path
from playwright.sync_api import sync_playwright

with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
    root = Path(folder)
    shutil.copy("public/sw.js", root)
    (root / "index.html").write_text("<title>Offline test</title>")
    movie = root / "test.webm"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=size=320x180",
            "-t",
            "2",
            "-c:v",
            "libvpx",
            str(movie),
        ],
        check=True,
    )

    def handler(*args):
        return http.server.SimpleHTTPRequestHandler(*args, directory=folder)

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page(viewport=dict(width=390, height=840))
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.evaluate(
            "async()=>{await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready}"
        )
        page.context.set_offline(True)
        page.reload()
        page.get_by_label("Vídeo descargado").set_input_files(movie)
        page.wait_for_function("document.querySelector('video').currentTime>0")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        browser.close()
        server.shutdown()
        print("Offline mobile playback OK")
