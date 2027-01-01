# Cineorbe · Docker Engine

Tus películas, tu mundo, tus reglas.

Servidor multimedia doméstico con interfaz web en español. Una imagen contiene la API Rust/Axum, la aplicación React, SQLite, el indexador, Python, FFprobe y FFmpeg. El navegador se conecta al servidor por la red. Los vídeos permanecen en las carpetas compartidas del NAS.

## Unraid desde GitHub Container Registry

La plantilla usa `ghcr.io/diegoshock/cineorbe:engine-0.3` para amd64. Si el paquete es privado, su propietario puede habilitar el acceso público en GitHub Packages. Una plantilla pública por sí sola no concede acceso al paquete.

Para actualizar una instalación 0.2, detén Cineorbe y haz una copia de seguridad de /config. En **Docker → Cineorbe → Edit**, cambia **Repository** a `ghcr.io/diegoshock/cineorbe:engine-0.3` y pulsa **Apply**. Conserva el puerto 18473 y los cuatro montajes. Descargar otra vez el XML por sí solo no cambia la imagen del contenedor existente.

En la terminal de Unraid, descarga el instalador de la plantilla y confirma las tres rutas. Pulsa Intro para aceptar cada sugerencia o escribe la ruta real del NAS.

```sh
curl -fsSL https://raw.githubusercontent.com/diegoshock/CineOrbe/docker-engine/unraid/install-template.sh -o /tmp/cineorbe-template.sh && bash /tmp/cineorbe-template.sh
```

El instalador verifica que el pool esté montado y que existan las dos bibliotecas. Prepara los directorios de configuración y caché con UID 99 y GID 100 si faltan, y respalda el XML anterior antes de reemplazarlo. No modifica contenedores instalados. Para uso sin terminal interactiva puedes definir POOL, MOVIES y TV.

**Si ya tienes Cineorbe**, detén el contenedor y respalda su configuración antes de cambiar los montajes en **Docker → Cineorbe → Edit**. Si la base anterior solo está en el array, conserva el montaje anterior hasta migrarla. Evita copiar entre /mnt/user y /mnt/cache dentro del mismo recurso compartido porque pueden apuntar a los mismos archivos.

En **Shares → appdata** revisa que el almacenamiento primario sea tu pool de caché y que Mover no traslade los datos al array. Esta política afecta también a otras aplicaciones. La ubicación de las imágenes y capas de Docker se gestiona globalmente en **Settings → Docker**. La plantilla solo elige dónde guardar los datos y las conversiones de Cineorbe.

En **Docker → Add Container → Template**, selecciona **Cineorbe**. Ajusta las rutas de películas y series. Comprueba que el usuario 99 y grupo 100 tengan escritura en los directorios de configuración y caché. Aplica la plantilla y consulta la clave inicial.

```sh
docker exec Cineorbe cat /config/setup-key
```

Abre `http://IP-DEL-NAS:18473` en una red de confianza. Introduce la clave inicial y crea la contraseña del administrador. El servidor elimina esa clave tras el registro y la cambia al reiniciar si aún no hay administrador. No compartas la clave ni los archivos de configuración. No hay recuperación por correo.

| Destino | Ruta predeterminada del host | Permiso |
| --- | --- | --- |
| /config | /mnt/cache/appdata/cineorbe/config | Lectura y escritura para cuentas, SQLite y arte |
| /cache | /mnt/cache/appdata/cineorbe/cache | Lectura y escritura para HLS |
| /media/Peliculas | /mnt/user/MultiMedia/Peliculas | Solo lectura |
| /media/Series | /mnt/user/MultiMedia/Series | Solo lectura |

La imagen usa UID 99 y GID 100. Si los directorios ya existen, comprueba sus permisos antes de arrancar. Guarda /config en almacenamiento local persistente compatible con bloqueos de SQLite. No uses un recurso SMB para la base. Para medios en SMB o NFS, monta primero el recurso en el host. No se necesita modo privilegiado ni acceso al socket Docker.

## Construcción opcional para desarrollo

```sh
docker build -t cineorbe:engine-0.3 'https://github.com/diegoshock/CineOrbe.git#docker-engine'
```

La etiqueta local sirve para el script de pruebas y para `unraid/run.sh`. La plantilla XML descarga la imagen de GHCR directamente.

## Docker Engine en otro host

Prepara dos directorios dedicados a configuración y caché con permisos para el usuario del contenedor. Cambia las rutas de ejemplo y, si procede, el UID y GID. Añade más bibliotecas montando directorios adicionales de solo lectura bajo /media.

```sh
docker run -d --name Cineorbe --restart unless-stopped --init \
  --user 99:100 --cap-drop ALL --security-opt no-new-privileges \
  -p 18473:8080 \
  -v /srv/cineorbe/config:/config \
  -v /srv/cineorbe/cache:/cache \
  -v /srv/movies:/media/Peliculas:ro \
  -v /srv/tv:/media/Series:ro \
  cineorbe:engine-0.3
```

El primer inicio también requiere la clave de /config/setup-key. No expongas el puerto directamente a Internet. Usa una VPN o un proxy con TLS. Para cookies exclusivas de HTTPS define CINEORBE_SECURE=1. Las sesiones duran 12 horas. La cuenta administradora puede crear usuarios, asignar una biblioteca o todas y cambiar contraseñas. Editar una cuenta revoca sus sesiones. La restricción es por carpeta, sin clasificación de edad.

## Bibliotecas

Cada carpeta inmediata bajo /media es una biblioteca. En el engranaje de administración puedes renombrarla y seleccionar el tipo Películas, Series, Personal o Automática. Los permisos siguen vinculados a la carpeta original. El contenedor no modifica los vídeos. Si cambias el tipo, usa **Actualizar fichas** para procesar otra vez los metadatos.

```text
/media/Peliculas/Cumbre (2025)/
  Cumbre (2025).mkv
  Cumbre (2025).nfo
  Cumbre (2025).vtt
  poster.jpg
  fanart.jpg
/media/Series/Exploradores/
  tvshow.nfo
  poster.jpg
  Season 01/
    Exploradores S01E01.mp4
    Exploradores S01E02.mp4
```

- MP4, MKV, WebM, MOV, AVI y M4V. Usa nombres S01E02 o 1x02. Para cada episodio se admite un NFO y un WebVTT del mismo nombre. También se leen movie.nfo, tvshow.nfo y JPEG con sufijos -poster y -fanart.
- El inventario se actualiza al inicio y cada 900 segundos por defecto. SCAN_INTERVAL admite de 30 a 86400 segundos. **Analizar ahora** solicita un inventario adicional. **Actualizar fichas** vuelve a generar los metadatos. No se siguen enlaces simbólicos. Los archivos inaccesibles pueden desaparecer del inventario hasta el siguiente análisis.
- TMDB_TOKEN es opcional. Si lo configuras, el servidor puede enviar títulos de las bibliotecas a TMDB para completar fichas y arte. Se omite el modo Personal. Configura el tipo antes de activar el token si tienes vídeos privados. Sin token se usan los archivos locales y fotogramas. Este producto utiliza la API de TMDB pero no está respaldado ni certificado por TMDB.
- El inicio muestra los títulos añadidos recientemente y filas por biblioteca. Las fichas permiten guardar favoritos, elegir una temporada y reproducir episodios. La reproducción directa depende de los códecs del navegador. HLS genera H.264/AAC progresivo con una pista seleccionada y resolución original o limitada a 1080p, 720p o 480p. Se admite una conversión simultánea a calidad fija. No hay selección adaptativa. Las conversiones siguen hasta el final y no se eliminan automáticamente.
- La actividad reciente muestra progreso guardado en los últimos 15 segundos. No representa conexiones en tiempo real.

## Bibliotecas inteligentes en 0.3

En **Administración → Bibliotecas**, abre una biblioteca o pulsa **Crear biblioteca**. Selecciona las rutas montadas y el tipo de contenido. Cada ruta de primer nivel pertenece a una biblioteca. Si la seleccionas en otra, se mueve al guardar. El nombre identifica al grupo. Quitar oculta las rutas del catálogo y bloquea su reproducción. No modifica archivos, permisos de perfil ni historial. Los permisos siguen ligados al nombre de la carpeta física dentro de /media.

Para añadir otra carpeta en Docker Manager, monta su ruta en modo de solo lectura dentro de /media con un nombre único. Por ejemplo, usa /mnt/user/MultiMedia/Musica como origen y /media/Musica como destino. El siguiente inventario detecta MP3, FLAC, Ogg, Opus, WAV y M4A. La música tiene reproducción directa y etiquetas básicas. Las bibliotecas de anime y documentales pueden mezclar películas y episodios.

- El primer análisis actualiza las fichas de 0.2. En los siguientes, el servidor recorre las rutas y solo procesa los cambios detectados. Usa **Actualizar fichas** para forzar una nueva lectura. El intervalo se cuenta al terminar el inventario.
- En cada biblioteca escribe el idioma y la región, por ejemplo `es-CL`. Con TMDB_TOKEN, el servidor busca por ID, título y año según los datos disponibles. Admite uniqueid de IMDb y TMDB en NFO y nombres con tt1234567 o tmdb-123. Las consultas se almacenan 24 horas. El arte local tiene prioridad. En **Créditos y archivo**, el administrador puede guardar `tt1234567` o `tmdb:123` y borrar el campo para restaurar la detección automática. En episodios usa el ID de la serie y corrige cada archivo por separado.
- Las versiones se agrupan por ID o por título y año dentro de la biblioteca. Los posibles duplicados coinciden en tamaño y muestras de los primeros y últimos 64 KiB. Comprueba los archivos completos antes de tomar decisiones.
- Las series admiten especiales S00, season.jpg, avance automático y avisos de huecos en la numeración hasta el último episodio disponible de cada temporada normal, con un límite de 2000. No se comprueban temporadas ausentes ni episodios posteriores al último archivo.
- **Mi lista y colecciones** guarda listas por perfil. El filtro de colecciones incluye sagas. **Historial** resume completados, pendientes y favoritos. **Porque viste** usa géneros del historial reciente. **Tendencias** cuenta perfiles distintos con actividad por archivo en siete días, incluido el marcado manual. **Estrenos recientes** utiliza el año actual y el anterior.

## Operación

Comprueba el estado con `docker inspect -f '{{.State.Health.Status}}' Cineorbe` o GET /health. Para actualizar, detén el contenedor y respalda /config antes de recrearlo con los mismos montajes. Usa un único servidor por base. Los historiales usan ruta, tamaño y fecha de modificación. Al mover o sustituir un vídeo puede cambiar su identidad. Con el contenedor detenido se pueden retirar las conversiones de /cache.

Para migrar desde la versión de perfiles, copia el contenido del antiguo data/ a /config con el servidor apagado. Conserva las rutas relativas de los medios. El primer asistente asigna al administrador el historial de Principal. Activa los demás perfiles desde el panel asignando una contraseña y permisos.

## Verificación para desarrollo

- `python3 unraid/engine_test.py` comprueba la imagen local con dos contenedores sucesivos, almacenamiento temporal y una biblioteca de prueba. En el equipo de pruebas requiere Docker Engine, FFmpeg, Chromium y Playwright para Python.
- Para ensayar una actualización con dos imágenes ya descargadas, usa `UPGRADE_FROM=cineorbe:engine-0.2 TEST_IMAGE=ghcr.io/diegoshock/cineorbe:engine-0.3 python3 unraid/engine_test.py`.
- Para probar el código fuera de la imagen, ejecuta `npm ci`, `npm run build`, `cargo build --locked`, `npm test`, `python3 metadata_test.py` y `python3 browser_test.py` desde la raíz. Se necesitan Node 24, Rust estable, un compilador C, Python 3, FFmpeg, FFprobe, curl y OpenSSL. El puerto 8080 debe estar libre.
