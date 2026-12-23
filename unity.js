// Unity WebGL integration. Unity builds are not bundled: supply a Unity
// loader script (from a trusted HTTPS Unity host or an uploaded engine bundle)
// plus a Unity build URL or WebGL data bundle.

import { bootstrapEngine, engineDetection, validateEngineUrl } from './bootstrap.js';

export function canUseUnity() {
  return engineDetection().unity;
}

export async function prepareUnity({ engineUrl, engineCode } = {}) {
  if (engineCode) return bootstrapEngine('unity', { code: engineCode });
  if (engineUrl && !validateEngineUrl(engineUrl)) throw new Error('Use an approved HTTPS Unity WebGL loader URL.');
  return bootstrapEngine('unity', { url: engineUrl });
}

export function unityWorldHtml(title, { buildUrl, engineUrl, config } = {}) {
  const safeTitle = String(title || 'Unity World').replace(/[<>&"']/g, '');
  const safeBuild = validateEngineUrl(buildUrl || '');
  const safeEngine = validateEngineUrl(engineUrl || '');
  if (!safeBuild) throw new Error('Unity WebGL builds require an HTTPS build URL.');
  const settings = {
    dataUrl: `${safeBuild.replace(/\/$/, '')}/build.data`,
    frameworkUrl: `${safeBuild.replace(/\/$/, '')}/build.framework.js`,
    codeUrl: `${safeBuild.replace(/\/$/, '')}/build.wasm`,
    ...(config && typeof config === 'object' ? config : {}),
  };
  const loader = safeEngine ? `<script src="${safeEngine}"></script>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><style>html,body{margin:0;width:100%;height:100%;background:#07030f;color:#f1efff;font:14px system-ui}#unity-canvas{width:100%;height:100%;display:block}.note{position:fixed;left:12px;bottom:12px;background:rgba(7,3,15,.85);padding:8px 12px;border-radius:10px}</style></head><body><canvas id="unity-canvas"></canvas><div class="note" id="status">Loading ${safeTitle}…</div>${loader}<script>
(async function(){
  const status = document.getElementById('status');
  if (typeof createUnityInstance !== 'function') { status.textContent = 'Unity WebGL loader is not available. Add a Unity engine bundle first.'; return; }
  try {
    const instance = await createUnityInstance(document.getElementById('unity-canvas'), ${JSON.stringify(settings).replace(/</g, '\\u003c')});
    status.hidden = true;
    window.addEventListener('beforeunload', () => instance.Quit());
  } catch (error) { status.textContent = 'Unity build failed to load: ' + (error && error.message ? error.message : String(error)); }
})();
</script></body></html>`;
}
