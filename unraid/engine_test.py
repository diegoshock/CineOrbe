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

IMAGE = os.getenv("TEST_IMAGE", "cineorbe:engine-0.3")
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
    films.mkdir()
    series.mkdir(parents=True)
    clip = films / "Cumbre.webm"
    subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","testsrc2=size=320x180:rate=15",
                    "-t","8","-c:v","libvpx","-deadline","realtime",str(clip)],check=True)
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
        for first in [True, False]:
            cid=docker("run","--rm","-d","--pull=never","--init","--user","99:100",
                       "--security-opt","no-new-privileges","--cap-drop","ALL",
                       "-p","127.0.0.1::8080","-v",config+":/config","-v","/cache",
                       "-v",str(root/"Movies")+":/media/Peliculas:ro",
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
                page.locator(".signin button").click()
                page.get_by_label("Administración").wait_for()
                wait_for(lambda: api.get(url+"/api/admin").json()["ready"]==7)
                items=api.get(url+"/api/library").json()
                film=next(i for i in items if i["title"]=="Cumbre")
                assert film["meta"]["genres"]==["Aventura"]
                assert [i["meta"]["episode"] for i in items if i["kind"]=="series"]==[1,2]
                assert api.post(url+"/api/upload/blocked.mp4",data="test").status==403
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
                else:
                    assert film["favorite"] and film["time"]==2 and film["library"]=="Cine"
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
