# Cineorbe 3.0 beta 5

La imagen pública `ghcr.io/diegoshock/cineorbe:engine-3.0-beta.5` agrupa avances de 1.9 a 3.0. La plantilla normal sigue en 1.8. Esta beta se distribuye para pruebas en una red doméstica de confianza.

## Carátulas y escaneo en beta 5

La búsqueda automática en Apple y Cinemeta comprueba el título y, si está disponible, el año. Si hay varias coincidencias, revisa la ficha manualmente. Si el proveedor falla, Cineorbe conserva la carátula anterior cuando corresponde al mismo título y reintenta en el primer escaneo tras 15, 30, 60, 120 y finalmente 240 minutos entre intentos.

En **Administración → Reintentar carátulas pendientes** puedes adelantar el reintento e incluir búsquedas sin coincidencias. Los archivos sin cambios con datos técnicos válidos reutilizan el análisis de FFprobe.

## Actualizar una beta existente

Para recibir las próximas betas verificadas mediante el actualizador de Unraid puedes usar `ghcr.io/diegoshock/cineorbe:beta` en **Repository**. La plantilla usa la versión fija indicada abajo.

Desde la consola de Unraid descarga la nueva imagen.

```bash
docker pull ghcr.io/diegoshock/cineorbe:engine-3.0-beta.5
```

Detén Cineorbe-Beta y respalda el directorio de configuración. En **Docker → Cineorbe-Beta → Edit**, cambia **Repository** a `ghcr.io/diegoshock/cineorbe:engine-3.0-beta.5` y pulsa **Apply**. Conserva tus montajes, puerto, dispositivos y claves. No sobrescribas la plantilla personalizada con el XML de fábrica. Puedes añadir individualmente las cuatro variables opcionales descritas en Integraciones.

Comprueba la imagen activa y la salud del contenedor después de arrancar.

```bash
docker inspect -f '{{.Config.Image}} · {{.State.Health.Status}}' Cineorbe-Beta
```

## Probar en paralelo en Unraid

```bash
curl -fL https://raw.githubusercontent.com/diegoshock/CineOrbe/docker-engine/unraid/my-Cineorbe-Beta.xml -o /boot/config/plugins/dockerMan/templates-user/my-Cineorbe-Beta.xml
```

1. En Docker → Add Container elige Cineorbe-Beta y comprueba que 18474 esté disponible.
2. Conserva los directorios separados en `/mnt/cache/appdata/cineorbe-beta/{config,cache}`. Nunca montes el mismo directorio de configuración en dos servidores. La plantilla monta Peliculas y Series desde `/mnt/user/MultiMedia` en solo lectura. Dos indexadores simultáneos aumentan la carga del NAS.
3. Pulsa Apply y consulta la clave inicial con `docker exec Cineorbe-Beta cat /config/setup-key`. Abre `http://IP_DEL_NAS:18474`. La prueba paralela crea una biblioteca independiente. Para ensayar una migración con tus perfiles, copia la configuración de 1.8 con ambos servidores detenidos a la carpeta beta vacía y conserva una copia de seguridad sin modificar.
4. Para terminar la prueba, detén Cineorbe-Beta. La instalación anterior conserva el puerto 18473. No montes la configuración migrada en la versión anterior.

## Carátulas de películas y series

1. Abre **Administración → Bibliotecas** y despliega la biblioteca de películas. Selecciona **Proveedor de carátulas** y **País de las carátulas**, pulsa **Guardar** y repite en Series. Guardar inicia la actualización cuando cambia el proveedor o el país. Para reintentar, pulsa **Actualizar fichas**. Las bibliotecas existentes conservan su configuración anterior hasta que elijas un proveedor.
2. **Automático** consulta el catálogo de Apple para el país elegido y recurre a Cinemeta si no encuentra una imagen adecuada. No necesitas cuenta ni clave. La disponibilidad depende del catálogo y el país no garantiza que el texto del póster tenga un idioma concreto.
3. **Apple** usa solo el catálogo regional. **Cinemeta** usa identificadores de IMDb y portadas internacionales de MetaHub. **Solo archivos locales** evita las consultas externas de carátulas. Si ya configuraste un token de lectura en `TMDB_TOKEN`, también puedes elegir TMDB.
4. Para corregir una coincidencia, abre la ficha, **Editar ficha e imágenes → Buscar coincidencias** y selecciona el título correcto. Las imágenes personalizadas siguen teniendo prioridad. Puedes usar un ID de IMDb como `tt0133093` en modo Automático o Cinemeta. Si cambias de proveedor, borra identificadores manuales incompatibles.
5. Los proveedores reciben consultas de títulos o identificadores y la preferencia regional. Los vídeos permanecen en el NAS. Las bibliotecas de tipo Personal se excluyen. Los resultados de búsquedas automáticas y las imágenes compartidas por episodios se reutilizan durante 24 horas.

La beta 3 retira la sección de música y excluye las pistas de audio del catálogo. Si tu instalación conserva el montaje /media/Musica, puedes quitarlo desde Edit. No borres el directorio del NAS.

## Funciones y alcance

| Fase | Prueba recomendada | Límites de esta entrega |
| --- | --- | --- |
| 1.9 | Administración avisa de bibliotecas desconectadas y discos con menos de un 10 % libre. El reproductor limita el búfer de HLS.js. | Medir CPU y RAM con carga real en el NAS. |
| 2.0 | Activa el fondo cinematográfico y prueba transiciones con movimiento reducido. | Es una evolución de la interfaz web. |
| 2.1 | Actualiza una ficha con TMDB y consulta personajes, reparto y filmografía local. Los resultados repetidos con el mismo ID se deduplican. | Los empates siguen requiriendo selección manual. |
| 2.2 | Prueba capítulos numerados, cabecera, opening credits y créditos finales, previsualizaciones y HLS adaptativo. | La detección usa capítulos etiquetados o marcas manuales. Para secuencias visuales sin capítulos usa el detector opcional descrito abajo. |
| 2.3 | Abre Conexiones externas y pulsa Comprobar servicios. | Estado, colas e indexadores. Envío confirmado de solicitudes aceptadas a Radarr o Sonarr. |
| 2.4 | Selecciona auto, h264_qsv, h264_nvenc, h264_vaapi o libx264 en ENCODER. Para Intel y AMD comparte el dispositivo y ajusta DRI_DEVICE si procede. | La detección prueba una codificación. Se verificó el respaldo por CPU. Faltan GPU físicas, HDR y pruebas de rendimiento. |
| 2.5 | En Android TV abre el cliente y activa el modo TV en Personalizar. Prueba flechas, selección, retroceso y avance. | Requiere WebView instalado y actualizado. Falta prueba con mando físico. |
| 2.6 | En la ficha del administrador abre Ver sin conexión. El original queda fuera de las restricciones del servidor al descargarlo. | Usa formatos compatibles con el dispositivo. El modo sin conexión web requiere una visita anterior con HTTPS y permite abrir un archivo ya guardado. |
| 2.7 | Abre el mismo vídeo en dos perfiles. En Ver juntos crea la sala y pasa el código al invitado. | El anfitrión controla pausa y posición. Consulta cada 1,5 s, caducidad tras 30 s sin actualizaciones. Los perfiles con límite de edad solo se unen a títulos autorizados. Las recomendaciones por perfil siguen disponibles. |
| 2.8 | Ajusta la opacidad del vidrio del 5 al 35 %, el color y las filas del inicio. | El fondo utiliza arte del catálogo. |
| 2.9 | Consulta sesiones, estadísticas, mantenimiento y exporta los 80 eventos recientes en JSON. | El registro puede contener nombres o rutas privadas. |
| 3.0 | Verifica actualización y restauración en contenedores aislados. | Quedan pruebas de larga duración y revisión completa de seguridad antes de declarar estable. |

## Integraciones

En las opciones avanzadas de la plantilla rellena los pares de variables con prefijo RADARR, SONARR, BAZARR o PROWLARR y sufijos _URL y _API_KEY. Usa direcciones base de confianza sin /api, preferiblemente HTTPS. El servidor envía la clave en X-Api-Key y rechaza redirecciones. Solo el administrador consulta el estado. Docker y el XML local pueden conservar las claves en texto legible para el administrador del NAS. No publiques la plantilla cumplimentada.

Para enviar un título, añade también `RADARR_ROOT` y `RADARR_PROFILE_ID` o `SONARR_ROOT` y `SONARR_PROFILE_ID`. La ruta debe existir dentro del gestor y el perfil de calidad es su ID numérico. Omite estas variables para mantener la integración de solo lectura.

En **Familia → Solicitudes**, acepta una petición y abre **Enviar a Radarr** o **Enviar a Sonarr**. Introduce el ID TMDB de la película o el ID TVDB de la serie, comprueba la coincidencia y confirma. El gestor añadirá el título con seguimiento activo, lo que puede iniciar descargas futuras según sus reglas. Cineorbe no solicita una búsqueda inmediata ni cambia la petición a Disponible. Ante un fallo de conexión, verifica el gestor antes de repetir la operación.

## Clientes experimentales

En [GitHub Actions](https://github.com/diegoshock/CineOrbe/actions/workflows/clients.yml) descarga los artefactos de una compilación correcta. Los clientes muestran la interfaz web del servidor e incorporan reproducción local nativa. La app debe permanecer abierta durante las descargas. Los archivos guardados no se eliminan al cerrar sesión. Usa un dispositivo de confianza.

- Android y TV comparten APK de depuración. Admite HTTPS o HTTP con IP privada IPv4 en la red local. Los datos por HTTP viajan sin cifrar. Para compilar usa Java 17, SDK 35 y `gradle -p clients/android assembleDebug` con Gradle 8.9. Las claves de depuración pueden cambiar entre compilaciones.
- iOS requiere HTTPS y certificado válido. Descomprime el archivo del simulador en un Mac y usa `xcrun simctl install booted Cineorbe.app` con un simulador iniciado. Para un iPhone real, ejecuta `xcodegen generate` en clients/ios, abre el proyecto en Xcode y configura el equipo de firma y un identificador propio. No se incluye IPA firmada.

## Validación reproducible

`python3 provider_test.py` usa datos simulados sin red. `python3 provider_live_test.py` es una prueba voluntaria con Chromium y proveedores reales. Envía nombres públicos de prueba desde un catálogo temporal y necesita acceso a Internet. Los resultados de los catálogos externos pueden cambiar.


Tras `npm ci`, `npm run build` y `cargo build --locked`, ejecuta los scripts Python por separado con Playwright, Chromium y FFmpeg. Las pruebas locales del servidor usan 127.0.0.1:8080.

- `rooms_test.py` prueba pausa, salto, reanudación y cierre en dos sesiones. `family_test.py` prueba permisos y aislamiento.
- `offline_test.py` prueba reproducción web sin red. `integrations_test.py` simula cuatro servicios y una redirección.
- `scale_test.py` usa 5.000 títulos y 32 consultas simultáneas con ETag. No simula 32 transcodificaciones.
- `security_test.py` requiere PyOTP. Ejecuta también `npm audit --omit=dev` y `cargo clippy --locked -- -D warnings`. Estas comprobaciones no cubren todas las dependencias del sistema y del servidor.
- Con las dos imágenes descargadas, ejecuta `UPGRADE_FROM=ghcr.io/diegoshock/cineorbe:engine-3.0-beta.4 TEST_IMAGE=ghcr.io/diegoshock/cineorbe:engine-3.0-beta.5 python3 unraid/engine_test.py`.

## Detectar introducciones sin capítulos

En **Administración → Introducciones y créditos**, escribe el nombre exacto y la temporada. Selecciona el tipo de secuencia y pulsa **Analizar temporada**. La vista previa no modifica el catálogo. Confirma cada intervalo con **Guardar marca** y actualiza la biblioteca. Solo se permite un análisis simultáneo, con un máximo de 15 minutos. Los créditos se buscan en los últimos tres minutos, excluyendo el primer 55 % del episodio. El algoritmo reconoce secuencias visualmente repetidas y puede omitir créditos diferentes entre episodios.

La herramienta de terminal `intro_scan.py` también viene incluida en la beta 3. Usa `docker exec Cineorbe-Beta python3 intro_scan.py --series "Nombre de la serie" --season 1 --credits` para consultar créditos. Omite `--credits` para analizar introducciones. Usa el FFmpeg del contenedor y el catálogo local. No descarga vídeos, no extrae audio y no cambia los archivos multimedia.

En la terminal de Unraid, descarga el script y sustituye el título por el nombre exacto de una serie del catálogo.

```bash
curl -fsSL https://raw.githubusercontent.com/diegoshock/CineOrbe/docker-engine/intro_scan.py -o /tmp/cineorbe-intros.py
docker exec -i Cineorbe-Beta python3 - --series "Nombre de la serie" < /tmp/cineorbe-intros.py
```

Por defecto solo se muestran propuestas en segundos. Verifica los intervalos, haz una copia de seguridad de la configuración y, si te parecen correctos, repite el análisis con escritura habilitada.

```bash
docker exec -i Cineorbe-Beta python3 - --series "Nombre de la serie" --apply < /tmp/cineorbe-intros.py
```

Actualiza la biblioteca en el navegador. Durante el intervalo aparece **Saltar introducción**. Puedes ajustar o borrar la marca desde la ficha de cada episodio. La herramienta conserva marcas y edades existentes. Evita ejecutarla durante una restauración o mientras se actualizan los metadatos.

El detector analiza los primeros 180 segundos a un fotograma por segundo y compara cada episodio con hasta cinco referencias de la temporada. Requiere al menos tres episodios distintos de un minuto o más, una secuencia cambiante de 16 segundos como mínimo y coincidencias con dos referencias. Excluye aperturas ya etiquetadas, imágenes estáticas y coincidencias que se prolongan hasta el límite de la muestra. Puede confundir un resumen repetido con una introducción u omitir aperturas variables. Sin `--series` recorre todas las series compatibles, lo que puede aumentar el consumo de CPU y las lecturas del NAS.

La prueba `python3 intro_scan_test.py` genera episodios sintéticos temporales con FFmpeg y usa SQLite en memoria.
