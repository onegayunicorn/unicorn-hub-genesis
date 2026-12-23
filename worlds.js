// World catalog and launch helpers. Built-in worlds are seeded on first run
// so the portal is never empty; user worlds and bundles are saved like user
// content and can be removed or replaced.

export const WORLD_STORAGE_KEY = 'portalWorlds';
export const BUNDLE_STORAGE_KEY = 'portalBundles';

export const DEFAULT_WORLDS = [
  {
    id: 'world-sandbox',
    name: 'Sovereign Sandbox',
    engine: 'webxr',
    description: 'Canvas physics world driven by real device tilt, gamepad and smart ring gestures.',
    builtIn: true,
    screen: 'sandbox',
  },
  {
    id: 'world-stereo',
    name: 'Cardboard Vista',
    engine: 'webxr',
    description: 'Stereo panorama with drag and gyro look-around for phone viewers.',
    builtIn: true,
    screen: 'cardboard',
    action: 'stereo',
  },
  {
    id: 'world-cinema',
    name: '360° Cinema',
    engine: 'video',
    description: 'Verified NASA 360° films and local media playback.',
    builtIn: true,
    screen: 'watch',
  },
];

export const ENGINE_LABELS = {
  webxr: 'WebXR',
  babylon: 'Babylon.js',
  unity: 'Unity WebGL',
  html: 'HTML bundle',
  video: '360° video',
  url: 'HTTPS world',
};

export function validHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048 ? url.href : null;
  } catch { return null; }
}

export function safeWorlds(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 40).filter((world) => {
    if (!world || typeof world.id !== 'string' || typeof world.name !== 'string') return false;
    if (world.builtIn) return false;
    if (world.kind === 'url') return !!validHttpsUrl(world.url);
    return world.kind === 'bundle' && typeof world.bundleId === 'string';
  }).map((world) => ({
    id: world.id.slice(0, 80),
    name: world.name.slice(0, 80),
    engine: typeof world.engine === 'string' ? world.engine.slice(0, 24) : 'html',
    description: typeof world.description === 'string' ? world.description.slice(0, 180) : '',
    ...(world.kind === 'url' ? { kind: 'url', url: validHttpsUrl(world.url) } : { kind: 'bundle', bundleId: world.bundleId.slice(0, 80) }),
  }));
}

export async function loadWorlds(store) {
  const raw = await store.get(WORLD_STORAGE_KEY);
  if (raw == null) {
    const seeded = DEFAULT_WORLDS.slice();
    await store.set(WORLD_STORAGE_KEY, JSON.stringify(seeded));
    return seeded;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_WORLDS.slice();
    // Preserve built-ins even if an older saved list omitted them.
    const custom = safeWorlds(parsed);
    return [...DEFAULT_WORLDS, ...custom];
  } catch { return DEFAULT_WORLDS.slice(); }
}

export async function saveCustomWorlds(store, worlds) {
  await store.set(WORLD_STORAGE_KEY, JSON.stringify(safeWorlds(worlds)));
}

export function launchWorld(world, { bundle, showScreen, launchStereo, openGame }) {
  if (!world) return;
  if (world.builtIn) {
    if (world.action === 'stereo') {
      showScreen(world.screen);
      setTimeout(() => launchStereo?.(), 60);
    } else {
      showScreen(world.screen);
    }
    return;
  }
  if (world.kind === 'url') {
    openGame({ name: world.name, kind: 'url', url: world.url });
    return;
  }
  if (bundle) {
    openGame({ name: world.name, kind: 'file', html: bundle.content });
  }
}
