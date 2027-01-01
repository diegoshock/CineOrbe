#!/usr/bin/env bash
set -eu
root=$PWD
dir=$(mktemp -d)
cd "$dir"
mkdir -p media/Familia data
python3 - <<'MIGRATION'
import sqlite3
with sqlite3.connect("data/library.db") as db:
    db.execute("CREATE TABLE progress(id TEXT PRIMARY KEY,time REAL,updated INTEGER)")
    db.execute("INSERT INTO progress VALUES('legacy',42,123)")
MIGRATION
ln -s "$root/dist" .
ln -s "$root/metadata.py" .
ffmpeg -loglevel error -f lavfi -i testsrc2=size=640x360:rate=24 -f lavfi -i sine -t 18 -c:v libx264 -preset ultrafast -c:a aac media/Test.S01E02.mp4
echo WEBVTT >media/Test.S01E02.vtt
export CINEORBE_PASSWORD=$(openssl rand -hex 16)
unset TMDB_TOKEN CINEORBE_NETWORK ENCODER
"$root/target/debug/cineorbe" &
server=$!
trap 'kill "$server" || true' EXIT
base=http://127.0.0.1:8080
auth(){ curl -sS -b cookies -c cookies -u "cineorbe:$CINEORBE_PASSWORD" "$@"; }
get(){ auth -f "$@"; }
post(){ get -H 'Content-Type: application/json' -d "$1" "$base/api/$2"; }
status(){ auth -o /dev/null -w '%{http_code}' "$@"; }
sleep 1
kill -0 "$server"
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/library")" = 401
get "$base/" | grep -q Cineorbe
test "$(status "$base/api/library")" = 401
pass=$(openssl rand -hex 16)
admin="{\"name\":\"Admin\",\"password\":\"$pass\"}"
post "$admin" setup
test "$(status -H 'Content-Type: application/json' -d "$admin" "$base/api/setup")" = 409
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
get "$base/hls/$id-0/index.m3u8" > manifest
grep -q PLAYLIST-TYPE:EVENT manifest
if ! grep -q ENDLIST manifest; then echo "HLS disponible durante la conversión"; fi
get "$base/hls/$id-0/index0.ts" >seg.ts
ffprobe -v error -show_streams seg.ts | grep -q codec_name=h264
for i in {1..120}; do
 get "$base/hls/$id-0/index.m3u8" >manifest
 grep -q ENDLIST manifest && break
 sleep .5
done
grep -q ENDLIST manifest
cp media/Test.S01E02.mp4 media/Familia/Infantil.mp4
post "{}" scan
for i in {1..50}; do
 get "$base/api/library" | grep -q Infantil && break
 sleep .2
done
child="{\"name\":\"Ana\",\"id\":0,\"folder\":\"Familia\",\"password\":\"$pass\"}"
test "$(post "$child" admin)" = 2
cp cookies admin.cookies
post '{}' logout
test "$(status "$base/api/library")" = 401
test "$(curl -sS -u "cineorbe:$CINEORBE_PASSWORD" -b admin.cookies -o /dev/null -w '%{http_code}' "$base/api/admin")" = 401
post "{\"id\":2,\"password\":\"$pass\"}" login
get "$base/api/library?profile=1" >list
kid=$(python3 -c 'import json; i,=json.load(open("list"));assert i["folder"]=="Familia" and not i["time"];print(i["id"])')
test "$(status "$base/api/admin")" = 403
for path in "media/$id/video" "media/$id/subs" "assets-media/$id.jpg" "hls/$id-0/index.m3u8" "hls/$id-0/index0.ts"; do
 test "$(status "$base/$path")" = 404
done
test "$(status -H 'Content-Type: application/json' -d 1 "$base/api/progress/$id")" = 404
test "$(status -H 'Content-Type: application/json' -d '{}' "$base/api/convert/$id/0")" = 404
test "$(status -H 'X-Cineorbe: upload' --data-binary @part "$base/api/upload/test.mp4")" = 403
post 2 "progress/$kid"
get "$base/api/library" | grep -q '"time":2.0'
post "{\"id\":1,\"password\":\"$pass\"}" login
get "$base/api/library" | grep -q '"time":1.5'
# Logical groups must leave physical access boundaries intact.
post '{"roots":["Familia",""],"kind":"auto","label":"Unidas","locale":"es-CL"}' libraries
post '{"collection":"Fin de semana"}' "items/$kid"
post '{"watched":true}' "items/$kid"
post '{"external":"tmdb:123"}' "items/$kid"
get "$base/api/library" >list
python3 - <<'CHECK'
import json
items=json.load(open("list"))
assert len(items)==2 and all(i["library"]=="Unidas" for i in items)
film=next(i for i in items if i["folder"])
assert film["lists"]==["Fin de semana"] and film["updated"] and not film["time"]
assert film["external"]=="tmdb:123"
CHECK
post "{\"id\":2,\"password\":\"$pass\"}" login
get "$base/api/library" >list
python3 -c 'import json; i,=json.load(open("list"));assert i["folder"]=="Familia" and i["time"]==2 and not i["lists"]'
test "$(status -H 'Content-Type: application/json' -d '{"external":"tt1234567"}' "$base/api/items/$kid")" = 403
post "{\"id\":1,\"password\":\"$pass\"}" login
post '{"watched":false}' "items/$kid"
post '{"previous":"Unidas","roots":[]}' libraries
test "$(get "$base/api/library")" = '[]'
test "$(status "$base/media/$kid/video")" = 404
test -s media/Familia/Infantil.mp4
post '{"roots":["Familia"],"label":"Cine","kind":"movie"}' libraries
get "$base/api/library" >list
python3 -c 'import json; i,=json.load(open("list"));assert not i["updated"] and i["lists"]==["Fin de semana"]'
echo OK
# A family account must not bypass a rating via a known stream URL.
post '{"roots":["","Familia"],"label":"Grupo","kind":"auto"}' libraries
post '{"guidance":{"age":7,"intro":[0,15],"credits":[16,18]}}' "items/$kid"
post '{"avatar":3,"color":"#8647de","hidden":["hero"],"tv":true}' preferences
post "{\"id\":2,\"name\":\"Ana\",\"folder\":\"\",\"password\":\"\",\"limit\":9,\"pin\":\"0964\"}" admin
post '{}' logout
test "$(status -H 'Content-Type: application/json' -d "{\"id\":2,\"password\":\"$pass\",\"pin\":\"1111\"}" "$base/api/login")" = 401
post "{\"id\":2,\"password\":\"$pass\",\"pin\":\"0964\"}" login
test "$(get "$base/api/preferences")" = '{}'
get "$base/api/library" >list
python3 -c 'import json; i,=json.load(open("list"));assert i["age"]==7 and i["markers"]["intro"]==[0,15]'
test "$(status -H 'Content-Type: application/json' -d '{"guidance":{"age":0}}' "$base/api/items/$kid")" = 403
for path in "media/$id/video" "assets-media/$id.jpg" "hls/$id-0/index.m3u8" "api/tracks/$id" "api/subtitles/$id/e0"; do
 test "$(status "$base/$path")" = 404
done
post "{\"id\":1,\"password\":\"$pass\"}" login
get "$base/api/preferences" | grep -q '#8647de'
post '{"guidance":{"age":12}}' "items/$kid"
post "{\"id\":2,\"password\":\"$pass\",\"pin\":\"0964\"}" login
test "$(get "$base/api/library")" = '[]'
test "$(status "$base/media/$kid/video")" = 404
echo "Family access and PIN OK"
