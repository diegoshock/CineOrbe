#!/bin/sh
set -eu
: "${MOVIES:?Define MOVIES con la ruta de películas del NAS}"
: "${TV:?Define TV con la ruta de series del NAS}"
APPDATA=${APPDATA:-/mnt/user/appdata/cineorbe}
PORT=${PORT:-8097}
for folder in "$MOVIES" "$TV"; do
  test -d "$folder" || { echo "Falta el directorio $folder" >&2; exit 1; }
done
for folder in "$APPDATA/config" "$APPDATA/cache"; do
  if [ ! -d "$folder" ]; then
    mkdir -p "$folder"
    chown 99:100 "$folder"
    chmod 750 "$folder"
  fi
done
docker run -d --pull=never --name Cineorbe --restart unless-stopped \
  --user 99:100 --init --cap-drop ALL --security-opt no-new-privileges \
  -p "${PORT}:8080" -e TMDB_TOKEN -e SCAN_INTERVAL="${SCAN_INTERVAL:-900}" \
  --mount "type=bind,src=$APPDATA/config,dst=/config" \
  --mount "type=bind,src=$APPDATA/cache,dst=/cache" \
  --mount "type=bind,src=$MOVIES,dst=/media/Peliculas,readonly" \
  --mount "type=bind,src=$TV,dst=/media/Series,readonly" \
  cineorbe:engine-0.2
