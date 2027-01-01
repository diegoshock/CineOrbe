#!/bin/bash
# Prepara la plantilla de Docker Manager. No modifica contenedores ni mueve datos.
set -euo pipefail
umask 077
fail() { echo "$*" >&2; exit 1; }
ask_path() {
    local label=$1 path=$2 input
    if [[ -t 0 ]]; then
        read -r -p "$label [$path] " input
        path=${input:-$path}
    fi
    [[ "$path" == /mnt/* && -d "$path" ]] || fail "No existe el directorio $path. Revisa las mayúsculas."
    [[ "$path" != *$'\n'* && "$path" != *$'\r'* ]] || fail "Ruta no válida"
    printf '%s' "${path%/}"
}
pool=$(ask_path "Pool de caché" "${POOL:-/mnt/cache}")
mountpoint -q "$pool" || fail "El pool $pool no está montado. No se crearán carpetas."
movies=$(ask_path "Películas" "${MOVIES:-/mnt/user/MultiMedia/Peliculas}")
tv=$(ask_path "Series" "${TV:-/mnt/user/MultiMedia/Series}")
[[ ! "$movies" -ef "$tv" ]] || fail "Selecciona dos carpetas diferentes."
music=${MUSIC-/mnt/user/MultiMedia/Musica}
if [[ -d "$music" ]]; then
    music=$(ask_path "Música" "$music")
    [[ ! "$music" -ef "$movies" && ! "$music" -ef "$tv" ]] || fail "La ruta de música debe ser distinta."
elif [[ -n ${MUSIC:-} ]]; then
    fail "No existe la ruta MUSIC"
else
    music=""
fi
base="$pool/appdata/cineorbe"
old=/mnt/user/appdata/cineorbe/config/library.db
if [[ -f "$old" && ! -f "$base/config/library.db" ]]; then
    fail "Hay una biblioteca anterior en $old. Detén Cineorbe, respalda la configuración y comprueba su ubicación antes de cambiar de pool."
fi
dir=/boot/config/plugins/dockerMan/templates-user
mkdir -p "$dir"
target="$dir/my-Cineorbe.xml"
tmp=$(mktemp "$dir/.cineorbe-XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
curl -fsSL https://raw.githubusercontent.com/diegoshock/CineOrbe/docker-engine/unraid/my-Cineorbe.xml -o "$tmp"
grep -q '</Container>' "$tmp" || fail "No se recibió una plantilla válida."
set_path() {
    local escaped
    escaped=$(printf '%s' "$2" | sed 's/\&/\&amp;/g;s/</\&lt;/g;s/>/\&gt;/g;s/"/\&quot;/g' | sed 's/[\\&|]/\\&/g')
    grep -q "Target=\"$1\"" "$tmp" || fail "Falta el montaje $1"
    sed -i "\#Target=\"$1\"# { s|Default=\"[^\"]*\"|Default=\"$escaped\"|; s|>[^<]*</Config>|>$escaped</Config>|; }" "$tmp"
}
set_path /config "$base/config"
set_path /cache "$base/cache"
set_path /media/Peliculas "$movies"
set_path /media/Series "$tv"
if [[ -n "$music" ]]; then
    set_path /media/Musica "$music"
else
    sed -i '\#Target="/media/Musica"#d' "$tmp"
fi
for path in "$base/config" "$base/cache"; do
    if [[ ! -d "$path" ]]; then
        mkdir -p "$path"
        chown 99:100 "$path"
        chmod 750 "$path"
    fi
done
if [[ -f "$target" ]]; then
    cp "$target" "$target.$(date +%Y%m%d-%H%M%S).bak"
fi
mv "$tmp" "$target"
echo "Plantilla lista en $target"
echo "Revisa los montajes en Docker → Add Container → Cineorbe antes de aplicar."
