// Babylon.js integration. Babylon is not bundled; supply an approved HTTPS
// Babylon engine script (e.g. cdn.babylonjs.com/babylon.js) or upload one as
// an engine bundle, then launch a Babylon world in the sandboxed game frame.

import { bootstrapEngine, engineDetection, validateEngineUrl } from './bootstrap.js';

export const BABYLON_ENGINE_CDN = 'https://cdn.babylonjs.com/babylon.js';

export function canUseBabylon() {
  return engineDetection().babylon;
}

export async function prepareBabylon({ engineUrl, engineCode } = {}) {
  const check = engineDetection();
  if (!check.webgl) throw new Error('WebGL is unavailable on this device.');
  if (engineCode) return bootstrapEngine('babylon', { code: engineCode });
  if (engineUrl && !validateEngineUrl(engineUrl)) throw new Error('Use an approved HTTPS Babylon.js CDN URL.');
  return bootstrapEngine('babylon', { url: engineUrl || BABYLON_ENGINE_CDN });
}

export function babylonWorldHtml(title, { sceneScript, engineUrl } = {}) {
  const safeTitle = String(title || 'Babylon World').replace(/[<>&"']/g, '');
  const src = validateEngineUrl(engineUrl || BABYLON_ENGINE_CDN) || BABYLON_ENGINE_CDN;
  const script = typeof sceneScript === 'string' ? sceneScript : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#07030f;color:#f1efff;font:14px system-ui}#renderCanvas{width:100%;height:100%;display:block;touch-action:none}.note{position:fixed;left:12px;bottom:12px;background:rgba(7,3,15,.8);padding:8px 12px;border-radius:10px}</style></head><body><canvas id="renderCanvas"></canvas><div class="note">${safeTitle}</div><script src="${src}"></script><script>${script || `
if (!window.BABYLON) { document.querySelector('.note').textContent = 'Babylon.js did not load.'; }
else {
  const canvas = document.getElementById('renderCanvas');
  const engine = new BABYLON.Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true });
  const scene = new BABYLON.Scene(engine);
  scene.clearColor = new BABYLON.Color4(0.03, 0.01, 0.06, 1);
  const camera = new BABYLON.ArcRotateCamera('camera', Math.PI / 4, Math.PI / 3, 8, BABYLON.Vector3.Zero(), scene);
  camera.attachControl(canvas, true);
  new BABYLON.HemisphericLight('light', new BABYLON.Vector3(0, 1, 0), scene);
  const sphere = BABYLON.MeshBuilder.CreateSphere('orb', { diameter: 2 }, scene);
  const mat = new BABYLON.StandardMaterial('orbMat', scene);
  mat.emissiveColor = new BABYLON.Color3(0, 0.65, 0.8);
  sphere.material = mat;
  engine.runRenderLoop(() => { sphere.rotation.y += 0.008; scene.render(); });
  window.addEventListener('resize', () => engine.resize());
}`}</script></body></html>`;
}
