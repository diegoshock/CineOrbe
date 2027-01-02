"""Isolated large catalog test. No real media or external requests."""

import json, os, secrets, shutil, sqlite3, subprocess, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path.cwd()
url = "http://127.0.0.1:8080"
env = {
    k: v
    for k, v in os.environ.items()
    if k
    not in {"CINEORBE_PASSWORD", "CINEORBE_ENGINE", "TMDB_TOKEN", "CINEORBE_NETWORK"}
}
with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
    work = Path(temp)
    (work / "dist").symlink_to(root / "dist")
    server = subprocess.Popen([root / "target/debug/cineorbe"], cwd=temp, env=env)
    try:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page()
        api = page.request
        assert api.post(
            url + "/api/setup",
            data={"name": "Principal", "password": secrets.token_hex(16)},
        ).ok
        with sqlite3.connect(work / "data/library.db") as db:
            db.execute("INSERT INTO libraries VALUES('Movies','Cine','movie')")
            db.executemany(
                "INSERT INTO catalog(id,path,root,added,metadata,stamp) VALUES(?,?,'Movies',1,?,'test')",
                (
                    (
                        str(i),
                        f"media/Movies/{i}.mp4",
                        json.dumps(
                            {
                                "title": f"Película {i:05}",
                                "year": "2025",
                                "genres": ["Drama"],
                                "overview": "Una aventura. " * 20,
                            }
                        ),
                    )
                    for i in range(5000)
                ),
            )
        start = time.monotonic()
        initial = api.get(url + "/api/library")
        assert len(initial.json()) == 5000
        second = api.get(
            url + "/api/library",
            headers={"If-None-Match": initial.headers.get("etag", "")},
        )
        print(
            f"5000 entries: initial={len(initial.body())}, repeat={len(second.body())}, status={second.status}, elapsed={time.monotonic()-start:.2f}s",
            flush=True,
        )
        assert second.status == 304 and not second.body()
        # Concurrent warm catalog refreshes from authenticated clients.
        page.goto(url+"/icon.svg")
        results = page.evaluate("""async ({tag}) => {
          return Promise.all(Array.from({length:32}, async ()=>{
            const r=await fetch('/api/library',{headers:{'If-None-Match':tag}});
            return [r.status,(await r.arrayBuffer()).byteLength];
          }));
        }""", {"tag":initial.headers["etag"]})
        assert results == [[304,0]]*32, results
        print("32 concurrent catalog refreshes OK")
        assert (
            api.post(
                url + "/api/scan", data={}, headers={"Sec-Fetch-Site": "cross-site"}
            ).status
            == 403
        )
        assert api.post(url + "/api/scan", data={}).ok
        for _ in range(100):
            state = api.get(url + "/api/operations").json()["inventory"]
            if state.get("offline") == ["Movies"] and state.get("errors") == 1:
                break
            time.sleep(0.1)
        else:
            raise AssertionError(state)
        assert (
            api.get(
                url + "/api/library", headers={"If-None-Match": initial.headers["etag"]}
            ).status
            == 304
        )
        with sqlite3.connect(work / "data/library.db") as db:
            db.execute("INSERT INTO favorites VALUES(1,'4999')")
        changed = api.get(
            url + "/api/library", headers={"If-None-Match": initial.headers["etag"]}
        )
        assert (
            changed.status == 200 and changed.headers["etag"] != initial.headers["etag"]
        )
        assert sum(i["favorite"] for i in changed.json()) == 1
        page.goto(url)
        page.locator(".grid button").first.wait_for()
        print("initial cards:", page.locator(".grid button").count(), flush=True)
        assert page.locator(".grid button").count() < 150
        with page.expect_response(lambda r: "/api/library" in r.url) as cached:
            page.get_by_label("Actualizar", exact=True).click()
        assert cached.value.status == 304
        expect(page.locator(".hero")).to_be_visible()
        page.get_by_role("button", name="Películas", exact=True).click()
        expect(page.locator(".grid button:not(.moreTitles)")).to_have_count(96)
        page.locator(".moreTitles").click()
        expect(page.locator(".grid button:not(.moreTitles)")).to_have_count(192)
        page.get_by_label("Buscar", exact=True).click()
        page.get_by_label("Búsqueda global", exact=True).fill("04999")
        expect(page.locator(".grid button")).to_have_count(1)
        print("Search, paging, offline retention and revision invalidation OK")
        browser.close()
    finally:
        server.terminate()
        server.wait()
