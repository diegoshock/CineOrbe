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
          `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cineorbe</title><style>body{background:#0a090e;color:white;font:18px system-ui;text-align:center;margin:25vh 1rem}a{display:inline-block;border-radius:30px;background:#dc143c;color:white;padding:14px 24px;text-decoration:none}</style><h1>Cineorbe</h1><p>Sin conexión al servidor. Comprueba tu red y el estado de Unraid.</p><a href="/">Reintentar</a></html>`,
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
