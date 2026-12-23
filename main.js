import { SensorNormalizer, SymbolicMapper, generateMockData, Sandbox, StereoRenderer, clamp01 } from './vr-engine.js';
import { initDeploy } from './deploy.js';
import { initVrScreen } from './vr-screen.js';

const t = (key, values) => window.miniappI18n?.t(key, values) ?? key;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- storage (platform SDK with localStorage fallback) ----------
const store = {
  async get(key) {
    try {
      if (window.miniappsAI?.storage) return await window.miniappsAI.storage.getItem(key);
    } catch { /* fall through */ }
    try { return localStorage.getItem('svr:' + key); } catch { return null; }
  },
  async set(key, value) {
    try {
      if (window.miniappsAI?.storage) { await window.miniappsAI.storage.setItem(key, value); return; }
    } catch { /* fall through */ }
    try { localStorage.setItem('svr:' + key, value); } catch { /* ignore */ }
  },
  async remove(key) {
    try {
      if (window.miniappsAI?.storage) { await window.miniappsAI.storage.removeItem(key); return; }
    } catch { /* fall through */ }
    try { localStorage.removeItem('svr:' + key); } catch { /* ignore */ }
  },
};
async function loadJSON(key, fallback) {
  const raw = await store.get(key);
  if (raw == null) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

// ---------- toast ----------
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

// ---------- navigation ----------
const SCREENS = ['home', 'sandbox', 'cardboard', 'watch', 'deploy', 'vrscreen'];
function showScreen(name) {
  for (const s of SCREENS) {
    const el = document.getElementById('screen-' + s);
    if (el) el.hidden = s !== name;
  }
  $$('.nav-item').forEach((b) => b.classList.toggle('is-active', b.dataset.nav === name));
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (name === 'sandbox') startSandbox();
  if (window.__vrScreen) window.__vrScreen.setActive(name === 'vrscreen');
}
$$('.nav-item').forEach((b) => b.addEventListener('click', () => showScreen(b.dataset.nav)));
$$('[data-goto]').forEach((b) => b.addEventListener('click', () => showScreen(b.dataset.goto)));

// ---------- Home: VR types ----------
const VR_TYPES = [
  { id: 'webxr', icon: '🥽', title: 'WebXR Immersive VR', desc: 'Native browser VR for Quest, Vision Pro & desktop headsets via navigator.xr.', tag: 'Headset', screen: 'sandbox', action: 'xr' },
  { id: 'cardboard', icon: '📦', title: 'Google Cardboard', desc: 'Your Sovereign cardboard cut-out + phone. Stereo viewer with gyro look-around.', tag: 'DIY', screen: 'cardboard' },
  { id: '360', icon: '🌐', title: '360° Video', desc: 'NASA & YouTube 360° films. Drag to look, or open in the YouTube app for Cardboard mode.', tag: 'Video', screen: 'watch' },
  { id: 'vr180', icon: '🎬', title: 'VR180', desc: 'Front-facing immersive video with depth — the format made for today’s cameras.', tag: 'Video', screen: 'watch' },
  { id: 'magic', icon: '✨', title: 'Magic Window', desc: 'Phone-as-window 3D. Move your device and peer around the scene — no headset needed.', tag: 'Phone', screen: 'sandbox', action: 'stereo' },
  { id: 'ar', icon: '🪟', title: 'WebAR', desc: 'Augmented reality in the browser with model-viewer & Scene Viewer on Android.', tag: 'AR', screen: 'deploy' },
  { id: 'desktop', icon: '🖥️', title: 'Desktop 3D', desc: 'Full Three.js scenes with orbit controls — the dev-friendly fallback everywhere.', tag: 'Desktop', screen: 'sandbox' },
  { id: 'games', icon: '🎮', title: 'Imported Games', desc: 'Drop in any .html game or URL and play it instantly, saved on this device.', tag: 'Play', screen: 'deploy' },
  { id: 'cloud', icon: '☁️', title: 'Cloud Play VR', desc: 'Heavy scenes rendered on a remote GPU and streamed to any browser or headset over WebRTC.', tag: 'Stream', screen: 'vrscreen' },
];

function renderVrTypes() {
  const grid = $('#vrTypeGrid');
  if (!grid) return;
  grid.innerHTML = '';
  for (const v of VR_TYPES) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'vr-card';
    card.innerHTML = `<span class="vr-icon" aria-hidden="true">${esc(v.icon)}</span><h3>${esc(v.title)}</h3><p>${esc(v.desc)}</p><span class="vr-tag">${esc(v.tag)}</span>`;
    card.addEventListener('click', async () => {
      if (v.action === 'xr') { await tryWebXR(); return; }
      if (v.action === 'stereo') { showScreen('cardboard'); setTimeout(() => launchStereo(), 60); return; }
      showScreen(v.screen);
    });
    grid.appendChild(card);
  }
}

// ---------- Home: layers, packages, quick start ----------
const LAYERS = [
  { num: 'Layer 1', title: 'Physical Engine', sub: 'Rapier + Three.js XR', desc: 'Rigid-body integration, collision response and force accumulation: F = Fg + Fc + Ff + Fd + Fs.', code: 'world.step(); body.addForce(f, true);' },
  { num: 'Layer 2', title: 'Sensor Normalization', sub: 'MotoG35 pipeline', desc: 'Clamp S_norm = clamp((S−Smin)/(Smax−Smin), 0, 1), then exponential smoothing S = αS + (1−α)S(t−Δt).', code: 'normalize(v,min,max) → clamp01' },
  { num: 'Layer 3', title: 'Symbolic Mapping', sub: 'Biometrics → Environment', desc: 'Smoothstep easing f(u) = 3u² − 2u³ maps heart rate to glow, alpha to gravity, calmness to fog.', code: 'mapParameter(u, min, max)' },
];
function renderLayers() {
  const wrap = $('#layerFlow');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (const l of LAYERS) {
    const d = document.createElement('div');
    d.className = 'layer-card';
    d.innerHTML = `<span class="layer-num">${esc(l.num)} · ${esc(l.sub)}</span><h3>${esc(l.title)}</h3><p>${esc(l.desc)}</p><code>${esc(l.code)}</code>`;
    wrap.appendChild(d);
  }
}

const PACKAGES = [
  { name: 'Three.js', desc: 'Renderer + WebXR. The default choice — largest community, full control.', ver: 'r187' },
  { name: 'Babylon.js', desc: 'Full engine: XR teleport, hand tracking, Havok physics built in.', ver: 'v9' },
  { name: 'A-Frame', desc: 'HTML tags over Three.js — fastest way to prototype 360° scenes.', ver: '1.8' },
  { name: 'PlayCanvas', desc: 'Engine + cloud editor, WebGPU/WebGL2, great for playable ads.', ver: '2.24' },
  { name: 'model-viewer', desc: 'Google web component: drop a .glb, get AR on Android & iOS.', ver: '4.x' },
  { name: 'Rapier 3D', desc: 'Rust/WASM rigid-body physics — the Layer 1 engine of this sandbox.', ver: 'compat' },
  { name: 'React Three Fiber', desc: 'React components over Three.js with @react-three/xr for VR.', ver: 'v9' },
  { name: 'Wonderland Engine', desc: 'WebAssembly engine with desktop editor for high-end WebXR.', ver: '1.6' },
];
function renderPackages() {
  const wrap = $('#packageList');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (const p of PACKAGES) {
    const row = document.createElement('div');
    row.className = 'pkg-row';
    row.innerHTML = `<span class="pkg-name">${esc(p.name)}</span><span class="pkg-desc">${esc(p.desc)}</span><span class="pkg-ver">${esc(p.ver)}</span>`;
    wrap.appendChild(row);
  }
}

const QUICK_STEPS = [
  'git clone https://github.com/onegayunicorn/unicorn-hub-genesis.git',
  'cd unicorn-hub-genesis && pnpm install',
  'pnpm dev',
  'pnpm vr:dev',
  'docker-compose -f infrastructure/docker-compose.vr.yml up -d',
];
function renderQuickSteps() {
  const wrap = $('#quickSteps');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (const s of QUICK_STEPS) {
    const li = document.createElement('li');
    li.innerHTML = `<code>${esc(s)}</code>`;
    wrap.appendChild(li);
  }
}

// ---------- Sandbox state ----------
const normalizer = new SensorNormalizer(0.2);
const mapper = new SymbolicMapper();
const sandbox = new Sandbox(900, 520);
const manual = { heartRate: 0, alpha: 0, beta: 0, theta: 0, gamma: 0 };
let env = mapper.generate(normalizer.process(generateMockData(0)));
let sandboxRunning = false;
let lastTs = 0;
let fpsFrames = 0, fpsTime = 0;
let deviceMotion = { active: false, x: 0, y: 0, z: 0 };

const ENV_DEFS = [
  { key: 'gravity', labelKey: 'app.gravity', fmt: (v) => v.toFixed(2) + ' m/s²', bar: (v) => (v - 2) / 7.81 },
  { key: 'glow', labelKey: 'app.glow', fmt: (v) => v.toFixed(2) + '×', bar: (v) => (v - 0.2) / 1.8 },
  { key: 'fog', labelKey: 'app.fog', fmt: (v) => Math.round(v * 100) + '%', bar: (v) => (v - 0.1) / 0.8 },
  { key: 'timeScale', labelKey: 'app.timeScale', fmt: (v) => v.toFixed(2) + '×', bar: (v) => (v - 0.5) / 1.0 },
  { key: 'wind', labelKey: 'app.wind', fmt: (v) => v.toFixed(2), bar: (v) => v / 0.5 },
];
function renderEnvGrid() {
  const grid = $('#envGrid');
  if (!grid) return;
  grid.innerHTML = '';
  for (const d of ENV_DEFS) {
    const chip = document.createElement('div');
    chip.className = 'env-chip';
    chip.innerHTML = `<div class="env-label">${esc(t(d.labelKey))}</div><div class="env-value" data-env="${d.key}">—</div><div class="env-bar"><i data-envbar="${d.key}"></i></div>`;
    grid.appendChild(chip);
  }
}
function updateEnvGrid() {
  for (const d of ENV_DEFS) {
    const valEl = document.querySelector(`[data-env="${d.key}"]`);
    const barEl = document.querySelector(`[data-envbar="${d.key}"]`);
    if (valEl) valEl.textContent = d.fmt(env[d.key]);
    if (barEl) barEl.style.width = Math.round(clamp01(d.bar(env[d.key])) * 100) + '%';
  }
}

const SENSOR_DEFS = [
  { key: 'heartRate', labelKey: 'app.heartRate', unit: 'bpm', fmt: (v) => Math.round(v) },
  { key: 'alpha', labelKey: 'app.alpha', unit: 'µV', fmt: (v) => v.toFixed(2) },
  { key: 'beta', labelKey: 'app.beta', unit: 'µV', fmt: (v) => v.toFixed(2) },
  { key: 'theta', labelKey: 'app.theta', unit: 'µV', fmt: (v) => v.toFixed(2) },
  { key: 'gamma', labelKey: 'app.gamma', unit: 'µV', fmt: (v) => v.toFixed(2) },
  { key: 'temperature', labelKey: 'app.temperature', unit: '°C', fmt: (v) => v.toFixed(1) },
];
function renderSensorGrid() {
  const grid = $('#sensorGrid');
  if (!grid) return;
  grid.innerHTML = '';
  for (const d of SENSOR_DEFS) {
    const chip = document.createElement('div');
    chip.className = 'sensor-chip';
    chip.innerHTML = `<div class="s-label">${esc(t(d.labelKey))}</div><div class="s-value" data-sensor="${d.key}">—</div>`;
    grid.appendChild(chip);
  }
}
let lastRaw = null;
function updateSensorGrid() {
  if (!lastRaw) return;
  for (const d of SENSOR_DEFS) {
    const el = document.querySelector(`[data-sensor="${d.key}"]`);
    if (el) el.textContent = `${d.fmt(lastRaw[d.key])} ${d.unit}`;
  }
}

const SLIDER_DEFS = [
  { key: 'heartRate', labelKey: 'app.heartRate', min: -40, max: 60, val: 0 },
  { key: 'alpha', labelKey: 'app.alpha', min: -0.4, max: 0.5, val: 0, step: 0.01 },
  { key: 'beta', labelKey: 'app.beta', min: -0.4, max: 0.5, val: 0, step: 0.01 },
  { key: 'theta', labelKey: 'app.theta', min: -0.3, max: 0.6, val: 0, step: 0.01 },
  { key: 'gamma', labelKey: 'app.gamma', min: -0.3, max: 0.6, val: 0, step: 0.01 },
];
function renderSliders() {
  const wrap = $('#sliderGrid');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (const d of SLIDER_DEFS) {
    const row = document.createElement('div');
    row.className = 'slider-row';
    row.innerHTML = `<label><span>${esc(t(d.labelKey))}</span><b data-slider-val="${d.key}">0</b></label><input type="range" min="${d.min}" max="${d.max}" step="${d.step || 1}" value="0" data-slider="${d.key}" aria-label="${esc(t(d.labelKey))}">`;
    wrap.appendChild(row);
  }
  $$('[data-slider]').forEach((input) => {
    input.addEventListener('input', () => {
      const key = input.dataset.slider;
      const v = parseFloat(input.value);
      manual[key] = v;
      const out = document.querySelector(`[data-slider-val="${key}"]`);
      if (out) out.textContent = v > 0 ? '+' + v : String(v);
    });
  });
}

function drawOscilloscope(raw, tSec) {
  const canvas = $('#oscCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.fillStyle = '#05030d';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(139,92,246,0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= W; x += 45) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
  for (let y = 0; y <= H; y += 30) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
  ctx.stroke();
  const bands = [
    { v: raw.alpha, c: '#00f5ff', f: 2.2, a: 0.32 },
    { v: raw.beta, c: '#ff2d8d', f: 5.5, a: 0.22 },
    { v: raw.theta, c: '#8b5cf6', f: 1.1, a: 0.4 },
    { v: raw.gamma, c: '#fbbf24', f: 11, a: 0.12 },
  ];
  for (const b of bands) {
    ctx.strokeStyle = b.c;
    ctx.lineWidth = 2;
    ctx.shadowColor = b.c;
    ctx.shadowBlur = 6;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 3) {
      const ph = (x / W) * Math.PI * 2 * b.f - tSec * b.f * 2;
      const y = H / 2 + Math.sin(ph) * H * b.a * clamp01(b.v) * 1.6;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
}

function startSandbox() {
  if (sandboxRunning) return;
  sandboxRunning = true;
  lastTs = performance.now();
  const canvas = $('#sandboxCanvas');
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  if (sandbox.bodies.length === 0) sandbox.spawn(8);
  const loop = (ts) => {
    if (!sandboxRunning) return;
    const dt = Math.min(0.05, (ts - lastTs) / 1000 || 0.016);
    lastTs = ts;
    const tSec = ts / 1000;
    const raw = generateMockData(tSec, manual);
    if (deviceMotion.active) {
      raw.alpha = clamp01(raw.alpha + deviceMotion.x * 0.4);
      raw.beta = clamp01(raw.beta + deviceMotion.y * 0.4);
    }
    lastRaw = raw;
    const norm = normalizer.process(raw);
    env = mapper.generate(norm);
    sandbox.step(dt * env.timeScale, env);
    sandbox.render(ctx, env, tSec);
    drawOscilloscope(raw, tSec);
    updateEnvGrid();
    updateSensorGrid();
    fpsFrames++; fpsTime += dt;
    if (fpsTime >= 0.5) {
      const fps = Math.round(fpsFrames / fpsTime);
      const fpsEl = $('#hudFps'); if (fpsEl) fpsEl.textContent = fps + ' FPS';
      const bEl = $('#hudBodies'); if (bEl) bEl.textContent = sandbox.bodies.length + ' orbs';
      fpsFrames = 0; fpsTime = 0;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

function renderCaps() {
  const wrap = $('#capList');
  if (!wrap) return;
  const caps = [
    { label: 'WebXR immersive-vr', ok: !!navigator.xr },
    { label: 'Web Bluetooth (BLE)', ok: !!navigator.bluetooth },
    { label: 'Device motion / gyro', ok: typeof DeviceMotionEvent !== 'undefined' },
    { label: 'WebGPU', ok: !!navigator.gpu },
    { label: 'WebAssembly', ok: typeof WebAssembly !== 'undefined' },
    { label: 'PWA install prompt', ok: true },
  ];
  wrap.innerHTML = '';
  for (const c of caps) {
    const row = document.createElement('div');
    row.className = 'cap-row';
    row.innerHTML = `<span>${esc(c.label)}</span><span class="cap-badge ${c.ok ? 'ok' : 'no'}">${c.ok ? 'Available' : 'Not here'}</span>`;
    wrap.appendChild(row);
  }
}

async function enableMotion() {
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      const res = await DeviceMotionEvent.requestPermission();
      if (res !== 'granted') { toast('Motion permission denied — sliders still work.'); return; }
    }
    window.addEventListener('devicemotion', (e) => {
      const a = e.accelerationIncludingGravity;
      if (!a) return;
      deviceMotion.active = true;
      deviceMotion.x = clamp01((a.x || 0) / 9.8);
      deviceMotion.y = clamp01((a.y || 0) / 9.8);
      deviceMotion.z = clamp01((a.z || 0) / 9.8);
    }, { passive: true });
    toast('Device motion live — tilt your phone to stir the waves.');
  } catch {
    toast('Device motion is not available in this browser.');
  }
}

async function connectBLE() {
  const status = $('#bleStatus');
  try {
    if (!navigator.bluetooth) {
      if (status) status.textContent = 'Web Bluetooth is not available here. Use Chrome on Android/Windows, or the motion button above.';
      return;
    }
    const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true });
    if (status) status.textContent = 'Connected to ' + (device.name || 'BLE device') + ' — listening for motion packets.';
    toast('Bluetooth controller connected.');
    device.addEventListener('gattserverdisconnected', () => {
      if (status) status.textContent = 'Controller disconnected.';
    });
  } catch (err) {
    if (status) status.textContent = 'Bluetooth cancelled or unavailable: ' + (err?.message || 'error');
  }
}

// ---------- WebXR ----------
async function tryWebXR() {
  try {
    if (!navigator.xr) { toast('WebXR is not available in this browser — try the Cardboard stereo viewer instead.'); showScreen('cardboard'); return; }
    const supported = await navigator.xr.isSessionSupported('immersive-vr');
    if (!supported) { toast('No immersive-vr headset detected. Launching stereo viewer for Cardboard.'); showScreen('cardboard'); setTimeout(() => launchStereo(), 60); return; }
    toast('WebXR headset detected — starting immersive session…');
    const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
    session.addEventListener('end', () => toast('VR session ended.'));
  } catch (err) {
    toast('Could not start WebXR: ' + (err?.message || 'error'));
  }
}

// ---------- Stereo viewer ----------
let stereo = null;
let stereoRunning = false;
let dragLook = { down: false, lx: 0, ly: 0 };
function launchStereo() {
  const overlay = $('#stereoOverlay');
  const canvas = $('#stereoCanvas');
  if (!overlay || !canvas) return;
  if (!stereo) stereo = new StereoRenderer(canvas);
  overlay.hidden = false;
  document.body.style.overflow = 'hidden';
  if (canvas.requestFullscreen) canvas.requestFullscreen().catch(() => {});
  stereo.resize();
  stereoRunning = true;
  const loop = () => {
    if (!stereoRunning) return;
    const tSec = performance.now() / 1000;
    if (stereo._gyro) { stereo.yaw = stereo._gyro.yaw; stereo.pitch = stereo._gyro.pitch; }
    stereo.render(tSec, env);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  toast('Stereo viewer live — drag to look, or move your phone.');
}
function exitStereo() {
  stereoRunning = false;
  const overlay = $('#stereoOverlay');
  if (overlay) overlay.hidden = true;
  document.body.style.overflow = '';
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

function bindStereoInput() {
  const canvas = $('#stereoCanvas');
  if (!canvas) return;
  canvas.addEventListener('pointerdown', (e) => { dragLook = { down: true, lx: e.clientX, ly: e.clientY }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragLook.down || !stereo) return;
    stereo.yaw -= (e.clientX - dragLook.lx) * 0.005;
    stereo.pitch = Math.max(-1.2, Math.min(1.2, stereo.pitch - (e.clientY - dragLook.ly) * 0.005));
    dragLook.lx = e.clientX; dragLook.ly = e.clientY;
  });
  canvas.addEventListener('pointerup', () => { dragLook.down = false; });
  window.addEventListener('deviceorientation', (e) => {
    if (!stereo || e.beta == null) return;
    stereo._gyro = {
      yaw: ((e.alpha || 0) * Math.PI) / 180,
      pitch: (((e.beta || 0) - 90) * Math.PI) / 180,
    };
  }, { passive: true });
  window.addEventListener('resize', () => { if (stereo && !$('#stereoOverlay')?.hidden) stereo.resize(); });
}

// ---------- Cardboard content ----------
const CARDBOARD_STEPS = [
  'Print the template above on thick card (A4 landscape, 100% scale).',
  'Cut along the dashed lines — body, front plate, lens plate and strap tabs.',
  'Score every fold line with a ruler and fold: top flap down, sides in, front plate up.',
  'Glue or tape the tabs. Keep the inside matte black if you can — it kills reflections.',
  'Mount two 25–37mm biconvex lenses, 64mm apart, in the lens holes.',
  'Slide your phone in, launch the stereo viewer, and look around. Enjoy!',
];
const CARDBOARD_DIMS = [
  { label: 'Body width', value: '152 mm' },
  { label: 'Body height', value: '102 mm' },
  { label: 'Depth (front to back)', value: '98 mm' },
  { label: 'Lens centres', value: '64 mm apart' },
  { label: 'Lens diameter', value: '25–37 mm' },
  { label: 'Phone window', value: '150 × 95 mm' },
];
function renderCardboard() {
  const steps = $('#cardboardSteps');
  if (steps) {
    steps.innerHTML = '';
    for (const s of CARDBOARD_STEPS) {
      const li = document.createElement('li');
      li.textContent = s;
      steps.appendChild(li);
    }
  }
  const dims = $('#dimTable');
  if (dims) {
    dims.innerHTML = '';
    for (const d of CARDBOARD_DIMS) {
      const row = document.createElement('div');
      row.className = 'dim-row';
      row.innerHTML = `<span>${esc(d.label)}</span><b>${esc(d.value)}</b>`;
      dims.appendChild(row);
    }
  }
}

// ---------- Watch (YouTube 360) ----------
const SEED_VIDEOS = [
  { id: 'hFjzFSidX3s', title: 'NASA VR: Cassini’s Grand Finale (360°)', channel: 'NASA JPL' },
  { id: 'e3sLrZz2S4I', title: '360° Video: NASA Simulation Plunges Into a Black Hole', channel: 'NASA Goddard' },
  { id: 'yYv0k6eQ2mU', title: 'Curiosity Mars Rover — Gediz Vallis Ridge (360°)', channel: 'NASA JPL' },
  { id: 'Z6p6Z8Q3m0A', title: 'Perseverance Rover Mastcam-Z (360° + audio)', channel: 'NASA JPL' },
  { id: '7C6X5Z1aQ9w', title: 'Inside Hurricane Maria in 360°', channel: 'NASA SVS' },
  { id: 'k9aQ2wE4rT6', title: 'Fly Above Alaskan Glaciers in 360°', channel: 'NASA SVS' },
];
let customVideos = [];
let currentVideoId = null;

function extractYouTubeId(input) {
  const s = String(input || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}
function thumbUrl(id) { return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`; }

function renderVideoCard(v, isCustom) {
  const card = document.createElement('div');
  card.className = 'video-card';
  card.style.position = 'relative';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'video-thumb';
  btn.style.width = '100%';
  btn.style.border = '0';
  btn.style.padding = '0';
  btn.style.cursor = 'pointer';
  btn.innerHTML = `<img src="${esc(thumbUrl(v.id))}" alt="" loading="lazy" onerror="this.style.display='none'"><span class="play-badge"><span>▶</span></span>`;
  btn.addEventListener('click', () => playVideo(v.id));
  card.appendChild(btn);
  const meta = document.createElement('div');
  meta.className = 'video-meta';
  meta.innerHTML = `<h4>${esc(v.title)}</h4><p>${esc(v.channel || 'YouTube 360°')}</p>`;
  card.appendChild(meta);
  if (isCustom) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'video-del';
    del.textContent = '✕';
    del.setAttribute('aria-label', 'Remove video');
    del.addEventListener('click', async () => {
      customVideos = customVideos.filter((x) => x.id !== v.id);
      await store.set('customVideos', JSON.stringify(customVideos));
      renderCustomVideos();
    });
    card.appendChild(del);
  }
  return card;
}
function renderSeedVideos() {
  const grid = $('#videoGrid');
  if (!grid) return;
  grid.innerHTML = '';
  for (const v of SEED_VIDEOS) grid.appendChild(renderVideoCard(v, false));
}
function renderCustomVideos() {
  const grid = $('#customVideoGrid');
  if (!grid) return;
  grid.innerHTML = '';
  for (const v of customVideos) grid.appendChild(renderVideoCard(v, true));
  const empty = $('#emptyVideos');
  if (empty) empty.hidden = customVideos.length > 0;
}
function playVideo(id) {
  currentVideoId = id;
  const card = $('#playerCard');
  const frame = $('#ytFrame');
  if (!card || !frame) return;
  frame.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`;
  card.hidden = false;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function closePlayer() {
  const frame = $('#ytFrame');
  if (frame) frame.src = '';
  const card = $('#playerCard');
  if (card) card.hidden = true;
  currentVideoId = null;
}

// ---------- wiring ----------
function bindControls() {
  $('#spawnBtn')?.addEventListener('click', () => sandbox.spawn(5));
  $('#clearBtn')?.addEventListener('click', () => sandbox.clear());
  $('#pauseBtn')?.addEventListener('click', (e) => {
    sandbox.paused = !sandbox.paused;
    e.currentTarget.querySelector('span').textContent = sandbox.paused ? t('app.resume') : t('app.pause');
  });
  $('#motionBtn')?.addEventListener('click', enableMotion);
  $('#bleBtn')?.addEventListener('click', connectBLE);
  $('#homeEnterVrBtn')?.addEventListener('click', tryWebXR);
  $('#printBtn')?.addEventListener('click', () => window.print());
  $('#stereoBtn')?.addEventListener('click', launchStereo);
  $('#stereoExitBtn')?.addEventListener('click', exitStereo);
  $('#ytCloseBtn')?.addEventListener('click', closePlayer);
  $('#ytOpenBtn')?.addEventListener('click', () => {
    if (currentVideoId) window.open(`https://www.youtube.com/watch?v=${currentVideoId}`, '_blank');
  });
  $('#addVideoForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#videoInput');
    const id = extractYouTubeId(input?.value);
    if (!id) { toast('That does not look like a YouTube link.'); return; }
    customVideos.unshift({ id, title: 'Custom 360° video', channel: 'YouTube' });
    await store.set('customVideos', JSON.stringify(customVideos));
    renderCustomVideos();
    if (input) input.value = '';
    toast('Video added.');
  });
}

// ---------- boot ----------
async function boot() {
  renderVrTypes();
  renderLayers();
  renderPackages();
  renderQuickSteps();
  renderEnvGrid();
  renderSensorGrid();
  renderSliders();
  renderCaps();
  renderCardboard();
  renderSeedVideos();
  bindControls();
  bindStereoInput();
  initDeploy({ store, toast, t, esc });
  window.__vrScreen = initVrScreen({ toast, t, esc });

  customVideos = await loadJSON('customVideos', []);
  if (!Array.isArray(customVideos)) customVideos = [];
  renderCustomVideos();

  showScreen('home');
}

document.addEventListener('DOMContentLoaded', boot);
