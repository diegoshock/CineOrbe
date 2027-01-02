"""Run with Python, Playwright, Chromium, Docker Engine and FFmpeg on the test host."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import time
from playwright.sync_api import sync_playwright

IMAGE = os.getenv("TEST_IMAGE", "cineorbe:engine-3.0-beta.1")
FIRST_IMAGE = os.getenv("UPGRADE_FROM", IMAGE)


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def wait_for(check, seconds=90):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(1)
    raise TimeoutError(check)


def fixtures(root):
    films = root / "Movies"
    series = root / "TV" / "Exploradores" / "Season 01"
    music=root/"Music"
    music.mkdir()
    subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","anullsrc","-t","30","-metadata","title=Alba","-metadata","artist=Norte","-metadata","track=3/9",str(music/"03.flac")],check=True)
    films.mkdir()
    series.mkdir(parents=True)
    clip = films / "Cumbre.webm"
    subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","testsrc2=size=320x180:rate=15",
                    "-t","8","-c:v","libvpx","-deadline","realtime",str(clip)],check=True)
    clip.with_suffix(".es.srt").write_text("1\n00:00:01,000 --> 00:00:04,000\nCumbre\n")
    clip.with_suffix(".nfo").write_text("<movie><title>Cumbre</title><year>2025</year><genre>Aventura</genre><plot>Una expedición por los Andes en busca de un paso perdido entre glaciares.</plot></movie>")
    for title in ["Mar abierto","Órbita","En la niebla","El lago"]:
        shutil.copy(clip, films / (title+".webm"))
    for n in [1,2]:
        shutil.copy(clip,series / f"Exploradores.S01E0{n}.webm")
    for item in root.rglob("*"):
        item.chmod(0o755 if item.is_dir() else 0o644)


def test(root, browser):
    fixtures(root)
    password=secrets.token_hex(16)
    config=docker("volume","create")
    try:
        for stage in range(3):
            first=stage==0
            cid=docker("run","--rm","-d","--pull=never","--init","--user","99:100",
                       "--security-opt","no-new-privileges","--cap-drop","ALL",
                       "-p","127.0.0.1::8080","-v",config+":/config","-v","/cache",
                       "-v",str(root/"Movies")+":/media/Peliculas:ro",
                       "-v",str(root/"Music")+":/media/Musica:ro",
                       "-v",str(root/"TV")+":/media/Series:ro",FIRST_IMAGE if first else IMAGE)
            try:
                url="http://"+docker("port",cid,"8080/tcp")
                page=browser.new_page(viewport={"width":1360,"height":900})
                page.goto(url,timeout=45000)
                api=page.request
                assert api.get(url+"/health").ok
                assert api.get(url+"/api/library").status==401
                if first:
                    assert api.post(url+"/api/setup",data={"key":"invalid","name":"Prueba","password":password}).status==403
                    page.locator('input[name=key]').fill(docker("exec",cid,"cat","/config/setup-key"))
                page.locator("input[name=password]").fill(password)
                page.locator(".signin button[type=submit]").click()
                page.get_by_label("Administración").wait_for()
                wait_for(lambda: api.get(url+"/api/admin").json()["ready"]==8 and not api.get(url+"/api/admin").json()["scanning"])
                items=api.get(url+"/api/library").json()
                film=next(i for i in items if i["title"]=="Cumbre")
                assert film["meta"]["genres"]==["Aventura"]
                assert [i["meta"]["episode"] for i in items if i["kind"]=="series"]==[1,2]
                assert api.post(url+"/api/upload/blocked.mp4",data="test").status==403
                if not first:
                    diag=api.get(url+"/api/operations").json()
                    assert diag["version"]=="3.0.0-beta.1" and diag["readonly"]
                    assert diag["inventory"]["files"]==8
                    tag=api.get(url+"/api/library").headers["etag"]
                    assert api.get(url+"/api/library",headers={"If-None-Match":tag}).status==304
                    song=next(i for i in items if i["title"]=="Alba")
                    assert song["meta"]["track"]==3 and song["kind"]=="music"
                    page.get_by_role("button",name="Música",exact=True).click()
                    page.get_by_text("Reproducir todo",exact=True).click()
                    page.wait_for_function("document.querySelector('audio')?.currentTime>0")
                    page.get_by_role("button",name="Inicio",exact=True).click()
                    assert page.locator("audio").evaluate("el=>!el.paused")
                    page.get_by_label("Cerrar reproductor de música").click()
                    print("Version, inventory, conditional catalog and persistent music OK",flush=True)
                if first:
                    assert api.post(url+"/api/libraries",data={"root":"Peliculas","label":"Cine","kind":"movie"}).ok
                    assert api.post(url+"/api/favorites/"+film["id"],data="true",headers={"Content-Type":"application/json"}).ok
                    assert api.post(url+"/api/progress/"+film["id"],data="2",headers={"Content-Type":"application/json"}).ok
                    response=api.post(url+"/api/convert/"+film["id"]+"/0",data={"height":720})
                    assert response.ok,response.status
                    assert api.get(url+response.json()).ok
                    page.reload()
                    page.get_by_role("button",name="Series",exact=True).click()
                    page.locator(".grid button").click()
                    assert page.locator(".episode").count()==2
                    page.locator(".episode").first.click()
                    page.wait_for_function('document.querySelector("video")?.currentTime>0.5')
                    page.get_by_text("Siguiente ·",exact=False).click()
                    page.wait_for_function('document.querySelector("video")?.currentTime>0.5')
                    wait_for(lambda:docker("inspect","-f","{{.State.Health.Status}}",cid)=="healthy")
                    print("Engine healthy, setup, permissions, NFO, HLS, series and next episode OK",flush=True)
                elif stage==2:
                    dashboard=api.get(url+"/api/operations").json()
                    assert not dashboard["pending"]
                    assert any(b["name"].startswith("previa-") for b in dashboard["backups"])
                    assert dashboard["scan"]==1200 and len(dashboard["devices"])==1
                    assert film["favorite"] and film["library"]=="Cine" and film["time"]==2
                    assert film["meta"]["saga"]=="Horizontes"
                    assert api.get(url+"/api/progress/"+film["id"]).json()["marks"]==[1]
                    assert api.get(url+"/api/family").json()["wishes"][0]["title"]=="Horizonte"
                    assert api.get(url+"/api/art/"+film["id"]+"/poster").body()==poster
                    print("Custom poster and metadata restored",flush=True)
                    print("Restore and pre-restore snapshot verified in third container",flush=True)
                else:
                    assert film["favorite"] and film["time"]==2 and film["library"]=="Cine"
                    ops=url+"/api/operations"
                    assert api.post(ops,data={"action":"schedule","scan":1200,"hours":12}).ok
                    poster=api.get(url+"/api/preview/"+film["id"]+"/1").body()
                    art=url+"/api/art/"+film["id"]+"/poster"
                    edits=url+"/api/items/"+film["id"]
                    assert api.post(art,data=poster).ok
                    assert api.post(edits,data={"edits":{"saga":"Horizontes"}}).ok
                    assert api.post(url+"/api/bookmarks/"+film["id"],data={"second":1,"remove":False}).ok
                    assert api.post(url+"/api/family",data={"action":"request","kind":"Serie","title":"Horizonte"}).ok
                    assert api.post(ops,data={"action":"backup"}).ok
                    assert api.post(art,data=b"").ok
                    assert api.post(edits,data={"edits":{}}).ok
                    state=api.get(ops).json()
                    assert len(state["metrics"]["disks"])==2
                    assert api.post(ops,data={"action":"schedule","scan":900,"hours":0}).ok
                    assert api.post(ops,data={"action":"restore","name":state["backups"][0]["name"]}).ok
                    page.get_by_label("Personalizar",exact=True).click()
                    page.get_by_label("Avatar 3",exact=True).click()
                    page.get_by_label("Océano",exact=True).click()
                    page.get_by_text("Guardar preferencias",exact=True).click()
                    page.locator(".prefs").wait_for(state="hidden")
                    assert api.get(url+"/api/preferences").json()["avatar"]==2
                    assert api.post(url+"/api/items/"+film["id"],data={"guidance":{"age":7,"intro":[0,3]}}).ok
                    page.reload()
                    page.get_by_role("button",name="Películas",exact=True).click()
                    page.locator(".grid button",has_text="Cumbre").click()
                    page.locator(".sheet .primary").click()
                    page.get_by_role("button",name="Saltar introducción").click()
                    page.wait_for_function('document.querySelector("video")?.currentTime>=3')
                    preview=api.get(url+"/api/preview/"+film["id"]+"/2")
                    assert preview.ok and preview.body().startswith(bytes.fromhex("ffd8"))
                    assert "no-store" in preview.headers["cache-control"]
                    print("Preferences and skip controls OK",flush=True)
                    tracks=api.get(url+"/api/tracks/"+film["id"]).json()
                    sub=tracks["subtitles"][0]["key"]
                    assert "Cumbre" in api.get(url+"/api/subtitles/"+film["id"]+"/"+sub).text()
                    assert api.get(url+"/api/admin").json()["encoder"]=="libx264"
                    manifest=api.post(url+"/api/convert/"+film["id"]+"/0",data={"mode":"auto"}).json()
                    assert "v360.m3u8" in api.get(url+manifest).text()
                    assert "v360-0.ts" in api.get(url+manifest.replace("index","v360")).text()
                    encoders=docker("exec",cid,"ffmpeg","-hide_banner","-encoders")
                    assert "h264_vaapi" in encoders and "h264_nvenc" in encoders
                    print("Adaptive HLS, subtitles, CPU fallback and FFmpeg encoder list OK",flush=True)
                    print("New container with persisted account, favorite, progress and library OK",flush=True)
                page.close()
            except Exception:
                print(docker("logs",cid))
                raise
            finally:
                docker("stop","-t","3",cid)
                # --rm can release mounted volumes after docker stop returns.
                wait_for(lambda: not docker("ps","-aq","--filter","id="+cid))
    finally:
        docker("volume","rm",config)


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as d, sync_playwright() as pw:
        chromium=pw.chromium.launch(executable_path=shutil.which("chromium"))
        test(Path(d),chromium)
        chromium.close()
