"""Generate short, silent episodes locally and verify visual matching and database writes."""

import json
import os
import sqlite3
import subprocess
import tempfile
from pathlib import Path
from intro_scan import scan, match, save, sample


def test():
    Path("media").mkdir()
    db = sqlite3.connect(":memory:")
    db.executescript("""
    CREATE TABLE libraries(root TEXT PRIMARY KEY,kind TEXT);
    INSERT INTO libraries VALUES('Series','series');
    CREATE TABLE catalog(id TEXT PRIMARY KEY,path TEXT,root TEXT,metadata TEXT,stamp TEXT);
    CREATE TABLE guidance(id TEXT PRIMARY KEY,age INTEGER,markers TEXT);
    INSERT INTO guidance VALUES('1',7,'{"credits":[52,59]}');
    INSERT INTO guidance VALUES('2',10,'{"intro":[1,2]}');
    """)
    assert not match([12345] * 80, [12345] * 80)
    for number, offset in enumerate([4, 10, 21, 0], 1):
        path = f"media/{number}.mkv"
        # Deterministic moving pattern, with different lead-in lengths.
        before = f"color=c=blue:s=180x160:r=4:d={offset}"
        intro = "nullsrc=s=180x160:r=4:d=24,geq=lum='128+90*sin(X/14+sin(Y/24+T*2)*4+T*3)':cb=128:cr=128"
        after = f"color=c=black:s=180x160:r=4:d={65-offset-24}"
        src = (
            f"{before}[a];{intro}[b];{after}[c];[a][b][c]concat=n=3:v=1:a=0"
            if offset
            else "color=c=red:s=180x160:r=4:d=65"
        )
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                src,
                "-c:v",
                "mpeg4",
                "-q:v",
                str(number + 2),
                path,
            ],
            check=True,
        )
        db.execute(
            "INSERT INTO catalog VALUES(?,?,'Series',?,'v1')",
            (
                str(number),
                path,
                json.dumps(dict(series="Luna", episode=number, season=1, seconds=65)),
            ),
        )
    Path("chapters.txt").write_text(
        ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=24000\ntitle=Opening Credits\n"
    )
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            "media/1.mkv",
            "-i",
            "chapters.txt",
            "-map_chapters",
            "1",
            "-c",
            "copy",
            "media/marked.mkv",
        ],
        check=True,
    )
    assert sample("media/marked.mkv") == []
    db.commit()
    assert scan(db, False, "Otra") == 0
    assert scan(db) == 2
    assert db.execute("SELECT COUNT(*) FROM guidance").fetchone()[0] == 2
    assert scan(db, True) == 2
    assert scan(db, True) == 0
    rows = {
        r["id"]: (r["age"], json.loads(r["markers"]))
        for r in db.execute("SELECT * FROM guidance")
    }
    assert rows == {
        "1": (7, {"credits": [52, 59], "intro": [4, 28]}),
        "2": (10, {"intro": [1, 2]}),
        "3": (None, {"intro": [21, 45]}),
    }, rows
    # Move the shared pattern to the closing sequence, keeping a short post-credit scene.
    for n, start in enumerate((39, 40, 41), 1):
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                f"color=blue:s=180x160:r=4:d={start}[a];{intro}[b];color=red:s=180x160:r=4:d=2[c];[a][b][c]concat=n=3:v=1:a=0",
                "-c:v",
                "mpeg4",
                f"media/{n}.mkv",
            ],
            check=True,
        )
        db.execute(
            "UPDATE catalog SET metadata=json_set(metadata,'$.seconds',?) WHERE id=?",
            (start + 26, str(n)),
        )
    db.commit()
    report = []
    assert scan(db, credits=True, report=report, only_season=1) == 2
    assert sorted(r["interval"] for r in report) == [[40, 64], [41, 65]], report
    row = db.execute("SELECT * FROM catalog WHERE id='4'").fetchone()
    db.execute("UPDATE catalog SET stamp='v2'")
    db.commit()
    assert not save(db, row, [0, 12])
    Path("media/link.mkv").symlink_to("1.mkv")
    try:
        sample("media/link.mkv")
        raise AssertionError("symlink accepted")
    except ValueError:
        pass
    print(
        "Visual detection, time offsets, static titles, preservation, idempotency and stale inventory OK"
    )


with tempfile.TemporaryDirectory() as tmp:
    here = Path.cwd()
    try:
        os.chdir(tmp)
        test()
    finally:
        os.chdir(here)
