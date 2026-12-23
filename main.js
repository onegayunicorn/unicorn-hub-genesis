import { SensorNormalizer, SymbolicMapper, Sandbox, StereoRenderer, clamp01 } from './vr-engine.js';
import { GamepadDriver, BatteryDriver, GeolocationDriver, probeCapabilities } from './modules/device-sensors.js';
import { initDeploy } from './deploy.js';
import { initVrScreen } from './vr-screen.js';
import { enterWebXR } from './webxr-viewer.js';
import { renderHome } from './home-content.js';
import { initWatch } from './watch.js';
import { initI18n, t } from './i18n.js';
import { initOverlay } from './overlay-controller.js';
import { initLocalWorkspace } from './modules/local-workspace.js';
import { initSceneRegistry } from './modules/scene-registry.js';
import { initSandboxMotion } from './modules/sandbox-motion.js';
import { initSandboxHardware } from './modules/sandbox-hardware.js';
import { initGamePortal } from './modules/game-portal.js';
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const store = {
  async get(key) {
    try {
      if (window.miniappsAI?.storage) return await window.miniappsAI.storage.getItem(key);
    } catch { /* use local fallback */ }
    try { return localStorage.getItem('svr:' + key); } catch { return null; }
  },
  async set(key, value) {
    try {
      if (window.miniappsAI?.storage) {
        await window.miniappsAI.storage.setItem(key, value);
        return true;
      }
    } catch { /* try local fallback */ }
    try { localStorage.setItem('svr:' + key, value); return true; }
    catch { return false; }
  },
  async remove(key) {
    try {
      if (window.miniappsAI?.storage) await window.miniappsAI.storage.removeItem(key);
    } catch { /* still purge local legacy value */ }
    try { localStorage.removeItem('svr:' + key); } catch { /* ignore */ }
  },
};

let toastTimer = null;
function toast(message) {
  const element = $('#toast');
  if (!element) return;
  element.textContent = message;
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 3600);
}

const SCREENS = ['home', 'library', 'player', 'sandbox', 'portal', 'cardboard', 'watch', 'deploy', 'vrscreen', 'overlay', 'settings'];
let sandboxRunning = false;
let sandboxRaf = null;
let watch = null;
let overlay = null;
let workspace = null;
let sandboxScene = 'calibration';
let sandboxSeeded = false;
let sandboxHardware = null;
let gamePortal = null;

function showScreen(name) {
  if (!SCREENS.includes(name)) return;
  for (const screen of SCREENS) {
    const element = document.getElementById('screen-' + screen);
    if (element) element.hidden = screen !== name;
  }
  $$('.nav-item').forEach((button) => {
    const selected = button.dataset.nav === name;
    button.classList.toggle('is-active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (name === 'sandbox') startSandbox(); else stopSandbox();
  motionController?.onScreenChange(name);
  sandboxHardware?.onScreenChange(name);
  gamePortal?.onScreenChange(name);
  if (name !== 'watch') watch?.closePlayer();
  window.__vrScreen?.setActive(name === 'vrscreen');
  overlay?.setActive(name === 'overlay');
  workspace?.setActive(name);
}
$$('.nav-item').forEach((button) => button.addEventListener('click', () => showScreen(button.dataset.nav)));
$$('[data-goto]').forEach((button) => button.addEventListener('click', () => showScreen(button.dataset.goto)));

// ---------- Sandbox ----------
// Real sensor state. Nothing here is synthesized: tilt comes from
// DeviceOrientationEvent/DeviceMotionEvent (SteeringController), the gamepad
// from navigator.getGamepads(), battery from navigator.getBattery(),
// location from navigator.geolocation, and BLE from Web Bluetooth GATT.
// Until a driver delivers a real sample the corresponding panel shows an
// honest empty state instead of invented numbers.
const normalizer = new SensorNormalizer(0.2);
const mapper = new SymbolicMapper();
const sandbox = new Sandbox(900, 520);
const realSensors = {
  tilt: null, // { source, alpha, beta, gamma, ax, ay, az, value, timestamp }
  gamepad: null, // { id, axes, buttons, steering, timestamp }
  battery: null, // { level, charging, timestamp }
  geo: null, // { latitude, longitude, accuracy, speed, heading, timestamp }
  ble: null, // { device, service, characteristic, text, number, timestamp }
};
// Environment is derived only from real samples. Until tilt/gamepad data
// arrives, use a neutral resting environment (no invented biometrics).
let env = mapper.generate(normalizer.process({
  heartRate: 72, hrv: 52, alpha: 0.5, beta: 0.5, theta: 0.5, gamma: 0.5, temperature: 36.6,
}));
let lastTs = 0;
let fpsFrames = 0;
let fpsTime = 0;
let lastRaw = null;
const deviceMotion = { active: false, x: 0, y: 0 };
let motionController = null;
let gamepadDriver = null;
let batteryDriver = null;
let geoDriver = null;

const ENV_DEFS = [
  { key: 'gravity', labelKey: 'app.gravity', fmt: (v) => v.toFixed(2) + ' m/s²', bar: (v) => (v - 2) / 7.81 },
  { key: 'drag', labelKey: 'app.drag', fmt: (v) => v.toFixed(3), bar: (v) => (v - 0.05) / 0.25 },
  { key: 'wind', labelKey: 'app.wind', fmt: (v) => (v >= 0 ? '+' : '') + v.toFixed(2), bar: (v) => (v + 0.5) / 1.0 },
];
// Real sensor panels. Each entry reads from a live driver; `get` returns null
// until the first real sample arrives, and the panel shows an empty state.
const SENSOR_DEFS = [
  { key: 'tilt', labelKey: 'app.sensorTilt', get: () => realSensors.tilt, fmt: (s) => s.source === 'orientation' ? `α ${s.alpha?.toFixed(0) ?? '—'}° β ${s.beta?.toFixed(0) ?? '—'}° γ ${s.gamma?.toFixed(0) ?? '—'}°` : `ax ${s.ax?.toFixed(1) ?? '—'} ay ${s.ay?.toFixed(1) ?? '—'} az ${s.az?.toFixed(1) ?? '—'}` },
  { key: 'steer', labelKey: 'app.sensorSteer', get: () => realSensors.tilt, fmt: (s) => (s.value >= 0 ? '+' : '') + s.value.toFixed(2) },
  { key: 'gamepad', labelKey: 'app.sensorGamepad', get: () => realSensors.gamepad, fmt: (s) => s.id ? `${s.id.slice(0, 18)} · ${(s.steering >= 0 ? '+' : '') + s.steering.toFixed(2)}` : '—' },
  { key: 'battery', labelKey: 'app.sensorBattery', get: () => realSensors.battery, fmt: (s) => `${s.level}%${s.charging ? ' · ' + t('app.charging') : ''}` },
  { key: 'geo', labelKey: 'app.sensorGeo', get: () => realSensors.geo, fmt: (s) => `${s.latitude.toFixed(4)}, ${s.longitude.toFixed(4)}` },
  { key: 'ble', labelKey: 'app.sensorBle', get: () => realSensors.ble, fmt: (s) => s.text ?? (s.number !== null ? String(s.number) : '—') },
  { key: 'ring', labelKey: 'app.ringGesture', get: () => gamePortal?.ringSample, fmt: (s) => s.gesture ? `${s.gesture}${typeof s.ax === 'number' ? ` · ${s.ax.toFixed(2)}, ${s.ay.toFixed(2)}, ${s.az.toFixed(2)}` : ''}` : '—' },
];

function renderSandboxControls() {
  const envGrid = $('#envGrid');
  if (envGrid) {
    envGrid.replaceChildren();
    for (const def of ENV_DEFS) {
      const chip = document.createElement('div');
      chip.className = 'env-chip';
      const label = document.createElement('div');
      label.className = 'env-label';
      label.textContent = t(def.labelKey);
      const value = document.createElement('div');
      value.className = 'env-value';
      value.dataset.env = def.key;
      value.textContent = '—';
      const bar = document.createElement('div');
      bar.className = 'env-bar';
      const fill = document.createElement('i');
      fill.dataset.envbar = def.key;
      bar.appendChild(fill);
      chip.append(label, value, bar);
      envGrid.appendChild(chip);
    }
  }
  const sensors = $('#sensorGrid');
  if (sensors) {
    sensors.replaceChildren();
    for (const def of SENSOR_DEFS) {
      const chip = document.createElement('div');
      chip.className = 'sensor-chip';
      const label = document.createElement('div');
      label.className = 's-label';
      label.textContent = t(def.labelKey);
      const value = document.createElement('div');
      value.className = 's-value';
      value.dataset.sensor = def.key;
      value.textContent = '—';
      chip.append(label, value);
      sensors.appendChild(chip);
    }
  }
}

function updateSandboxPanels() {
  for (const def of ENV_DEFS) {
    const value = document.querySelector(`[data-env="${def.key}"]`);
    const bar = document.querySelector(`[data-envbar="${def.key}"]`);
    if (value) value.textContent = def.fmt(env[def.key]);
    if (bar) bar.style.width = Math.round(clamp01(def.bar(env[def.key])) * 100) + '%';
  }
  for (const def of SENSOR_DEFS) {
    const value = document.querySelector(`[data-sensor="${def.key}"]`);
    if (!value) continue;
    const sample = def.get ? def.get() : null;
    if (!sample) { value.textContent = t('app.noSensorData'); continue; }
    try { value.textContent = def.fmt(sample); } catch { value.textContent = t('app.noSensorData'); }
  }
}

function drawOscilloscope(raw, seconds) {
  const canvas = $('#oscCanvas');
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  const width = canvas.width;
  const height = canvas.height;
  ctx.fillStyle = '#05030d';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = 'rgba(139,92,246,0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= width; x += 45) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
  for (let y = 0; y <= height; y += 30) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
  ctx.stroke();
  // Live traces from real drivers only: tilt steering, gamepad steering,
  // and the keyboard fallback value. No synthetic bands.
  const traces = [
    { value: raw.tilt, color: '#00f5ff', frequency: 2.2, amplitude: 0.32 },
    { value: raw.gamepad, color: '#ff2d8d', frequency: 5.5, amplitude: 0.22 },
    { value: raw.keyboard, color: '#fbbf24', frequency: 11, amplitude: 0.12 },
  ];
  for (const band of traces) {
    ctx.strokeStyle = band.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= width; x += 3) {
      const phase = (x / width) * Math.PI * 2 * band.frequency - seconds * band.frequency * 2;
      const y = height / 2 + Math.sin(phase) * height * band.amplitude * clamp01(band.value) * 1.6;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function startSandbox() {
  if (sandboxRunning || $('#screen-sandbox')?.hidden) return;
  const ctx = $('#sandboxCanvas')?.getContext('2d');
  if (!ctx) return;
  sandboxRunning = true;
  lastTs = performance.now();
  if (!sandboxSeeded) {
    if (sandbox.bodies.length === 0) sandbox.spawn(8);
    sandboxSeeded = true;
  }
  const initialFps = $('#hudFps');
  const initialBodies = $('#hudBodies');
  if (initialFps) initialFps.textContent = t('app.sandboxHudFps', { value: '—' });
  if (initialBodies) initialBodies.textContent = t('app.sandboxHudBodies', { value: sandbox.bodies.length });
  const loop = (timestamp) => {
    if (!sandboxRunning) return;
    const dt = Math.min(0.05, (timestamp - lastTs) / 1000 || 0.016);
    lastTs = timestamp;
    const seconds = timestamp / 1000;
    // Real input only: live tilt steering, gamepad axis, keyboard fallback,
    // or smart ring gesture. Whichever is actively providing input wins.
    const tiltValue = deviceMotion.active ? deviceMotion.x : 0;
    const gamepadValue = Math.abs(realSensors.gamepad?.steering ?? 0) > 0.02 ? realSensors.gamepad.steering : 0;
    const keyboardValue = motionController?.mode === 'keyboard' ? (motionController.value ?? 0) : 0;
    const ringSample = gamePortal?.ringSample;
    const ringGesture = ringSample?.gesture || null;
    const ringSteer = ringGesture === 'swipe_right' || ringGesture === 'rotate_right' ? 0.75
      : ringGesture === 'swipe_left' || ringGesture === 'rotate_left' ? -0.75
      : 0;
    const steer = tiltValue || gamepadValue || keyboardValue || ringSteer;
    const activeSource = tiltValue ? 'tilt' : gamepadValue ? 'gamepad' : keyboardValue ? 'keyboard' : ringSteer ? 'ring' : 'none';
    const raw = {
      tilt: clamp01((tiltValue + 1) / 2),
      gamepad: clamp01((gamepadValue + 1) / 2),
      keyboard: clamp01((keyboardValue + 1) / 2),
    };
    lastRaw = raw;
    // Tilt/sideways steering becomes real horizontal acceleration so the
    // spheres roll left or right and their rotation follows their travel.
    env = {
      gravity: 2 + (1 - Math.abs(steer)) * 7.81 + (ringGesture === 'up' ? 1.2 : ringGesture === 'down' ? -1.2 : 0),
      drag: 0.05 + clamp01(Math.abs(gamepadValue)) * 0.25,
      wind: steer * 0.5,
      tiltForce: steer * 1.6,
      source: activeSource,
      glow: 1,
      fog: 0,
      pulse: 0,
      timeScale: 1,
      temp: 0,
    };
    sandbox.step(dt, env);
    sandbox.render(ctx, { ...env, scene: sandboxScene }, seconds);
    drawOscilloscope(raw, seconds);
    updateSandboxPanels();
    fpsFrames++;
    fpsTime += dt;
    if (fpsTime >= 0.5) {
      const fps = Math.round(fpsFrames / fpsTime);
      const fpsElement = $('#hudFps');
      const bodiesElement = $('#hudBodies');
      if (fpsElement) fpsElement.textContent = t('app.sandboxHudFps', { value: fps });
      if (bodiesElement) bodiesElement.textContent = t('app.sandboxHudBodies', { value: sandbox.bodies.length });
      fpsFrames = 0;
      fpsTime = 0;
    }
    sandboxRaf = requestAnimationFrame(loop);
  };
  sandboxRaf = requestAnimationFrame(loop);
}

function stopSandbox() {
  sandboxRunning = false;
  if (sandboxRaf != null) cancelAnimationFrame(sandboxRaf);
  sandboxRaf = null;
}

async function tryWebXR() {
  try {
    const result = await enterWebXR({ t, toast });
    if (result === 'unsupported') { toast(t('app.xrUnsupported')); showScreen('cardboard'); }
    else if (result === 'started') toast(t('app.xrStarted'));
  } catch (error) {
    console.warn('WebXR start failed:', error);
    toast(t('app.xrError'));
  }
}

// ---------- Stereo viewer ----------
let stereo = null;
let stereoRunning = false;
let stereoRaf = null;
let dragLook = { down: false, lx: 0, ly: 0 };

function launchStereo() {
  if (stereoRunning) return;
  const overlay = $('#stereoOverlay');
  const canvas = $('#stereoCanvas');
  if (!overlay || !canvas) return;
  if (!stereo) stereo = new StereoRenderer(canvas);
  overlay.hidden = false;
  document.body.style.overflow = 'hidden';
  stereo.resize();
  stereoRunning = true;
  const loop = () => {
    if (!stereoRunning) return;
    if (stereo._gyro) { stereo.yaw = stereo._gyro.yaw; stereo.pitch = stereo._gyro.pitch; }
    stereo.render(performance.now() / 1000, env);
    stereoRaf = requestAnimationFrame(loop);
  };
  stereoRaf = requestAnimationFrame(loop);
  try { canvas.requestFullscreen?.().catch(() => {}); } catch { /* inline stereo still works */ }
  toast(t('app.stereoLive'));
}

function exitStereo() {
  stereoRunning = false;
  if (stereoRaf != null) cancelAnimationFrame(stereoRaf);
  stereoRaf = null;
  const overlay = $('#stereoOverlay');
  if (overlay) overlay.hidden = true;
  document.body.style.overflow = '';
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

function bindStereoInput() {
  const canvas = $('#stereoCanvas');
  if (!canvas) return;
  canvas.addEventListener('pointerdown', (event) => {
    dragLook = { down: true, lx: event.clientX, ly: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!dragLook.down || !stereo) return;
    stereo.yaw -= (event.clientX - dragLook.lx) * 0.005;
    stereo.pitch = Math.max(-1.2, Math.min(1.2, stereo.pitch - (event.clientY - dragLook.ly) * 0.005));
    dragLook.lx = event.clientX;
    dragLook.ly = event.clientY;
  });
  const stopDrag = () => { dragLook.down = false; };
  canvas.addEventListener('pointerup', stopDrag);
  canvas.addEventListener('pointercancel', stopDrag);
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && stereoRunning) exitStereo();
  });
  window.addEventListener('deviceorientation', (event) => {
    if (!stereo || !stereoRunning || event.beta == null) return;
    stereo._gyro = { yaw: ((event.alpha || 0) * Math.PI) / 180, pitch: (((event.beta || 0) - 90) * Math.PI) / 180 };
  }, { passive: true });
  window.addEventListener('resize', () => { if (stereo && stereoRunning) stereo.resize(); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && stereoRunning) exitStereo(); });
}

function renderCardboard() {
  const steps = $('#cardboardSteps');
  if (steps) {
    steps.replaceChildren();
    for (let index = 1; index <= 6; index++) {
      const item = document.createElement('li');
      item.textContent = t(`app.cardboardStep${index}`);
      steps.appendChild(item);
    }
  }
  const dimensions = $('#dimTable');
  if (dimensions) {
    dimensions.replaceChildren();
    const values = [
      [t('app.dimBodyWidth'), '152 mm'], [t('app.dimBodyHeight'), '102 mm'],
      [t('app.dimDepth'), '98 mm'], [t('app.dimLensCentres'), '64 mm'],
      [t('app.dimLensDiameter'), '25–37 mm'], [t('app.dimPhoneWindow'), '150 × 95 mm'],
    ];
    for (const [label, value] of values) {
      const row = document.createElement('div');
      row.className = 'dim-row';
      const name = document.createElement('span');
      name.textContent = label;
      const amount = document.createElement('b');
      amount.textContent = value;
      row.append(name, amount);
      dimensions.appendChild(row);
    }
  }
}

function bindControls() {
  $('#spawnBtn')?.addEventListener('click', () => sandbox.spawn(5));
  $('#clearBtn')?.addEventListener('click', () => sandbox.clear());
  $('#pauseBtn')?.addEventListener('click', (event) => {
    sandbox.paused = !sandbox.paused;
    const label = event.currentTarget.querySelector('span');
    if (label) {
      label.removeAttribute('data-i18n');
      label.textContent = sandbox.paused ? t('app.resume') : t('app.pause');
    }
    event.currentTarget.setAttribute('aria-pressed', String(sandbox.paused));
  });
  $('#homeEnterVrBtn')?.addEventListener('click', tryWebXR);
  $('#printBtn')?.addEventListener('click', () => window.print());
  $('#stereoBtn')?.addEventListener('click', launchStereo);
  $('#stereoExitBtn')?.addEventListener('click', exitStereo);
}

async function boot() {
  await initI18n();
  renderSandboxControls();
  sandboxHardware = initSandboxHardware({
    t,
    toast,
    onSample: (sample) => { realSensors.ble = sample; },
  });
  gamePortal = initGamePortal({
    store,
    toast,
    t,
    showScreen,
    launchStereo,
    openGame: (game) => window.__openPortalGame?.(game) ?? toast(t('app.pushFailedToast')),
  });
  renderCardboard();
  bindControls();
  motionController = await initSandboxMotion({
    t,
    toast,
    store,
    onSteer: (value) => {
      const arrow = $('#steeringArrow');
      const readout = $('#steeringValue');
      const knob = $('#tiltKnob');
      const enabled = motionController?.enabled ?? false;
      if (arrow) arrow.style.transform = `rotate(${value * 45}deg)`;
      if (readout) readout.textContent = enabled ? value.toFixed(2) : '0.00';
      if (knob) knob.style.left = (enabled ? 50 + value * 46 : 50).toFixed(1) + '%';
      deviceMotion.active = enabled && motionController.mode !== 'keyboard';
      deviceMotion.x = enabled ? value : 0;
      deviceMotion.y = 0;
    },
    onSample: (sample) => { realSensors.tilt = sample; },
  });
  // Real drivers: gamepad, battery, geolocation. BLE is owned by the
  // Sandbox hardware panel (user-gesture connect).
  gamepadDriver = new GamepadDriver({
    onSample: (sample) => { realSensors.gamepad = sample; },
    onStatus: (status, id) => {
      if (status === 'connected') toast(t('app.gamepadConnected', { value: id || '' }));
      if (status === 'disconnected') toast(t('app.gamepadDisconnected'));
    },
  });
  gamepadDriver.start();
  batteryDriver = new BatteryDriver({ onSample: (sample) => { realSensors.battery = sample; } });
  batteryDriver.start();
  geoDriver = new GeolocationDriver({
    onSample: (sample) => { realSensors.geo = sample; },
    onStatus: (status) => {
      if (status === 'denied') toast(t('app.geoDenied'));
      else if (status === 'failed') toast(t('app.geoFailed'));
    },
  });
  geoDriver.start();
  window.__sandboxCaps = probeCapabilities();
  const refreshSandboxLifecycle = () => {
    if (document.hidden) {
      stopSandbox();
      gamepadDriver?.stop();
      geoDriver?.stop();
    } else if (!$('#screen-sandbox')?.hidden) {
      startSandbox();
      if (!gamepadDriver?.running) gamepadDriver?.start();
      if (!geoDriver?.running) geoDriver?.start();
    }
  };
  document.addEventListener('visibilitychange', refreshSandboxLifecycle);
  window.addEventListener('pagehide', () => {
    stopSandbox();
    gamepadDriver?.stop();
    batteryDriver?.stop();
    geoDriver?.stop();
    sandboxHardware?.refresh();
  });
  window.addEventListener('pageshow', refreshSandboxLifecycle);
  bindStereoInput();
  renderHome({ showScreen, tryWebXR, launchStereo, t });
  watch = initWatch({ store, toast, t });
  initDeploy({ store, toast, t });
  await gamePortal.init();
  window.__vrScreen = initVrScreen({ toast, t });
  overlay = initOverlay({ toast, t });
  workspace = await initLocalWorkspace({ store, t, toast, showScreen });
  await initSceneRegistry({ store, t, onChange: (scene) => { sandboxScene = scene; } });
  const commands = $('#androidCommands');
  if (commands) commands.textContent = t('app.androidCommands');
  const nativeOverlay = new URLSearchParams(window.location.search).get('nativeOverlay') === '1';
  showScreen(nativeOverlay || window.location.hash === '#overlay' ? 'overlay' : 'home');
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
else boot();
