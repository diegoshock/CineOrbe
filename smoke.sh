#!/usr/bin/env bash
set -eu
root=$PWD
dir=$(mktemp -d)
cd "$dir"
mkdir media data
python3 - <<'MIGRATION'
import sqlite3
with sqlite3.connect("data/library.db") as db:
    db.execute("CREATE TABLE progress(id TEXT PRIMARY KEY,time REAL,updated INTEGER)")
    db.execute("INSERT INTO progress VALUES('legacy',42,123)")
MIGRATION
ln -s "$root/dist" .
ln -s "$root/metadata.py" .
ffmpeg -loglevel error -f lavfi -i testsrc2=size=320x180:rate=24 -f lavfi -i sine -t 3 -c:v libx264 -c:a aac media/Test.S01E02.mp4
echo WEBVTT >media/Test.S01E02.vtt
export CINEORBE_PASSWORD=$(openssl rand -hex 16)
unset TMDB_TOKEN CINEORBE_NETWORK ENCODER
"$root/target/debug/cineorbe" &
server=$!
trap 'kill "$server" || true' EXIT
base=http://127.0.0.1:8080
get(){ curl -fsS -u "cineorbe:$CINEORBE_PASSWORD" "$@"; }
sleep 1
kill -0 "$server"
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/library")" = 401
get "$base/" | grep -q Cineorbe
for i in {1..20}; do
 get "$base/api/library" >list
 grep -q '"episode":2' list && break
 sleep .5
done
id=$(python3 -c 'import json;i=json.load(open("list"))[0];assert i["meta"]["episode"]==2 and i["poster"];print(i["id"])')
python3 - <<'CHECK'
import sqlite3
with sqlite3.connect("data/library.db") as db:
    assert db.execute("SELECT * FROM playback WHERE id='legacy'").fetchone()==(1,'legacy',42,123)
CHECK
get -r 0-99 "$base/media/$id/video" >part
test "$(wc -c <part)" = 100
get "$base/media/$id/subs" | grep WEBVTT
get -H 'Content-Type: application/json' -d 1.5 "$base/api/progress/$id"
get "$base/api/library" | grep -q '"time":1.5'
get -H 'Content-Type: application/json' -d '{}' "$base/api/convert/$id/0"
get "$base/hls/$id-0/index.m3u8" | grep ENDLIST
get "$base/hls/$id-0/index0.ts" >seg.ts
ffprobe -v error -show_streams seg.ts | grep -q codec_name=h264
test "$(get -H 'Content-Type: application/json' -d '"Ana"' "$base/api/profiles")" = 2
get "$base/api/library?profile=2" | grep -q '"time":0.0'
get -H 'Content-Type: application/json' -d 2 "$base/api/progress/$id?profile=2"
get "$base/api/library?profile=2" | grep -q '"time":2.0'
get "$base/api/library?profile=1" | grep -q '"time":1.5'
echo OK
