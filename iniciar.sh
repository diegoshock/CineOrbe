#!/bin/sh
set -eu
cd "$(dirname "$0")"
for dep in python3 ffmpeg ffprobe; do
    if ! command -v "$dep" >/dev/null 2>&1; then
        echo "Falta $dep. Instala Python 3 y FFmpeg antes de continuar." >&2
        exit 1
    fi
done
if [ ! -f dist/index.html ]; then
    echo "Falta la web. Ejecuta npm ci y npm run build." >&2
    exit 1
fi
if [ -x ./cineorbe ]; then
    exec ./cineorbe
fi
exec cargo run --release --locked
