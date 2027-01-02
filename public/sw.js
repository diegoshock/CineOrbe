// Keep authenticated requests and streaming traffic on the network.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (
    request.mode !== "navigate" ||
    request.method !== "GET" ||
    new URL(request.url).pathname !== "/"
  )
    return;
  event.respondWith(
    fetch(request).catch(
      () =>
        new Response(
          `<!doctype html><html lang="es"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cineorbe · Sin conexión</title>
<style>
body{background:radial-gradient(ellipse at 10% 0%,#4a1022,transparent 65%),#09080d;color:white;font:17px system-ui;margin:10vh auto;padding:20px;max-width:880px;min-height:80vh}
main{background:#fff1;border:1px solid #fff3;border-radius:32px;padding:24px}
small{letter-spacing:.19em}p{color:#ddd;line-height:1.6}
video{width:100%;max-height:55vh;border-radius:18px;margin-top:20px}
input{max-width:100%}a,input::file-selector-button{display:inline-block;border:0;border-radius:30px;background:#c81037;color:white;padding:13px 20px;margin:8px;font:inherit;text-decoration:none}
</style><main><small>CINEORBE</small><h1>Sin conexión</h1>
<p>Abre un vídeo guardado en este dispositivo. La reproducción será local y no se sincronizará con el servidor.</p>
<input aria-label="Vídeo descargado" type="file" accept="video/*,.mkv">
<video hidden controls playsinline></video><p role="status"></p>
<a href="/">Reconectar</a></main>
<script>
const input=document.querySelector("input"), video=document.querySelector("video"), statusLine=document.querySelector("[role=status]");
input.onchange=()=>{
 const file=input.files[0];if(!file)return;
 if(video.src) URL.revokeObjectURL(video.src);
 statusLine.textContent=file.name;
 video.hidden=false;video.src=URL.createObjectURL(file);
 video.play().catch(()=>{statusLine.textContent="Pulsa reproducir o comprueba el formato del vídeo."})
};
video.onerror=()=>{statusLine.textContent="Formato no compatible. Prueba con el reproductor del dispositivo."};
</script></html>`,
          {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            },
          },
        ),
    ),
  );
});
