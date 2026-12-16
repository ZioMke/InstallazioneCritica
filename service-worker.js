/* Service worker — AUDIO INSTALLATION CONTROLLER
   Strategia: prima la rete (così i file aggiornati sul server arrivano subito),
   con ripiego sulla copia in cache se la rete manca o è lenta.
   Così l'app funziona anche offline dopo la prima apertura.
   Quando pubblichi nuovi file, aumenta CACHE_VERSION. */
const CACHE_VERSION = 'aic-v1.0.0';
const NETWORK_TIMEOUT_MS = 4000;

const PRECACHE = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png',
  './assets/audio/pannello1.mp3',
  './assets/audio/pannello2.mp3',
  './assets/audio/pannello3.mp3',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => Promise.all(PRECACHE.map((url) =>
        cache.add(new Request(url, { cache: 'reload' })).catch(() => { /* un file mancante non blocca l'installazione */ })
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (res) => { clearTimeout(timer); resolve(res); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.headers.has('range')) return;  // richieste parziali: lasciale al browser

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const network = fetch(req).then((res) => {
      if (res && res.ok && res.status === 200 && res.type === 'basic') {
        cache.put(req, res.clone()).catch(() => {});
      }
      return res;
    });
    network.catch(() => {});  // evita errori non gestiti se rispondiamo dalla cache

    const cached = await cache.match(req, { ignoreSearch: true }) ||
      (req.mode === 'navigate' ? await cache.match('./index.html') : null);

    if (!cached) {
      // Nessuna copia locale: aspetta la rete senza limite di tempo.
      try { return await network; }
      catch (e) { return new Response('Offline e risorsa non in cache', { status: 503, statusText: 'Offline' }); }
    }
    // Copia locale presente: usa la rete se risponde in tempo, altrimenti la cache.
    try { return await withTimeout(network, NETWORK_TIMEOUT_MS); }
    catch (e) { return cached; }
  })());
});
