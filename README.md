# Cineorbe
Tus películas, tu mundo, tus reglas.

Prototipo local de un servidor multimedia personal. Incluye un cliente web responsive, Axum, SQLite y un auxiliar Python para FFprobe, miniaturas y TMDB.

## Inicio local

Requiere Rust estable con Cargo, compilador C, Node 24 con npm, Python 3, FFmpeg con libx264 y FFprobe en PATH.

```sh
npm ci
npm run build
cargo build --locked
npm test
cargo run --locked
```

Abre el puerto 8080 en la máquina del servidor. Copia vídeos de confianza en media/ y pulsa Actualizar. Se admiten MP4, MKV, WebM, MOV, AVI y M4V. Para series usa nombres como Viaje.S02E03.mkv. Para subtítulos añade Viaje.S02E03.vtt. El servidor recorre subdirectorios, sin seguir enlaces simbólicos. La web refresca cada 30 segundos y el análisis en segundo plano vuelve a buscar archivos cada minuto.

El servidor local escucha en 127.0.0.1 sin contraseña por defecto. Para activar HTTP Basic define CINEORBE_PASSWORD con al menos 12 bytes y usa el nombre cineorbe. CINEORBE_NETWORK=1 junto con esa contraseña permite escuchar en todas las interfaces. Usa solo en redes aisladas con TLS mediante un proxy o VPN. No expongas el puerto directamente a Internet. Los perfiles familiares comparten acceso a todos los vídeos. Cada uno tiene su propio historial. Cualquier persona con acceso puede cambiar de perfil. El historial anterior queda en Principal.

## Docker Compose en Linux

Define CINEORBE_PASSWORD en el entorno o en .env sin versionarlo. El contenedor escribe en data/ y lee media/ en modo de solo lectura.

```sh
mkdir -p media data
CINEORBE_UID=$(id -u) CINEORBE_GID=$(id -g) docker compose up --build
```

El puerto publicado se limita a la máquina local.

## Reproducción y datos

La reproducción directa depende de los códecs del navegador. Elige una pista y pulsa Convertir a HLS si necesitas H.264/AAC. El servidor procesa un archivo completo a la vez, con dos hilos de codificación y una sola calidad. Espera a que termine. Para probar NVENC en una máquina compatible usa ENCODER=h264_nvenc en ejecución nativa. No hay detección de GPU.

El progreso se guarda en data/library.db. Mover o modificar un vídeo cambia su identificador. Con el servidor detenido puedes retirar conversiones de data/hls y temporales data/tmp-* para recuperar espacio. No hay limpieza automática.

TMDB_TOKEN es opcional. Al definirlo, el auxiliar consulta títulos en TMDB y descarga carteles durante el primer análisis. Sin token, genera imágenes locales. Para repetir una búsqueda retira los archivos correspondientes de data/assets con el servidor detenido. Este producto utiliza la API de TMDB pero no está respaldado ni certificado por TMDB. Consulta las condiciones de atribución antes de distribuirlo.

## API

- GET /api/library devuelve títulos, carpetas, pistas, duración y progreso.
- GET /media/{id}/video admite Range. GET /media/{id}/subs devuelve WebVTT.
- POST /api/progress/{id} recibe un número JSON en segundos.
- POST /api/convert/{id}/{audio} recibe {} como JSON y devuelve la ruta HLS como cadena JSON. El índice de audio empieza en cero. Devuelve 429 si ya está convirtiendo.

npm test requiere Bash, curl, OpenSSL y el puerto 8080 libre. Usa una carpeta temporal y un vídeo sintético. No modifica la biblioteca personal.

## Pendiente

Cuentas individuales, asistente gráfico de configuración, streaming adaptativo en tiempo real, gestión de cuotas, acceso remoto integrado, clientes nativos de escritorio, móvil y TV, Chromecast y extensiones.

La prueba opcional `python3 browser_test.py` usa Playwright para Python y Chromium. Comprueba el flujo móvil, la reanudación en la biblioteca y la agrupación automática. Puede tardar más de un minuto por el intervalo de escaneo.

Si el entorno usa una CA interna de confianza, puedes compilar con `docker build --secret id=ca,src=/etc/ssl/certs/ca-certificates.crt -t cineorbe:local .` para pasar el paquete de certificados de Debian a los pasos de descarga.

## Perfiles familiares

Usa **+ Perfil** para crear un perfil y el selector de la cabecera para cambiarlo. El navegador recuerda tu elección. Todos los perfiles comparten la contraseña del servidor y cualquiera puede consultar los demás historiales. No hay PIN ni control parental.

En el primer arranque se migra el historial compartido al perfil Principal en una transacción de SQLite. Antes de actualizar una instalación existente, detén el servidor y guarda una copia de data/library.db para poder volver a la versión anterior.

- GET /api/profiles devuelve los perfiles.
- POST /api/profiles recibe el nombre como cadena JSON de hasta 32 caracteres y devuelve el identificador.
- GET /api/library y POST /api/progress/{id} aceptan el parámetro de consulta profile con el identificador numérico. Si se omite se usa Principal.
