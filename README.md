# Cineorbe · Docker Engine

Tus películas, tu mundo, tus reglas.

Servidor multimedia doméstico con interfaz web en español. Una imagen contiene la API Rust/Axum, la aplicación React, SQLite, el indexador, Python, FFprobe y FFmpeg. El navegador se conecta al servidor por la red. Los vídeos permanecen en las carpetas compartidas del NAS.

## Unraid desde GitHub Container Registry

La plantilla usa `ghcr.io/diegoshock/cineorbe:engine-0.2` para amd64. Si el paquete es privado, su propietario puede habilitar el acceso público en GitHub Packages. Una plantilla pública por sí sola no concede acceso al paquete.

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
docker build -t cineorbe:engine-0.2 'https://github.com/diegoshock/CineOrbe.git#docker-engine'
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
  cineorbe:engine-0.2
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

## Operación

Comprueba el estado con `docker inspect -f '{{.State.Health.Status}}' Cineorbe` o GET /health. Para actualizar, detén el contenedor y respalda /config antes de recrearlo con los mismos montajes. Usa un único servidor por base. Los historiales usan ruta, tamaño y fecha de modificación. Al mover o sustituir un vídeo puede cambiar su identidad. Con el contenedor detenido se pueden retirar las conversiones de /cache.

Para migrar desde la versión de perfiles, copia el contenido del antiguo data/ a /config con el servidor apagado. Conserva las rutas relativas de los medios. El primer asistente asigna al administrador el historial de Principal. Activa los demás perfiles desde el panel asignando una contraseña y permisos.

## Verificación para desarrollo

- `python3 unraid/engine_test.py` comprueba la imagen local con dos contenedores sucesivos, almacenamiento temporal y una biblioteca de prueba. En el equipo de pruebas requiere Docker Engine, FFmpeg, Chromium y Playwright para Python.
- Para probar el código fuera de la imagen, ejecuta `npm ci`, `npm run build`, `cargo build --locked`, `npm test` y `python3 browser_test.py` desde la raíz. Se necesitan Node 24, Rust estable, un compilador C, Python 3, FFmpeg, FFprobe, curl y OpenSSL. El puerto 8080 debe estar libre.
