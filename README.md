# Cineorbe · Docker Engine

[Probar Cineorbe 3.0 beta 1 en paralelo y consultar el alcance de las fases](BETA.md)

Tus películas, tu mundo, tus reglas.

Servidor multimedia doméstico con interfaz web en español. Una imagen contiene la API Rust/Axum, la aplicación React, SQLite, el indexador, Python, FFprobe y FFmpeg. El navegador se conecta al servidor por la red. Los vídeos permanecen en las carpetas compartidas del NAS.

## Unraid desde GitHub Container Registry

La plantilla usa `ghcr.io/diegoshock/cineorbe:engine-1.8` para amd64. Si el paquete es privado, su propietario puede habilitar el acceso público en GitHub Packages. Una plantilla pública por sí sola no concede acceso al paquete.

Para actualizar una instalación 0.2 a 1.7, detén Cineorbe y haz una copia de seguridad de /config. En **Docker → Cineorbe → Edit**, cambia **Repository** a `ghcr.io/diegoshock/cineorbe:engine-1.8` y pulsa **Apply**. Conserva el puerto 18473 y los montajes existentes. Para escuchar música, añade una ruta de solo lectura desde `/mnt/user/MultiMedia/Musica` hasta `/media/Musica`. Descargar otra vez el XML por sí solo no cambia la imagen del contenedor existente.

En la terminal de Unraid, descarga el instalador de la plantilla y confirma las tres rutas. Pulsa Intro para aceptar cada sugerencia o escribe la ruta real del NAS.

```sh
curl -fsSL https://raw.githubusercontent.com/diegoshock/CineOrbe/docker-engine/unraid/install-template.sh -o /tmp/cineorbe-template.sh && bash /tmp/cineorbe-template.sh
```

El instalador verifica que el pool esté montado y que existan las dos bibliotecas. Prepara los directorios de configuración y caché con UID 99 y GID 100 si faltan, y respalda el XML anterior antes de reemplazarlo. No modifica contenedores instalados. Para uso sin terminal interactiva puedes definir POOL, MOVIES, TV y MUSIC. El instalador añade el montaje musical si existe `/mnt/user/MultiMedia/Musica`. Usa `MUSIC=""` para omitirlo o indica otra carpeta con esa variable.

**Si ya tienes Cineorbe**, detén el contenedor y respalda su configuración antes de cambiar los montajes en **Docker → Cineorbe → Edit**. Si la base anterior solo está en el array, conserva el montaje anterior hasta migrarla. Evita copiar entre /mnt/user y /mnt/cache dentro del mismo recurso compartido porque pueden apuntar a los mismos archivos.

En **Shares → appdata** revisa que el almacenamiento primario sea tu pool de caché y que Mover no traslade los datos al array. Esta política afecta también a otras aplicaciones. La ubicación de las imágenes y capas de Docker se gestiona globalmente en **Settings → Docker**. La plantilla solo elige dónde guardar los datos y las conversiones de Cineorbe.

En **Docker → Add Container → Template**, selecciona **Cineorbe**. Ajusta las rutas de películas, series y música. Comprueba que el usuario 99 y grupo 100 tengan escritura en los directorios de configuración y caché. Aplica la plantilla y consulta la clave inicial.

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
| /media/Musica | /mnt/user/MultiMedia/Musica | Solo lectura, opcional |

La imagen usa UID 99 y GID 100. Si los directorios ya existen, comprueba sus permisos antes de arrancar. Guarda /config en almacenamiento local persistente compatible con bloqueos de SQLite. No uses un recurso SMB para la base. Para medios en SMB o NFS, monta primero el recurso en el host. No se necesita modo privilegiado ni acceso al socket Docker.

## Construcción opcional para desarrollo

```sh
docker build -t cineorbe:engine-1.8 'https://github.com/diegoshock/CineOrbe.git#docker-engine'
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
  cineorbe:engine-1.8
```

El primer inicio también requiere la clave de /config/setup-key. No expongas el puerto directamente a Internet. Usa una VPN o un proxy con TLS. Para cookies exclusivas de HTTPS define CINEORBE_SECURE=1. Las sesiones duran 12 horas. La cuenta administradora puede crear usuarios, asignar una biblioteca o todas y cambiar contraseñas. Editar una cuenta revoca sus sesiones. El acceso por carpeta se combina con el límite de edad opcional.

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
- El inventario se actualiza al inicio y cada 900 segundos por defecto. SCAN_INTERVAL admite de 30 a 86400 segundos. **Analizar ahora** solicita un inventario adicional. **Actualizar fichas** vuelve a generar los metadatos. No se siguen enlaces simbólicos. Si falla el recorrido, se conserva el inventario anterior.
- TMDB_TOKEN es opcional. Si lo configuras, el servidor puede enviar títulos de las bibliotecas a TMDB para completar fichas y arte. Se omite el modo Personal. Configura el tipo antes de activar el token si tienes vídeos privados. Sin token se usan los archivos locales y fotogramas. Este producto utiliza la API de TMDB pero no está respaldado ni certificado por TMDB.
## Familia en Engine 1.8

Los perfiles con límite de edad de 12 años o menos entran en Cineorbe Kids. En **Personalizar** puedes elegir una foto de perfil. La imagen recortada aparece también en la pantalla de inicio de sesión.

Abre la campana para acceder a **Familia**.

- **Listas** permite compartir una colección en modo lectura y revocar el acceso. Los cambios se reflejan automáticamente. Cada destinatario ve únicamente los títulos permitidos para ambos perfiles. Solo el administrador puede enviar listas a perfiles con límite de edad.
- **Solicitudes** permite pedir películas o series al administrador, hasta 20 por perfil en 24 horas. El administrador puede aceptar, rechazar o marcar como disponible cada petición. La incorporación del contenido es manual.
- **Avisos** conserva las últimas 50 notificaciones internas del perfil.
- **Mi actividad** muestra el historial personal y una estimación de los minutos de vídeo de los últimos siete días en UTC. El cálculo usa las señales del reproductor y excluye las pausas y la música.

Ejecuta `python3 family_test.py` con el servidor de depuración compilado y el puerto 8080 libre para probar dos perfiles en sesiones independientes de Chromium.

## Seguridad en Engine 1.7

En **Personalizar → Seguridad y sesiones**, confirma tu contraseña y añade manualmente la clave a una aplicación TOTP (SHA-1, seis dígitos, 30 segundos). Guarda la clave de recuperación por separado antes de confirmar en los siguientes diez minutos. La activación cierra las demás sesiones. Espera al siguiente código para iniciar sesión en otro dispositivo. Si pierdes el autenticador, usa la recuperación en el campo de segundo factor junto con tu contraseña y PIN si corresponde. Esto desactiva TOTP, invalida la recuperación y cierra las sesiones anteriores. Vuelve a activarlo para obtener claves nuevas.

Cada perfil puede ver y desconectar sus propias sesiones. La identificación del navegador es orientativa. Administración conserva la lista de todas las sesiones y muestra un aviso durante 15 minutos si el registro reciente contiene accesos rechazados o una recuperación. El aviso se muestra dentro del panel.

En **Administración → Invitar a una persona**, elige una carpeta y una edad máxima opcional. Entrega el código de forma privada. En la pantalla de acceso, el destinatario elige **Tengo una invitación** e introduce el código, su nombre y una contraseña propia. Solo hay una invitación pendiente por servidor. Caduca en una hora, al usarse, al revocarla o al crear otra. La cuenta creada permanece hasta que el administrador la suspenda.

Protege /config y las copias de seguridad. Contienen los secretos TOTP activos necesarios para validar los códigos. Las copias excluyen las sesiones, invitaciones y activaciones pendientes. Restaurar recupera la configuración de seguridad de la fecha de la copia, incluidas las claves de recuperación de ese momento. Revisa los accesos después de restaurar.

Para usar un dominio, configura un proxy inverso con TLS y certificado válido, con destino al puerto 18473 de la red privada. Comprueba primero el acceso por HTTPS. Después activa **Solo HTTPS** en la plantilla o define `CINEORBE_SECURE=1` y vuelve a iniciar sesión. Esta opción añade cookies Secure y HSTS durante 24 horas. El contenedor sigue hablando HTTP con el proxy. Restringe el puerto de origen a tu red de confianza. Para uso local por HTTP deja el valor 0.

Pruebas de seguridad en un entorno temporal con Playwright, Chromium y PyOTP 2.9.0 instalados, después de compilar el servidor y la web, mediante `python3 security_test.py`.

## Reproducción en Engine 1.6

En Personalizar → Idiomas y subtítulos, cada perfil elige audio y subtítulos entre ocho idiomas. Se reconocen códigos habituales en pistas y nombres como Película.es.srt. Si falta el idioma de audio se mantiene el original. Seleccionar automáticamente una pista de audio distinta puede requerir Direct Stream o transcodificación. Por defecto se conserva el audio original y el WebVTT local si existe. Tamaño, color y fondo se aplican a los subtítulos de texto según el soporte del navegador.

Al abrir un vídeo se consulta la última posición guardada en el servidor. El progreso se envía cada cinco segundos durante la reproducción y al pausar. Pausa antes de cambiar de dispositivo. Las reproducciones simultáneas del mismo archivo en el mismo perfil comparten la posición.

En Marcadores → Guardar posición puedes guardar hasta 100 puntos por perfil y archivo. Selecciona una hora para saltar o pulsa × para eliminarla. Las teclas multimedia de pista anterior y siguiente saltan entre marcadores cuando el televisor las transmite al navegador. Los marcadores se incluyen en las copias de seguridad.

## Revisión de bibliotecas en Engine 1.5

Tras actualizar, el primer inventario vuelve a analizar los vídeos para leer los indicadores HDR de FFprobe y actualizar los metadatos. Puede tardar en bibliotecas grandes. Las ediciones personalizadas conservan prioridad. Además de las imágenes de carpeta, se reconocen Título-poster.jpg, Título-fanart.jpg, Título-backdrop.jpg y Título-logo.png junto al vídeo Título.mkv. El selector de versiones incluye resolución, HDR cuando se detecta, códec y tamaño.

En Inicio → Revisar biblioteca, el administrador puede localizar imágenes faltantes, identificaciones pendientes, HDR y posibles duplicados. Coincidir en tamaño y muestras iniciales y finales solo indica una posible copia. Desde la ficha, Comparar archivos completos lee ambos archivos por bloques. Puede generar bastante tráfico de disco. Se permite una comparación simultánea y nunca se borran archivos.

Para búsquedas automáticas de TMDB se exige una coincidencia única de título localizado u original y año cuando se conoce. En series se usa el año de tvshow.nfo. Los identificadores explícitos tienen prioridad. Si hay dudas, revisa la ficha en el editor. Mientras la página está visible se consulta el catálogo cada 30 segundos. El aviso de nuevos archivos aparece en Inicio después de que el inventario los incorpore y se descarta al recargar.

## Rendimiento en Engine 1.4

Administración actualiza los recursos cada cinco segundos. La salida en Mb/s incluye las interfaces de red visibles excepto la de bucle local y muestra hasta 60 muestras. El uso de CPU y RAM puede reflejar todo el host. GPU muestra el máximo disponible mediante nvidia-smi o gpu_busy_percent de DRM. Sin telemetría indica que el controlador no expone la medida. El codificador detectado y el de la tarea activa pueden diferir. Si el hardware falla antes de publicar la lista HLS, Cineorbe reintenta por CPU y espera cinco minutos antes de volver a probar la GPU.

Perfil máximo de vídeo HLS permite al administrador elegir 360p, 480p, 720p o 1080p. Por defecto no hay límite adicional. Afecta a nuevas solicitudes de conversión fija y adaptativa. Los objetivos de vídeo son 0,7, 1,2, 2,8 y 5,5 Mb/s respectivamente. El tráfico total puede superar esas cifras por el audio, las descargas en ráfagas y otros usuarios. Direct Play, Direct Stream y las sesiones abiertas conservan su calidad.

Usuarios y dispositivos cuenta entradas con progreso y entradas completadas por perfil, incluyendo episodios individuales y marcas manuales. La fecha indica la última actualización del progreso.

## Descubrimiento en Engine 1.3

Abre una ficha y pulsa un nombre del reparto o de dirección para explorar su filmografía en las bibliotecas autorizadas. La ficha resume los años y géneros disponibles. Para ti prioriza favoritos e historial del perfil. Si hay suficiente variedad se separan las coincidencias con un favorito o una reproducción reciente.

En Colecciones, las opciones Descubre se calculan automáticamente y aparecen cuando hay coincidencias. Incluyen títulos sin empezar, favoritos pendientes, vídeos con tráiler y películas con duración conocida de hasta 90 minutos.

Ver tráiler conecta con YouTube en modo de privacidad mejorada solo al pulsarlo. Si el proveedor bloquea la reproducción integrada, usa el enlace externo. Se requiere internet para los tráilers. El fondo del inicio respeta la preferencia de movimiento reducido y la pausa del carrusel.

## Aplicación web en Engine 1.2

En Personalizar puedes ocultar filas, moverlas con las flechas y restaurar el inicio. El destacado conserva su posición superior. Al activar Modo TV, Atrás sale de pantalla completa, cierra el panel o reproductor o vuelve al inicio. La compatibilidad depende del navegador del televisor.

Para instalar en la red local, usa HTTPS con un certificado de confianza y el menú de instalación del navegador. En iPhone abre Safari y elige Compartir → Añadir a pantalla de inicio. La dirección HTTP de Unraid sigue funcionando como web. Sin conexión se muestra una opción para reintentar. El service worker no descarga medios ni almacena datos del perfil.

## Música y reproducción remota en Engine 1.1

En Unraid, abre **Docker → Cineorbe → Edit → Add another Path, Port, Variable, Label or Device**. Elige **Path**, indica `/media/Musica` en **Container Path** y `/mnt/user/MultiMedia/Musica` en **Host Path**. Selecciona **Read Only** y aplica los cambios. La plantilla ya incluye este montaje para instalaciones nuevas. Comprueba los permisos de los perfiles antes de añadir contenido.

- En **Música**, filtra por artista, álbum, género o colección. La fila de portadas muestra hasta 36 álbumes y el selector incluye todos. Los álbumes se agrupan por nombre y artista del álbum y se ordenan por disco y pista. Se leen las etiquetas del archivo y las carátulas incrustadas o locales, incluidas `cover.jpg` y `folder.jpg`.
- Pulsa una canción para iniciar la selección desde esa pista. El botón de añadir incorpora una pista a la cola sin duplicarla. Si todavía no hay cola, empieza a sonar. Pulsa el título del minirreproductor para reordenar o retirar canciones. Puedes mezclar la selección o repetir la cola.
- **Favoritas** y **Sin escuchar** usan la actividad de tu perfil. **Últimas escuchas** y **Recién añadidas** muestran hasta 50 pistas. Una pista se considera escuchada al iniciar la reproducción. Abre su ficha para añadirla a una colección personal.
- El minirreproductor sigue sonando mientras navegas y se pausa al abrir un vídeo. Al recargar, la cola y la posición vuelven en pausa en la misma pestaña y perfil si el almacenamiento de sesión está disponible. La cola no se sincroniza entre dispositivos. Cerrar el reproductor descarta la cola.
- **Transmitir** usa el selector de reproducción remota del navegador para audio y vídeo. No se crean enlaces públicos ni se incluye un receptor propio de Google Cast. Si Chromecast no aparece o no puede abrir un archivo protegido por sesión, usa **Transmitir → Fuentes → Transmitir pestaña** desde Chrome de escritorio. El navegador y el receptor deben estar en la misma red. La disponibilidad depende del navegador, la conexión segura y el formato del archivo.

## Rendimiento y administración en Engine 1.0

La primera consulta descarga el catálogo permitido del perfil. Las siguientes envían la etiqueta de la última versión recibida. Si sigue vigente, el servidor responde con HTTP 304 sin repetir los datos. La comprobación automática se hace cada 30 segundos con la pestaña visible y al volver a ella. Un cambio en la biblioteca, la actividad o las tendencias puede requerir una nueva descarga completa.

Los carruseles muestran hasta 48 títulos por tanda y las cuadrículas hasta 96. Pulsa **Ver más** para continuar. Los filtros y la búsqueda operan sobre todos los títulos permitidos.

**Administración → Diagnóstico** muestra la versión, la configuración de importación y de la cookie, y el estado del análisis más reciente desde el arranque. El escáner consulta una sola vez por carpeta y recorrido las fechas de los archivos compartidos de arte y metadatos.

- Si una carpeta de biblioteca antes poblada aparece totalmente vacía, Cineorbe conserva sus fichas y avisa al administrador. Revisa los montajes y pulsa **Analizar ahora** cuando vuelvan los archivos. Los vídeos ausentes no se pueden reproducir. Si retiraste toda la colección a propósito, desactiva esa biblioteca para ocultarla.
- Si la carpeta aún tiene vídeos, un recorrido completo retira los ausentes. Un error de lectura durante el recorrido interrumpe la actualización del inventario.
- **Usuarios y dispositivos** permite cerrar todas las sesiones de un perfil. Para la cuenta administradora se mantiene la sesión desde la que se da la orden. La revocación se aplica a las solicitudes siguientes.
- Usa el mismo origen para la interfaz y la API. El servidor rechaza solicitudes POST que el navegador identifica como procedentes de otro sitio u origen mediante Sec-Fetch-Site. Mantén el servidor en una red de confianza.

## Fichas y arte en Engine 0.9

Como administrador, abre una película o serie y selecciona **Editar ficha e imágenes**. Las correcciones pertenecen al archivo seleccionado y son comunes a todos los perfiles con acceso. Se conservan tras actualizar las fichas. Si cambias la ruta del archivo, puede recibir otro identificador.

- **Identificar en TMDB** consulta hasta ocho resultados por título con el idioma de la biblioteca. Necesita TMDB_TOKEN. Pulsa una coincidencia para guardar el ID e iniciar el análisis. En series, se aplica al episodio seleccionado. El servidor no envía el token al navegador.
- **Correcciones locales** permite fijar el título, año, saga, sinopsis y tráiler sin token. Vacía el campo y guarda para recuperar su valor automático. El tráiler admite un enlace o identificador de YouTube y se abre en una pestaña externa.
- **Imágenes** acepta JPEG, PNG y WebP de hasta 24 MB. El navegador ajusta el tamaño y convierte las carátulas y fondos a JPEG y los logotipos a PNG. Cada imagen procesada admite hasta 2 MiB. Se guarda en SQLite y aumenta el tamaño de las copias. **Restaurar** elimina la personalización y vuelve al arte automático.
- **Sagas** aparece en Inicio si al menos dos películas visibles comparten saga. Se obtiene del NFO, TMDB o la corrección manual. Pulsa una saga para filtrar el catálogo. La fila se puede ocultar en **Personalizar**.

## Reproductor y navegación en Engine 0.8

En móvil, desliza la barra inferior para ver las seis pestañas. El botón circular abre el buscador global. El borde esmerilado acompaña al color de tu perfil y las transiciones respetan el ajuste de movimiento reducido del dispositivo.

En el reproductor, pasa el puntero sobre la barra de posición para ver una miniatura. Con el mando o teclado, enfoca la barra y usa las flechas laterales para explorar en pasos de diez segundos. Confirma con Enter o cancela con Escape. FFmpeg extrae una imagen por petición, con un máximo de dos simultáneas y cinco segundos por imagen. Si no hay imagen disponible, se muestra el tiempo. Las miniaturas usan los permisos del vídeo y se descartan tras la petición.

Si tienes activado el avance automático, durante los últimos diez segundos puedes adelantar el cambio de episodio o cancelarlo para esa reproducción. El reproductor conserva la pantalla completa al avanzar cuando el navegador admite la API de pantalla completa para elementos HTML. Los controles nativos de iOS pueden comportarse de forma distinta.

Las opciones fijas indican la tasa objetivo de vídeo. El consumo total incluye también audio y transporte. Para ahorrar datos, prueba 360p a 0,7 Mb/s. Para ajustar la calidad según tu red usa **Adaptativa**.

## Explorar el catálogo en Engine 0.7

En **Inicio**, usa las flechas del carrusel o desliza la portada. **Más información** abre la ficha a pantalla completa. Pulsa un nombre de reparto, dirección o productora para ver los títulos de esa persona o empresa disponibles para tu perfil.

La lupa busca en todas las bibliotecas permitidas. Puedes combinar palabras sin tildes, limitar la búsqueda por campo y filtrar por año, género o biblioteca. Las sugerencias y las imágenes dependen de los metadatos disponibles.

**Para ti** calcula recomendaciones en el navegador con hasta 24 títulos del historial reciente y los favoritos. Da más peso a los favoritos y a la actividad reciente. Compara géneros, reparto, dirección, productora, saga y artista. Si no encuentra coincidencias, oculta la fila. Las fichas también muestran títulos relacionados sin exigir historial previo.

## Administración avanzada en Engine 0.6

Abre **Administración → Tu servidor** con la cuenta administradora. El panel consulta el servidor cada cinco segundos.

- **Recursos**. CPU y RAM reflejan el sistema visible en /proc. El primer porcentaje de CPU aparece tras dos muestras. Los indicadores de /config y /cache muestran el sistema de archivos de cada montaje. Pueden corresponder al mismo pool. No sumes el espacio indicado.
- **Conversión en curso**. Identifica archivo, perfil, codificador, pista de audio, calidad y tiempo transcurrido. Detener interrumpe el trabajo compartido y descarta la conversión parcial. Los clientes que la usan tendrán que volver a iniciar la reproducción. Las conversiones terminadas y los originales se conservan.
- **Usuarios y dispositivos**. Cada inicio genera una sesión con caducidad de doce horas. Identifica el navegador por los datos que envía al servidor. Revocar bloquea las solicitudes siguientes de esa sesión. Para la sesión actual, usa **Salir**. Suspender un perfil cierra todas sus sesiones y bloquea nuevos inicios hasta reactivarlo. El material ya entregado al reproductor puede seguir visible. La cuenta administradora queda protegida contra suspensión.
- **Tareas programadas**. El intervalo de biblioteca se mide desde que finaliza un análisis. Guardar inicia un análisis y sustituye SCAN_INTERVAL con la configuración de la base. Las copias automáticas vienen desactivadas. Al elegir 6, 12, 24 o 168 horas, el plazo cuenta desde que guardas. Las tareas vencidas se revisan al arrancar y cada 30 segundos. Una copia fallida se reintenta a los 15 minutos.
- **Registro de actividad**. La base conserva hasta 500 eventos y el panel permite filtrar los 80 últimos. Incluye errores de análisis, conversiones y administración. Para ver la salida de FFmpeg en el terminal usa `docker logs --tail 100 Cineorbe`. Puede incluir nombres de archivos.

### Copias y restauración

**Crear copia ahora** genera una instantánea de SQLite en `/config/backups` y comprueba su integridad. Con los montajes predeterminados, la carpeta en Unraid es `/mnt/cache/appdata/cineorbe/config/backups`. Conserva fuera del NAS una segunda copia de los archivos .db terminados y protege su acceso. Contienen datos de cuentas, verificadores de contraseñas y PIN, historial, catálogo, preferencias, clasificación y permisos. Se incluyen las correcciones y las imágenes subidas por el administrador. Se excluyen las sesiones, las imágenes automáticas, los medios, las conversiones y los ajustes de Docker. Para regenerar el arte usa **Actualizar fichas**. Las copias automáticas rotan al superar siete. Se preserva cualquier copia pendiente de restaurar. Las manuales y previas a una restauración se conservan hasta su retirada manual.

1. En **Copias y restauración**, comprueba la fecha, el espacio libre y el nombre de la copia. Usa solo archivos de confianza creados por la misma versión de Cineorbe. Para recuperar un archivo externo, colócalo en la carpeta anterior con su nombre original y permisos de lectura para el UID 99.
2. Pulsa **Restaurar** y confirma. Puedes cancelar antes del reinicio. Se recuperarán también las credenciales y políticas de acceso de la fecha elegida.
3. Reinicia Cineorbe desde Docker Manager. El servidor valida la copia, crea otra del estado anterior con prefijo `previa-` y aplica la restauración antes de abrir la API. Una validación fallida conserva la base actual y deja constancia en el registro.
4. Vuelve a entrar y revisa el registro, las cuentas y las tareas programadas. Si necesitas deshacer la restauración, selecciona la copia previa y repite el procedimiento.

## Perfiles y reproductor

Pulsa el icono de avatar de la cabecera para abrir **Personalizar**. Elige uno de ocho avatares, un acento predefinido o un color personalizado. Crimson sigue siendo el valor inicial. En Inicio puedes ocultar el destacado y seis filas. Las bibliotecas permanecen visibles. Activa el modo TV para ampliar los controles y desplazarte con flechas y OK en navegadores compatibles. Escape cierra los diálogos o vuelve del reproductor. Guarda los cambios para sincronizarlos por perfil. La reproducción automática del capítulo siguiente se puede desactivar aquí.

El reproductor incluye posición, pausa, saltos de diez segundos, volumen, velocidad y pantalla completa. También admite la tecla K para pausar o continuar. Para saltar la introducción o los créditos, Cineorbe consulta los capítulos del archivo al abrirlo. Se reconocen nombres como Intro, Opening, Introducción, Credits y Créditos finales. Si faltan, el administrador puede abrir **Edad y saltos de reproducción** en la ficha de la versión o junto a cada episodio e indicar los intervalos en segundos. Los intervalos manuales prevalecen sobre los capítulos. No hay detección por análisis del audio o las imágenes.

### Cuentas familiares

1. En cada ficha, asigna una edad mínima entre 0 y 18 a los archivos que quieras autorizar. Cada episodio y versión tiene clasificación independiente.
2. En **Administración**, crea o edita la cuenta familiar. Selecciona el acceso por carpeta y, opcionalmente, una edad máxima. Con límite, solo se muestran los archivos clasificados con edad mínima igual o inferior. El servidor verifica la restricción también en vídeo, HLS, imágenes y subtítulos. Dejar el campo vacío desactiva el filtro de edad.
3. Para pedir un PIN además de la contraseña al entrar, introduce entre cuatro y ocho cifras. En una cuenta existente, dejar el PIN vacío conserva el anterior. Para eliminarlo marca **Quitar PIN**. El PIN se almacena con Argon2. No se solicita al reanudar una sesión abierta. Cierra la sesión en dispositivos compartidos.

Los perfiles anteriores conservan sus permisos sin límite de edad ni PIN hasta que un administrador los configure. Si cambias de ruta o sustituyes un archivo, vuelve a revisar su clasificación y sus intervalos. Una versión anterior a 0.5 desconoce las restricciones por edad y el PIN.

## Reproducción y transcodificación

El reproductor comienza en **Direct Play** y entrega el archivo original. Si el navegador avisa de un error de vídeo, Cineorbe intenta una vez Direct Stream para H.264 de 8 bits en 4:2:0 o HLS adaptativo en los demás casos. Si una película se ve pero no se oye, elige la pista y pulsa **Aplicar audio y calidad**. Algunos navegadores ignoran una pista incompatible sin avisar.

| Modo | Tratamiento |
| --- | --- |
| Direct Stream | Conserva el vídeo H.264 compatible, genera audio AAC estéreo y lo empaqueta en HLS. |
| Adaptativa | Genera variantes H.264/AAC hasta 360p, 480p, 720p y 1080p según la fuente. El cliente elige según el ancho de banda. |
| HLS fijo | Convierte a resolución original o limita a 360p, 480p, 720p o 1080p. |

Solo se ejecuta una conversión a la vez. Las variantes adaptativas de un título se generan juntas y consumen más CPU y espacio. Puedes reproducir mientras se convierte. Para reanudar, el servidor debe haber procesado el punto guardado. Las conversiones continúan al cerrar el reproductor.

- Los subtítulos de texto integrados y los archivos externos SRT, VTT, ASS o SSA se entregan como WebVTT. Ejemplos válidos son `Cumbre.srt` y `Cumbre.es.srt` junto a `Cumbre.mkv`. La extracción de pistas integradas puede tardar. No se conservan todos los estilos ni se convierten PGS o VobSub.
- **Administración → Reproducción** muestra el codificador preferido, el perfil, el archivo, la resolución, el modo y la posición. El navegador informa cada cinco segundos. Las sesiones caducan tras 20 segundos sin noticias.
- `CACHE_HOURS` conserva conversiones sin uso durante 24 horas por defecto, con un rango de 1 a 720. La limpieza revisa las carpetas HLS al inicio y cada 15 minutos, omite sesiones activas y se aplaza si hay una conversión. No impone una cuota de espacio.

### GPU opcional en Unraid

Sin dispositivos compartidos funciona por CPU. La opción `ENCODER=auto` prueba NVIDIA NVENC y después VAAPI al arrancar. Si las pruebas fallan usa `libx264`. Puedes fijar `libx264`, `h264_nvenc` o `h264_vaapi` en la plantilla. La aceleración corresponde a la codificación H.264. La decodificación y el escalado siguen en CPU.

- **Intel o AMD**. En Docker Manager comparte el dispositivo `/dev/dri/renderD128` con la misma ruta interna. Si el usuario 99 no tiene permiso, consulta el grupo con `stat -c %g /dev/dri/renderD128` y añade `--group-add=GID` a los parámetros adicionales, sustituyendo GID por el número obtenido.
- **NVIDIA**. Instala el controlador y el runtime NVIDIA de Unraid. Conserva los parámetros existentes, añade `--runtime=nvidia` y define `NVIDIA_VISIBLE_DEVICES` con el UUID de tu GPU y `NVIDIA_DRIVER_CAPABILITIES=video,compute,utility`.

Recrea el contenedor y comprueba el codificador en Administración. El soporte depende de la GPU y sus controladores. Si una conversión falla antes de publicar la primera lista de reproducción, Cineorbe vuelve a intentarlo por CPU.

## Bibliotecas inteligentes en 0.3

En **Administración → Bibliotecas**, abre una biblioteca o pulsa **Crear biblioteca**. Selecciona las rutas montadas y el tipo de contenido. Cada ruta de primer nivel pertenece a una biblioteca. Si la seleccionas en otra, se mueve al guardar. El nombre identifica al grupo. Quitar oculta las rutas del catálogo y bloquea su reproducción. No modifica archivos, permisos de perfil ni historial. Los permisos siguen ligados al nombre de la carpeta física dentro de /media.

Para añadir otra carpeta en Docker Manager, monta su ruta en modo de solo lectura dentro de /media con un nombre único. Por ejemplo, usa /mnt/user/MultiMedia/Musica como origen y /media/Musica como destino. El siguiente inventario detecta MP3, FLAC, Ogg, Opus, WAV y M4A. La música tiene reproducción directa y etiquetas básicas. Las bibliotecas de anime y documentales pueden mezclar películas y episodios.

- El primer análisis actualiza las fichas de 0.2. En los siguientes, el servidor recorre las rutas y solo procesa los cambios detectados. Usa **Actualizar fichas** para forzar una nueva lectura. El intervalo se cuenta al terminar el inventario.
- En cada biblioteca escribe el idioma y la región, por ejemplo `es-CL`. Con TMDB_TOKEN, el servidor busca por ID, título y año según los datos disponibles. Admite uniqueid de IMDb y TMDB en NFO y nombres con tt1234567 o tmdb-123. Las consultas del análisis se almacenan 24 horas. El arte local tiene prioridad. En **Créditos y archivo**, el administrador puede guardar `tt1234567` o `tmdb:123` y borrar el campo para restaurar la detección automática. En episodios usa el ID de la serie y corrige cada archivo por separado.
- Las versiones se agrupan por ID o por título y año dentro de la biblioteca. Los posibles duplicados coinciden en tamaño y muestras de los primeros y últimos 64 KiB. Comprueba los archivos completos antes de tomar decisiones.
- Las series admiten especiales S00, season.jpg, avance automático y avisos de huecos en la numeración hasta el último episodio disponible de cada temporada normal, con un límite de 2000. No se comprueban temporadas ausentes ni episodios posteriores al último archivo.
- **Mi lista y colecciones** guarda listas por perfil. El filtro de colecciones incluye sagas. **Historial** resume completados, pendientes y favoritos. **Para ti** combina el historial y los favoritos del perfil. **Tendencias** cuenta perfiles distintos con actividad por archivo en siete días, incluido el marcado manual. **Estrenos recientes** utiliza el año actual y el anterior.

## Operación

Comprueba el estado con `docker inspect -f '{{.State.Health.Status}}' Cineorbe` o GET /health. Para actualizar, detén el contenedor y respalda /config antes de recrearlo con los mismos montajes. Usa un único servidor por base. Los historiales usan ruta, tamaño y fecha de modificación. Al mover o sustituir un vídeo puede cambiar su identidad. Con el contenedor detenido se pueden retirar las conversiones de /cache.

Para migrar desde la versión de perfiles, copia el contenido del antiguo data/ a /config con el servidor apagado. Conserva las rutas relativas de los medios. El primer asistente asigna al administrador el historial de Principal. Activa los demás perfiles desde el panel asignando una contraseña y permisos.

## Verificación para desarrollo

- `python3 music_test.py` utiliza FLAC silenciosos y comprueba orden, filtros, cola, reproducción continua, recarga, permisos, vista móvil y la llamada al selector remoto simulado. La reproducción en un Chromecast físico requiere una prueba independiente.

- Tras compilar el servidor y la interfaz, ejecuta `python3 scale_test.py` para probar 5.000 fichas sintéticas en una base temporal. Comprueba las actualizaciones sin cambios, el marcado de favoritos, la navegación, la búsqueda y la conservación del catálogo ante un montaje vacío. No mide la velocidad de lectura de discos ni la transcodificación en un NAS real.

- `python3 unraid/engine_test.py` comprueba la imagen local con tres contenedores sucesivos, almacenamiento temporal y una biblioteca de prueba. En el equipo de pruebas requiere Docker Engine, FFmpeg, Chromium y Playwright para Python.
- Para ensayar una actualización con dos imágenes ya descargadas, usa `UPGRADE_FROM=ghcr.io/diegoshock/cineorbe:engine-1.7 TEST_IMAGE=ghcr.io/diegoshock/cineorbe:engine-1.8 python3 unraid/engine_test.py`.
- Para probar el código fuera de la imagen, ejecuta `npm ci`, `npm run build`, `cargo build --locked`, `npm test`, `python3 playback_test.py`, `python3 metadata_test.py`, `python3 operations_test.py`, `python3 browser_test.py`, `python3 discovery_test.py` y `python3 series_test.py` desde la raíz. Se necesitan Node 24, Rust estable, un compilador C, Python 3, FFmpeg, FFprobe, curl y OpenSSL. Ejecuta las pruebas en serie porque comparten el puerto local 8080.
