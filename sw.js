/* Sovereign VR Sandbox — offline app shell. */
const CACHE = 'sovereign-vr-v14';
const ASSETS = [
  './', 'index.html', 'styles.css', 'main.js', 'i18n.js', 'steering-controller.js',
  'vr-engine.js', 'vr-screen.js', 'deploy.js', 'webxr-viewer.js',
  'home-content.js', 'watch.js', 'worlds.js', 'bootstrap.js', 'babylon.js', 'unity.js', 'manifest.webmanifest', 'icon.svg',
  'locales/en.json', 'overlay-controller.js', 'overlay-renderer.js',
  'controller-map.js', 'verification/browser-checks.js',
  'modules/media-formats.js', 'modules/projection.js', 'modules/headset-profile.js',
  'modules/comfort.js', 'modules/scene-registry.js', 'modules/library.js',
  'modules/player.js', 'modules/sandbox-motion.js', 'modules/sandbox-hardware.js', 'modules/device-sensors.js', 'modules/settings.js', 'modules/local-workspace.js', 'modules/game-portal.js', 'modules/smart-ring.js',
  'verification/README.md', 'android/README.md',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('sovereign-vr-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') await cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) || (await cache.match('index.html')) || Response.error();
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  const network = fetch(request).then((response) => {
    if (response.ok && response.type === 'basic') void cache.put(request, response.clone());
    return response;
  }).catch(() => null);
  return cached || (await network) || Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept tokens, API calls, or other non-app paths.
  if (url.pathname.includes('/api/') || url.pathname.includes('/contents/')) return;
  // Deployment explicitly fetches no-store so it never uploads a stale cached file.
  if (request.cache === 'no-store') return;
  const isDocument = request.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  event.respondWith(isDocument ? networkFirst(request) : staleWhileRevalidate(request));
});
