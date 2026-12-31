# Cineorbe

Tus películas, tu mundo, tus reglas.

Servidor multimedia doméstico en Rust con interfaz en español. Esta versión está pensada para uso local. No publiques el puerto 8080 directamente en Internet.

## Paquete compilado de Linux

Descomprime el paquete en una carpeta donde puedas escribir. Se ha compilado en Debian 13 para x86_64. Necesitas Python 3, FFmpeg con libx264 y FFprobe en PATH. En Debian puedes instalar las dependencias con `sudo apt install python3 ffmpeg`. Abre una terminal en la carpeta y ejecuta `sh iniciar.sh`. Mantén la terminal abierta mientras usas el servidor. Para detenerlo pulsa Ctrl+C.

## Primera sesión

1. En la misma máquina, abre `http://127.0.0.1:8080`. Configura primero el administrador en una máquina de confianza. Quien complete ese paso tendrá el control de la biblioteca. Usa una contraseña de entre 10 y 128 caracteres y guárdala de forma segura. No hay recuperación por correo.
2. Pulsa **Importar vídeos** o entra en **Administración** con el engranaje. Puedes seleccionar varios archivos de confianza. Se copian uno por uno en `media/Importados`, sin reemplazar archivos existentes. El límite es de 32 GiB por vídeo. Hace falta espacio para la copia y un sistema de archivos con enlaces duros. El navegador debe permanecer abierto durante la importación.
3. También puedes copiar archivos o montar carpetas bajo `media/`. No se siguen enlaces simbólicos. Se admiten MP4, MKV, WebM, AVI, M4V y MOV. Usa nombres como `Viaje.S02E03.mkv` y coloca los subtítulos WebVTT en `Viaje.S02E03.vtt`. El panel permite solicitar un análisis. La web se actualiza cada 30 segundos y el servidor busca metadatos pendientes cada minuto.
4. Para dar acceso limitado, crea por ejemplo `media/Familia` y coloca allí los vídeos permitidos. En **Cuentas y permisos**, elige **Crear cuenta**, escribe un nombre y una contraseña y selecciona **Solo Familia**. La restricción incluye las subcarpetas. No se filtra por clasificación de edad. El acceso a **Importados** incluye todo lo subido por el navegador.
5. Cierra sesión con el icono de salida para cambiar de cuenta. La sesión dura 12 horas. Solo el administrador puede importar, analizar o editar cuentas. Modificar una cuenta revoca sus sesiones. La pantalla de acceso muestra los nombres de las cuentas habilitadas.

### Actualizar desde la versión de perfiles

Detén el servidor y guarda una copia de `data/` y `media/`. Conserva esas carpetas al cambiar de versión. El asistente asigna al administrador el historial de Principal. Las demás cuentas conservan su historial y quedan desactivadas hasta que el administrador seleccione cada una en el panel, le asigne una contraseña y confirme el acceso. No mezcles ejecutables de distintas versiones con la misma base de datos.

## Compilar desde el código

Requiere Rust estable, compilador C, Node 24, npm y las dependencias de reproducción anteriores.

```sh
npm ci
npm run build
cargo build --locked
npm test
sh iniciar.sh
```

La prueba de integración usa Bash, curl, OpenSSL, FFmpeg y un directorio temporal. Para probar la interfaz ejecuta `python3 browser_test.py` con Playwright para Python y Chromium instalados. Ambas pruebas requieren el puerto 8080 libre y se ejecutan por separado.

## Docker Compose en Linux

Define `CINEORBE_PASSWORD` en el entorno o en un archivo .env privado con al menos 12 bytes. Esta contraseña sirve para HTTP Basic, una protección adicional del contenedor con el usuario `cineorbe`. El asistente de cuentas se abre después. Usa una contraseña distinta para el administrador.

```sh
mkdir -p media/Importados data
CINEORBE_UID=$(id -u) CINEORBE_GID=$(id -g) docker compose up --build
```

Compose publica el servicio solo en la interfaz local. Monta media en modo de solo lectura salvo Importados. En ejecución nativa se escucha en 127.0.0.1 por defecto. Solo al definir tanto CINEORBE_PASSWORD como CINEORBE_NETWORK=1 se escucha en todas las interfaces. Si usas una red privada, protege el tráfico mediante VPN o TLS y configura CINEORBE_SECURE=1 para cookies exclusivas de HTTPS cuando corresponda. Con una CA interna en Debian puedes pasar el almacén de confianza al compilar con `docker build --secret id=ca,src=/etc/ssl/certs/ca-certificates.crt -t cineorbe:local .`.

## Reproducción

La reproducción directa usa los códecs del navegador. Si no reconoce el formato, selecciona el audio y pulsa **Convertir a HLS**. FFmpeg produce H.264/AAC en segmentos de tres segundos. Puedes empezar a ver los segmentos ya preparados mientras se convierten los siguientes. Al reanudar, espera a que se alcance tu posición. Solo hay una conversión simultánea y una calidad. La conversión continúa aunque salgas del reproductor y puede consumir bastante espacio. Para probar NVENC en un equipo compatible define ENCODER=h264_nvenc en ejecución nativa.

Los datos de las cuentas y el progreso se conservan en data/library.db. Mover o modificar un archivo cambia su identificador. Con el servidor detenido puedes retirar las conversiones de data/hls y los temporales data/tmp-*. No hay limpieza automática.

TMDB_TOKEN es opcional. Al definirlo, se envían títulos a TMDB para descargar fichas, carátulas y fondos en el primer análisis. Sin él se usan miniaturas locales. Para repetir una búsqueda retira los archivos correspondientes de data/assets con el servidor detenido. Este producto utiliza la API de TMDB pero no está respaldado ni certificado por TMDB. Consulta sus condiciones antes de distribuirlo.

## API local

Todas las operaciones privadas usan la cookie de sesión HttpOnly y SameSite Strict. El servidor determina la cuenta desde la sesión. Los POST usan JSON salvo la importación.

- GET /api/session devuelve el estado de configuración, las cuentas y el identificador activo.
- POST /api/setup recibe name y password una sola vez. POST /api/login recibe id y password. POST /api/logout recibe {}.
- GET /api/admin devuelve estadísticas y carpetas. POST /api/admin recibe id (0 para crear), name, password y folder (vacío para permitir toda la biblioteca). Una contraseña vacía conserva la actual al editar una cuenta activa.
- POST /api/scan recibe {}. POST /api/upload/{nombre} recibe los bytes del archivo y la cabecera X-Cineorbe con valor upload.
- GET /api/library devuelve los vídeos visibles y el progreso individual. GET /media/{id}/video admite Range. GET /media/{id}/subs sirve WebVTT.
- POST /api/progress/{id} recibe segundos como número JSON. POST /api/convert/{id}/{audio} recibe {} y devuelve la ruta de la lista HLS. El índice de audio empieza en cero.
