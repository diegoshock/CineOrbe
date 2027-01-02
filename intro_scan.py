"""Local visual intro detection for Cineorbe. Dry run unless --apply is given."""

import argparse
from collections import defaultdict
import json
from pathlib import Path
import sqlite3
import subprocess
import sys

MINIMUM = 16
WINDOW = 180


def sample(path):
    p = Path(path)
    if (
        not p.parts
        or p.parts[0] != "media"
        or ".." in p.parts
        or any(part.is_symlink() for part in [p, *p.parents])
        or not p.is_file()
    ):
        raise ValueError("ruta no disponible")
    chapters = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_chapters", "-of", "json", path],
        timeout=20,
        stderr=subprocess.DEVNULL,
    )
    for chapter in json.loads(chapters).get("chapters", []):
        title = chapter.get("tags", {}).get("title", "").casefold()
        if any(
            word in title
            for word in ("intro", "opening", "cabecera", "apertura", "main titles")
        ):
            return []
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "1",
            "-i",
            path,
            "-t",
            str(WINDOW),
            "-map",
            "0:V:0",
            "-an",
            "-sn",
            "-filter_threads",
            "1",
            "-vf",
            "fps=1,scale=9:8:flags=area,format=gray",
            "-frames:v",
            str(WINDOW),
            "-f",
            "rawvideo",
            "pipe:1",
        ],
        timeout=100,
        stderr=subprocess.DEVNULL,
    )
    prints = []
    for start in range(0, len(raw) - 71, 72):
        frame = raw[start : start + 72]
        # Horizontal luminance differences, excluding nearly blank or flat frames.
        bits = 0
        for n in range(72):
            if n % 9:
                bits = (bits << 1) | (frame[n] > frame[n - 1])
        prints.append(
            bits
            if max(frame) - min(frame) > 32 and 6 <= bits.bit_count() <= 58
            else None
        )
    return prints


def match(a, b):
    """Longest changing scene aligned at a fixed offset, allowing brief cuts."""
    best = None
    for shift in range(MINIMUM - len(a), len(b) - MINIMUM + 1):
        hits = []
        for i in range(max(0, -shift), min(len(a), len(b) - shift)):
            x, y = a[i], b[i + shift]
            if x is None or y is None or (x ^ y).bit_count() > 8:
                continue
            if hits and i - hits[-1] > 3:
                hits = []
            hits.append(i)
            length = i + 1 - hits[0]
            if (
                length < MINIMUM
                or len(hits) < length * 0.82
                or (best and length <= best[0])
            ):
                continue
            # Reject static slates, repeated logos and tiny compression changes.
            changes = sum(
                (a[k] ^ a[j]).bit_count() >= 10 for k, j in zip(hits, hits[1:])
            )
            if changes >= max(5, length // 5):
                best = (length, hits[0], i + 1)
    return best[1:] if best else None


def consensus(frames, references):
    matches = []
    for ref in references:
        hit = match(frames, ref)
        if not hit:
            continue
        for other in matches:
            lo, hi = max(hit[0], other[0]), min(hit[1], other[1])
            if hi - lo >= MINIMUM and hi - lo >= 0.8 * max(
                hit[1] - hit[0], other[1] - other[0]
            ):
                # A match truncated by our sampling window has no known end.
                if hi < len(frames) - 1:
                    return [lo, hi]
        matches.append(hit)


def save(db, row, interval):
    with db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute(
            "SELECT 1 FROM catalog JOIN libraries USING(root) WHERE id=? AND stamp IS ? AND path=? AND kind!='disabled'",
            (row["id"], row["stamp"], row["path"]),
        ).fetchone():
            return False
        return (
            db.execute(
                """INSERT INTO guidance(id,age,markers) VALUES(?,NULL,json_object('intro',json(?)))
          ON CONFLICT(id) DO UPDATE SET markers=json_set(coalesce(guidance.markers,'{}'),'$.intro',json(?))
          WHERE json_type(guidance.markers,'$.intro') IS NULL""",
                (row["id"], json.dumps(interval), json.dumps(interval)),
            ).rowcount
            == 1
        )


def scan(db, apply=False, series=None):
    db.row_factory = sqlite3.Row
    groups = defaultdict(dict)
    rows = db.execute("""SELECT c.id,c.path,c.stamp,c.root,json_type(g.markers,'$.intro') AS existing,
        json_extract(metadata,'$.series') AS show,
        json_extract(metadata,'$.season') AS season,
        json_extract(metadata,'$.episode') AS episode
        FROM catalog c JOIN libraries USING(root) LEFT JOIN guidance g ON g.id=c.id
        WHERE kind!='disabled' AND metadata IS NOT NULL AND json_extract(metadata,'$.seconds')>=60
        ORDER BY c.path""")
    for row in rows:
        name = row["show"]
        if (
            not name
            or not row["episode"]
            or not row["season"]
            or (series and series.casefold() != name.casefold())
        ):
            continue
        groups[row["root"], name, row["season"]].setdefault(row["episode"], row)
    count = 0
    for (_, name, season), episodes in groups.items():
        if len(episodes) < 3:
            continue
        references = {}

        def evaluate(row, frames):
            nonlocal count
            if row["existing"] is not None:
                return
            interval = consensus(
                frames, (v for k, v in references.items() if k != row["id"])
            )
            if not interval:
                return
            if apply and not save(db, row, interval):
                return
            count += 1
            print(
                f'{name} · T{season} E{row["episode"]} · {interval[0]}–{interval[1]} s',
                flush=True,
            )

        for episode in sorted(episodes):
            row = episodes[episode]
            try:
                frames = sample(row["path"])
            except (ValueError, OSError, subprocess.SubprocessError):
                print(
                    f"{name} T{season} E{episode} · no se pudo analizar",
                    file=sys.stderr,
                )
                continue
            if not frames:
                continue
            if len(references) < 5:
                references[row["id"]] = frames
            else:
                evaluate(row, frames)
        for row in episodes.values():
            if row["id"] in references:
                evaluate(row, references[row["id"]])
    return count


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--series", help="Nombre exacto de la serie")
    parser.add_argument(
        "--apply", action="store_true", help="Guardar marcas nuevas en Cineorbe"
    )
    args = parser.parse_args()
    mode = "rw" if args.apply else "ro"
    with sqlite3.connect(
        "file:data/library.db?mode=" + mode, uri=True, timeout=10
    ) as conn:
        n = scan(conn, args.apply, args.series)
    print(f"{n} introducciones " + ("guardadas" if args.apply else "propuestas"))
