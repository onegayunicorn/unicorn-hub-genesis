// Optional engine bootstrap. Babylon.js and Unity WebGL are large runtimes and
// are NOT bundled with this miniapp. They load only when the user supplies a
// trusted HTTPS engine URL or an uploaded engine script, or when a world HTML
// bundle includes its own runtime.

const APPROVED_CDN_ORIGINS = ['cdn.jsdelivr.net', 'unpkg.com', 'cdn.babylonjs.com', 'cdnjs.cloudflare.com'];
const loaded = new Map();

export function validateEngineUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (!url.hostname.endsWith('.unity3d.com') && !APPROVED_CDN_ORIGINS.includes(url.hostname)) return null;
    return url.href;
  } catch { return null; }
}

export function loadScript(url, { id } = {}) {
  const safeUrl = validateEngineUrl(url);
  if (!safeUrl) return Promise.reject(new Error('Engine URL must be HTTPS from an approved CDN or Unity host.'));
  if (loaded.has(safeUrl)) return loaded.get(safeUrl);
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = safeUrl;
    script.async = true;
    if (id) script.id = id;
    script.onload = () => resolve(safeUrl);
    script.onerror = () => { loaded.delete(safeUrl); script.remove(); reject(new Error('Engine script failed to load.')); };
    document.head.appendChild(script);
  });
  loaded.set(safeUrl, promise);
  return promise;
}

export function loadInlineScript(code, { id } = {}) {
  if (typeof code !== 'string' || code.length > 256 * 1024) return Promise.reject(new Error('Engine script is missing or too large.'));
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.textContent = code;
    script.async = false;
    if (id) script.id = id;
    script.onerror = () => { script.remove(); reject(new Error('Engine script could not run.')); };
    document.head.appendChild(script);
    resolve(id || 'inline-engine');
  });
}

export async function bootstrapEngine(engine, { url, code, t } = {}) {
  const translate = typeof t === 'function' ? t : (key) => key;
  if (engine === 'babylon') {
    if (window.BABYLON?.Engine) return { ready: true, name: 'Babylon.js' };
    if (code) { await loadInlineScript(code, { id: 'babylon-engine' }); return { ready: !!window.BABYLON, name: 'Babylon.js' }; }
    if (url) { await loadScript(url, { id: 'babylon-engine' }); return { ready: !!window.BABYLON, name: 'Babylon.js' }; }
    throw new Error(translate('app.portalNoEngine'));
  }
  if (engine === 'unity') {
    if (typeof window.createUnityInstance === 'function') return { ready: true, name: 'Unity WebGL' };
    if (code) { await loadInlineScript(code, { id: 'unity-engine' }); return { ready: typeof window.createUnityInstance === 'function', name: 'Unity WebGL' }; }
    if (url) { await loadScript(url, { id: 'unity-engine' }); return { ready: typeof window.createUnityInstance === 'function', name: 'Unity WebGL' }; }
    throw new Error(translate('app.portalNoEngine'));
  }
  return { ready: true, name: engine };
}

export function engineDetection() {
  return {
    babylon: !!window.BABYLON?.Engine,
    unity: typeof window.createUnityInstance === 'function',
    webxr: !!navigator.xr,
    webgl: (() => {
      try {
        const canvas = document.createElement('canvas');
        return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
      } catch { return false; }
    })(),
  };
}
