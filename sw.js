/* Metrado de Campo — guarda la app en el celular para que abra sin internet.
   Al publicar una versión nueva, cambie VERSION: el celular la descarga sola la próxima vez que tenga señal. */
const VERSION = 'mc-v1.3.0';
const ARCHIVOS = ['./', 'index.html', 'estilos.css', 'logica.js', 'app.js', 'manifest.webmanifest',
                  'icono-192.png', 'icono-512.png'];

self.addEventListener('install', function (e) {
  // cache: 'reload' = bajar los archivos de internet (no la copia que el navegador guardó hace unos minutos)
  e.waitUntil(caches.open(VERSION).then(function (c) {
    return c.addAll(ARCHIVOS.map(function (u) { return new Request(u, { cache: 'reload' }); }));
  }).then(function () {
    return self.skipWaiting();
  }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (claves) {
    return Promise.all(claves.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;   // el Sheet va directo
  e.respondWith(caches.open(VERSION).then(function (cache) {
    return cache.match(req, { ignoreSearch: true }).then(function (guardado) {
      // Primero lo guardado (abre al instante y sin señal); de fondo se trae la versión nueva si hay internet
      const red = fetch(req).then(function (resp) {
        if (resp && resp.ok) cache.put(req, resp.clone());
        return resp;
      }).catch(function () { return null; });
      if (guardado) return guardado;
      return red.then(function (resp) {
        if (resp) return resp;
        if (req.mode === 'navigate') return cache.match('index.html');
        return new Response('', { status: 504 });
      });
    });
  }));
});
