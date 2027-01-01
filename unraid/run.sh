#!/bin/sh
set -eu
POOL=${POOL:-/mnt/cache}
mountpoint -q "$POOL" || { echo "Pool no montado: $POOL" >&2; exit 1; }
MOVIES=${MOVIES:-/mnt/user/MultiMedia/Peliculas}
TV=${TV:-/mnt/user/MultiMedia/Series}
APPDATA=${APPDATA:-$POOL/appdata/cineorbe}
if [ -f /mnt/user/appdata/cineorbe/config/library.db ] && [ ! -f "$APPDATA/config/library.db" ]; then
  echo "Comprueba la ubicación de la configuración anterior antes de cambiar de pool." >&2
  exit 1
fi
PORT=${PORT:-18473}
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
MUSIC=${MUSIC-/mnt/user/MultiMedia/Musica}
set --
if [ -d "$MUSIC" ]; then
  set -- --mount "type=bind,src=$MUSIC,dst=/media/Musica,readonly"
fi
docker run -d --pull=never --name Cineorbe --restart unless-stopped \
  --user 99:100 --init --cap-drop ALL --security-opt no-new-privileges \
  -p "${PORT}:8080" -e TMDB_TOKEN -e SCAN_INTERVAL="${SCAN_INTERVAL:-900}" \
  --mount "type=bind,src=$APPDATA/config,dst=/config" \
  --mount "type=bind,src=$APPDATA/cache,dst=/cache" \
  --mount "type=bind,src=$MOVIES,dst=/media/Peliculas,readonly" \
  --mount "type=bind,src=$TV,dst=/media/Series,readonly" \
  "$@" cineorbe:engine-1.1
