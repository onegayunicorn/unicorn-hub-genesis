// Sovereign VR Sandbox — VR Screen feature
// Cross-platform player: local WebXR render / cloud-play WebRTC stream / hybrid,
// reality-machine sensor overlays (GPS, IMU, IoT, AR camera), multiplayer
// presence + voice captions, haptics, and the architecture blueprint.

import { SensorNormalizer, SymbolicMapper, generateMockData, StereoRenderer } from './vr-engine.js';
import { t as translate } from './i18n.js';

export function initVrScreen({ toast, t: providedT }) {
  const t = providedT || translate;
  const $ = (sel) => document.querySelector(sel);
  const canvas = $('#vrScreenCanvas');
  if (!canvas) return { setActive() {} };
  const ctx = canvas.getContext('2d');

  // ---------- state ----------
  const normalizer = new SensorNormalizer(0.2);
  const mapper = new SymbolicMapper();
  const stereo = new StereoRenderer(canvas);
  let active = false;
  let rafId = null;
  let lastTs = 0;
  let fpsFrames = 0, fpsTime = 0, fps = 60;
  let yaw = 0, pitch = 0;
  let drag = { down: false, lx: 0, ly: 0 };
  let mode = 'local';
  let frozenUntil = 0, nextFreeze = 0;
  let lastHud = 0, lastReality = 0, lastSpeak = 0;
  let voiceOn = false, captionsOn = true;
  let captionIdx = 0, speakerIdx = -1;
  const reality = { gps: true, imu: true, iot: false, arCam: false };
  let gpsText = '51.5074, -0.1278';
  let iotText = '22.4°C · 46%';
  let imuText = '0.00, 0.00, 9.81';

  const MODES = {
    local: { lat: [10, 26], bitrate: null, res: null },
    cloud: { lat: [52, 92], bitrate: [4.2, 7.8], res: '2160×2160' },
    hybrid: { lat: [28, 48], bitrate: [1.8, 3.6], res: '1440×1440' },
  };
  const MODE_KEYS = { local: 'app.modeLocal', cloud: 'app.modeCloud', hybrid: 'app.modeHybrid' };
  const MODE_NOTES = { local: 'app.modeLocalNote', cloud: 'app.modeCloudNote', hybrid: 'app.modeHybridNote' };

  // ---------- canvas sizing ----------
  function fitCanvas() {
    const w = canvas.clientWidth || 900;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(320, Math.round(w * dpr));
    canvas.height = Math.max(160, Math.round(w * 0.5 * dpr));
  }

  // ---------- reality markers drawn into the stereo view ----------
  function drawMarkers(tSec) {
    const W = canvas.width, H = canvas.height;
    const eyeW = W / 2, eyeH = H, fov = (100 * Math.PI) / 180;
    const scale = W / 900;
    const label = (x, y, text, color) => {
      ctx.font = `700 ${Math.max(11, 13 * scale)}px ui-monospace, monospace`;
      const wdt = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.fillRect(x - wdt / 2 - 7, y - 11, wdt + 14, 22);
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, y + 1);
    };
    for (let eye = 0; eye < 2; eye++) {
      const ox = eye * eyeW;
      if (reality.arCam) {
        ctx.strokeStyle = '#00f5ff';
        ctx.lineWidth = Math.max(2, 2.5 * scale);
        const m = eyeW * 0.08, L = eyeW * 0.09;
        const x0 = ox + m, x1 = ox + eyeW - m, y0 = eyeH * 0.1, y1 = eyeH * 0.9;
        const corner = (x, y, dx, dy) => {
          ctx.beginPath();
          ctx.moveTo(x + dx * L, y); ctx.lineTo(x, y); ctx.lineTo(x, y + dy * L);
          ctx.stroke();
        };
        corner(x0, y0, 1, 1); corner(x1, y0, -1, 1); corner(x0, y1, 1, -1); corner(x1, y1, -1, -1);
        label(ox + eyeW / 2, eyeH * 0.16, 'AR CAM · 1080p30', '#00f5ff');
      }
      if (reality.imu) {
        const a = stereo.project(yaw - 0.55, 0, 10, eyeW, eyeH, fov);
        const b = stereo.project(yaw + 0.55, 0, 10, eyeW, eyeH, fov);
        if (a.visible && b.visible) {
          ctx.strokeStyle = 'rgba(52,211,153,.85)';
          ctx.lineWidth = Math.max(1.5, 2 * scale);
          ctx.beginPath();
          ctx.moveTo(ox + a.x, a.y); ctx.lineTo(ox + b.x, b.y);
          ctx.stroke();
        }
      }
      const marker = (az, el, text, color) => {
        const p = stereo.project(az, el, 12, eyeW, eyeH, fov);
        if (!p.visible) return;
        const x = ox + p.x, y = p.y, r = Math.max(5, 7 * scale);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.5, 2 * scale);
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, 2, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
        label(x, y - r - 16, text, color);
      };
      if (reality.gps) marker(0.7, 0.05, 'GPS ' + gpsText, '#fbbf24');
      if (reality.iot) marker(-0.9, -0.15, 'IoT ' + iotText, '#ff2d8d');
    }
  }

  // ---------- HUD ----------
  function updateHud() {
    const cfg = MODES[mode];
    const lat = Math.round(cfg.lat[0] + Math.random() * (cfg.lat[1] - cfg.lat[0]));
    const modeEl = $('#vrHudMode');
    if (modeEl) modeEl.textContent = t(MODE_KEYS[mode]);
    const latEl = $('#vrHudLatency');
    if (latEl) latEl.textContent = `${t('app.hudLatency')} ${lat} ms`;
    const fpsEl = $('#vrHudFps');
    if (fpsEl) fpsEl.textContent = `${fps} FPS`;
    const brEl = $('#vrHudBitrate');
    if (brEl) {
      if (cfg.bitrate) {
        const br = (cfg.bitrate[0] + Math.random() * (cfg.bitrate[1] - cfg.bitrate[0])).toFixed(1);
        brEl.textContent = `${br} Mbps · ${cfg.res}`;
      } else {
        brEl.textContent = t('app.hudLocal');
      }
    }
  }

  // ---------- reality panel ----------
  const REALITY_DEFS = [
    { key: 'gps', labelKey: 'app.gps' },
    { key: 'imu', labelKey: 'app.imu' },
    { key: 'iot', labelKey: 'app.iot' },
    { key: 'arCam', labelKey: 'app.arCam' },
  ];
  function renderReality() {
    const grid = $('#realityGrid');
    if (grid) {
      grid.innerHTML = '';
      for (const d of REALITY_DEFS) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'toggle-chip' + (reality[d.key] ? ' is-on' : '');
        chip.setAttribute('aria-pressed', reality[d.key] ? 'true' : 'false');
        chip.textContent = t(d.labelKey);
        chip.addEventListener('click', () => {
          reality[d.key] = !reality[d.key];
          renderReality();
          pulseHaptics(15);
        });
        grid.appendChild(chip);
      }
    }
    const vals = $('#realityValues');
    if (vals) {
      vals.innerHTML = '';
      for (const d of REALITY_DEFS) {
        const row = document.createElement('div');
        row.className = 'dim-row';
        const name = document.createElement('span');
        name.textContent = t(d.labelKey);
        const val = document.createElement('b');
        val.dataset.realityVal = d.key;
        val.textContent = '—';
        row.append(name, val);
        vals.appendChild(row);
      }
    }
  }
  function updateReality(tSec) {
    const lat = 51.5074 + Math.sin(tSec * 0.05) * 0.0004;
    const lon = -0.1278 + Math.cos(tSec * 0.04) * 0.0004;
    gpsText = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    const temp = 22.4 + Math.sin(tSec * 0.1) * 0.8;
    const hum = Math.round(46 + Math.sin(tSec * 0.07) * 5);
    iotText = `${temp.toFixed(1)}°C · ${hum}%`;
    const ax = Math.sin(tSec * 0.7) * 0.4, ay = Math.cos(tSec * 0.8) * 0.4;
    imuText = `${ax.toFixed(2)}, ${ay.toFixed(2)}, 9.81`;
    const values = {
      gps: reality.gps ? `${gpsText} · ±3m` : '—',
      imu: reality.imu ? imuText : '—',
      iot: reality.iot ? `${iotText} · 612ppm` : '—',
      arCam: reality.arCam ? t('app.arValue') : '—',
    };
    for (const k of Object.keys(values)) {
      const el = document.querySelector(`[data-reality-val="${k}"]`);
      if (el) el.textContent = values[k];
    }
  }

  // ---------- presence / voice ----------
  const USERS = [
    { name: 'Nova', color: '#00f5ff' },
    { name: 'Kai', color: '#ff2d8d' },
    { name: 'Zed', color: '#8b5cf6' },
  ];
  function renderPresence() {
    const row = $('#presenceRow');
    if (!row) return;
    row.innerHTML = '';
    const all = [...USERS, { name: t('app.youLabel'), color: '#34d399' }];
    all.forEach((u, i) => {
      const chip = document.createElement('span');
      chip.className = 'presence-chip' + (i === speakerIdx ? ' speaking' : '');
      chip.dataset.userIdx = String(i);
      const dot = document.createElement('span');
      dot.className = 'p-dot';
      dot.style.background = u.color;
      const name = document.createElement('span');
      name.textContent = u.name;
      chip.append(dot, name);
      row.appendChild(chip);
    });
  }
  function updateSpeaking(now) {
    if (!voiceOn) return;
    if (now - lastSpeak < 2600) return;
    lastSpeak = now;
    speakerIdx = Math.floor(Math.random() * USERS.length);
    captionIdx = (captionIdx + 1) % 3;
    renderPresence();
    const line = $('#captionLine');
    if (line) {
      line.textContent = captionsOn ? `${USERS[speakerIdx].name}: ${t('app.caption' + (captionIdx + 1))}` : '';
    }
  }
  function clearSpeaking() {
    speakerIdx = -1;
    renderPresence();
    const line = $('#captionLine');
    if (line) line.textContent = '';
  }

  // ---------- haptics ----------
  async function pulseHaptics(ms = 120) {
    let ok = false;
    try {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      for (const p of pads) {
        if (p && p.hapticActuators && p.hapticActuators[0]) {
          await p.hapticActuators[0].pulse(0.9, ms);
          ok = true;
        }
      }
    } catch { /* fall through to vibration */ }
    if (!ok && navigator.vibrate) {
      try { navigator.vibrate(Math.min(200, ms)); ok = true; } catch { /* ignore */ }
    }
    return ok;
  }

  // ---------- blueprint content ----------
  const ARCH_DIAGRAM = [
    'CLIENT (headset / browser)        CLOUD RENDER NODE',
    '┌──────────────────────┐  RTP    ┌──────────────────────┐',
    '│ WebXR (A-Frame)      │◄───────►│ Unity / Three.js     │',
    '│ WebRTC DataChannel   │  Video  │ NVENC · Janus/SFU    │',
    '│ Sensor APIs (BLE/GPS)│         │ mediasoup router     │',
    '└─────────┬────────────┘         └──────────┬───────────┘',
    '          │  HTTPS / GraphQL                │',
    '          ▼                                 ▼',
    '   API GATEWAY (NGINX)           SESSION SERVER',
    '   Auth · rate-limit             Colyseus + Redis',
    '          │                                 │',
    '          ▼                                 ▼',
    '   BUSINESS LOGIC (Node)         CLOUD STORAGE (S3)',
    '   PostgreSQL + PostGIS          Assets · logs',
    '',
    'Local  → direct WebXR pipeline (≤30ms)',
    'Cloud  → WebRTC video + data-channel input (≤80ms)',
    'Hybrid → low-poly locally, hi-res streamed in',
  ].join('\n');

  const STACK = [
    { layer: 'Rendering', tools: 'A-Frame 1.8 · Three.js r187', why: 'WebXR-first scenes with component-based prototyping; low-level control when needed.' },
    { layer: 'WebXR', tools: 'WebXR Device API + polyfill', why: 'Head/hand tracking and input mapping across Quest 2/3, Pico Neo and Vive Focus.' },
    { layer: 'Cloud streaming', tools: 'WebRTC · mediasoup/Janus · VP9/AV1', why: 'Remote-GPU render streamed at ≤8 Mbps with adaptive bitrate and DTLS-SRTP encryption.' },
    { layer: 'Multiplayer', tools: 'Colyseus rooms · Redis', why: 'Schema-validated avatar state sync with snapshot interpolation and client smoothing.' },
    { layer: 'Backend', tools: 'Node 20 · NestJS · GraphQL', why: 'PostgreSQL + PostGIS for spatial data; stateless sessions scale horizontally.' },
    { layer: 'Reality-machine sensors', tools: 'Web Bluetooth · Serial · USB · MQTT', why: 'IoT, GPS and IMU streams ingested live and overlaid in-world via WebSocket bridges.' },
    { layer: 'Auth', tools: 'OAuth 2.0 / OIDC · JWT', why: 'Auth0/Keycloak login, short-lived tokens, GDPR-compliant handling of sensor data.' },
    { layer: 'DevOps', tools: 'Docker · Kubernetes · GitHub Actions', why: 'Autoscaling GPU pods, Helm charts, repeatable CI/CD from commit to cluster.' },
  ];

  const SNIPPETS = [
    {
      title: 'A-Frame scene — WebXR + controllers',
      code: [
        '<a-scene xrweb="referenceSpaceType: local-floor"',
        '         renderer="colorManagement: true"',
        '         embedded vr-mode-ui="enabled: true">',
        '  <a-sky color="#212121"></a-sky>',
        '  <a-entity geometry="primitive: plane; width: 100; height: 100"',
        '            rotation="-90 0 0" material="color: #333;"></a-entity>',
        '  <a-entity id="rig" movement-controls="speed: 0.1">',
        '    <a-entity camera position="0 1.6 0"',
        '              look-controls="pointerLockEnabled: true">',
        '      <a-entity laser-controls="hand: left"></a-entity>',
        '      <a-entity laser-controls="hand: right"></a-entity>',
        '    </a-entity>',
        '  </a-entity>',
        '  <a-box position="0 1 -3" rotation="0 45 0" color="#4CC3D9" shadow></a-box>',
        '</a-scene>',
      ].join('\n'),
    },
    {
      title: 'WebRTC signalling — mediasoup SFU (Node)',
      code: [
        "// server.js — mediasoup SFU signalling (Node + Socket.io)",
        "const { Server } = require('socket.io');",
        "const mediasoup = require('mediasoup');",
        "const io = new Server(server, { cors: { origin: '*' } });",
        '',
        "io.on('connection', (socket) => {",
        "  socket.on('init', async () => {",
        '    const router = await worker.createRouter({',
        "      mediaCodecs: [{ kind: 'video', mimeType: 'video/VP8', clockRate: 90000 }]",
        '    });',
        '    const transport = await router.createWebRtcTransport({',
        "      listenIps: [{ ip: '0.0.0.0' }], enableUdp: true, enableTcp: true",
        '    });',
        "    socket.emit('routerRtpCapabilities', router.rtpCapabilities);",
        "    socket.emit('transportCreated', {",
        '      id: transport.id, iceParameters: transport.iceParameters,',
        '      iceCandidates: transport.iceCandidates, dtlsParameters: transport.dtlsParameters',
        '    });',
        '  });',
        "  socket.on('connectTransport', async ({ dtlsParameters }) => {",
        '    await transport.connect({ dtlsParameters });',
        "    socket.emit('transportConnected');",
        '  });',
        "  socket.on('produce', async ({ kind, rtpParameters }) => {",
        '    const producer = await transport.produce({ kind, rtpParameters });',
        "    socket.emit('produced', { id: producer.id });",
        '  });',
        '});',
      ].join('\n'),
    },
    {
      title: 'Colyseus room — avatar synchronization',
      code: [
        '// server: rooms/AvatarRoom.ts',
        'export class AvatarRoom extends Room {',
        '  onCreate() {',
        '    this.setState({ players: {} });',
        "    this.onMessage('move', (client, pos) => {",
        '      const s = this.state.players[client.sessionId];',
        '      if (s) { s.x = pos.x; s.y = pos.y; s.z = pos.z; }',
        '    });',
        '  }',
        '  onJoin(client) {',
        '    this.state.players[client.sessionId] = { x: 0, y: 1.6, z: 3, speaking: false };',
        '  }',
        '  onLeave(client) { delete this.state.players[client.sessionId]; }',
        '}',
      ].join('\n'),
    },
    {
      title: 'Sensor ingestion — Web Bluetooth → MQTT over WebSocket',
      code: [
        "const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true });",
        'const server = await device.gatt.connect();',
        "const service = await server.getPrimaryService('battery_service');",
        '// Forward BLE sensor packets to the IoT broker over WebSocket (MQTT)',
        "const ws = new WebSocket('wss://broker.example.com/mqtt');",
        'ws.onopen = () => {',
        "  ws.send(JSON.stringify({ topic: 'vr/sensors/imu', payload: { ax, ay, az } }));",
        '};',
        '// Server side: bridge MQTT -> Colyseus room -> all clients (≤30ms budget)',
      ].join('\n'),
    },
    {
      title: 'CI/CD — GitHub Actions pipeline',
      code: [
        'name: Deploy VR Sandbox',
        'on: { push: { branches: [main] } }',
        'jobs:',
        '  build-and-deploy:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '      - uses: pnpm/action-setup@v3',
        '      - uses: actions/setup-node@v4',
        "        with: { node-version: '20', cache: 'pnpm' }",
        '      - run: pnpm install --frozen-lockfile',
        '      - run: pnpm run lint && pnpm run test',
        '      - run: pnpm run build',
        '      - run: docker build -t vr-hub ./apps/vr-hub',
        '      - run: kubectl apply -f k8s/ -n vr-prod',
      ].join('\n'),
    },
  ];

  const SECURITY = [
    'TLS 1.3 on every hop; DTLS-SRTP encrypts WebRTC media end-to-end',
    'Strict CSP + SRI on all client assets; no inline scripts',
    'Validate and clamp every sensor/input message before it reaches room state',
    'GDPR: explicit consent for GPS/IMU/biometrics, 30-day retention, one-tap export & delete',
    'OAuth 2.0 / OIDC login with short-lived JWTs and rotating refresh tokens',
    'Rate-limit signalling and cap room sizes to stop abuse',
  ];

  const PHASES = [
    { name: 'Prototype', pts: '13 pts', desc: 'A-Frame room-scale scene, WebXR entry, laser controllers on headset + browser.' },
    { name: 'Cloud Integration', pts: '21 pts', desc: 'mediasoup SFU, VP9 adaptive bitrate, ≤80 ms cloud latency budget.' },
    { name: 'Reality-Machine', pts: '18 pts', desc: 'BLE/GPS/IMU ingestion, AR camera overlay, haptic feedback via Gamepad API.' },
    { name: 'Scaling', pts: '13 pts', desc: 'Kubernetes GPU-pod autoscaling, Redis state sync, load and latency testing.' },
  ];

  const TARGET_KEYS = ['app.targetFpsLocal', 'app.targetFpsCloud', 'app.targetLatLocal', 'app.targetLatCloud', 'app.targetSize', 'app.targetBitrate'];

  function renderBlueprint() {
    const diagram = $('#archDiagram');
    if (diagram) diagram.textContent = ARCH_DIAGRAM;

    const stack = $('#stackTable');
    if (stack) {
      stack.innerHTML = '';
      for (const s of STACK) {
        const row = document.createElement('div');
        row.className = 'stack-row';
        const head = document.createElement('b');
        head.textContent = `${s.layer} — ${s.tools}`;
        const why = document.createElement('p');
        why.textContent = s.why;
        row.append(head, why);
        stack.appendChild(row);
      }
    }

    const snippets = $('#codeSnippets');
    if (snippets) {
      snippets.innerHTML = '';
      for (const sn of SNIPPETS) {
        const block = document.createElement('div');
        block.className = 'snippet-block';
        const h = document.createElement('h4');
        h.textContent = sn.title;
        const pre = document.createElement('pre');
        pre.textContent = sn.code;
        block.append(h, pre);
        snippets.appendChild(block);
      }
    }

    const sec = $('#securityList');
    if (sec) {
      sec.innerHTML = '';
      for (const item of SECURITY) {
        const li = document.createElement('li');
        li.textContent = item;
        sec.appendChild(li);
      }
    }

    const phases = $('#phaseList');
    if (phases) {
      phases.innerHTML = '';
      for (const p of PHASES) {
        const row = document.createElement('div');
        row.className = 'pkg-row';
        const name = document.createElement('span');
        name.className = 'pkg-name';
        name.textContent = p.name;
        const desc = document.createElement('span');
        desc.className = 'pkg-desc';
        desc.textContent = p.desc;
        const pts = document.createElement('span');
        pts.className = 'pkg-ver';
        pts.textContent = p.pts;
        row.append(name, desc, pts);
        phases.appendChild(row);
      }
    }

    const targets = $('#targetChips');
    if (targets) {
      targets.innerHTML = '';
      for (const k of TARGET_KEYS) {
        const chip = document.createElement('div');
        chip.className = 'target-chip';
        chip.textContent = t(k);
        targets.appendChild(chip);
      }
    }
  }

  // ---------- mode switching ----------
  function setMode(next) {
    mode = next;
    $$modeTabs().forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const note = $('#vrModeNote');
    if (note) note.textContent = t(MODE_NOTES[mode]);
    const scan = $('#vrScanlines');
    if (scan) scan.hidden = mode !== 'cloud';
    nextFreeze = performance.now() + 2500;
    updateHud();
    pulseHaptics(20);
  }
  function $$modeTabs() {
    return [...document.querySelectorAll('[data-mode]')];
  }

  // ---------- main loop ----------
  function loop(ts) {
    if (!active) return;
    const dt = Math.min(0.05, (ts - lastTs) / 1000 || 0.016);
    lastTs = ts;
    const tSec = ts / 1000;

    fpsFrames++; fpsTime += dt;
    if (fpsTime >= 0.5) {
      fps = Math.round(fpsFrames / fpsTime);
      fpsFrames = 0; fpsTime = 0;
    }

    // cloud-play jitter: occasional short frame freeze
    let frozen = false;
    if (mode === 'cloud') {
      if (ts > nextFreeze) {
        frozenUntil = ts + 110 + Math.random() * 60;
        nextFreeze = ts + 2600 + Math.random() * 2000;
      }
      frozen = ts < frozenUntil;
    }

    if (!frozen) {
      const raw = generateMockData(tSec);
      const env = mapper.generate(normalizer.process(raw));
      stereo.yaw = yaw;
      stereo.pitch = pitch;
      stereo.render(tSec, env);
      drawMarkers(tSec);
    }

    if (ts - lastHud > 250) { lastHud = ts; updateHud(); }
    if (ts - lastReality > 500) { lastReality = ts; updateReality(tSec); }
    updateSpeaking(ts);

    rafId = requestAnimationFrame(loop);
  }

  function setActive(on) {
    if (on === active) return;
    active = on;
    if (on) {
      fitCanvas();
      lastTs = performance.now();
      lastHud = 0; lastReality = 0; lastSpeak = 0;
      nextFreeze = performance.now() + 3000;
      updateHud();
      updateReality(performance.now() / 1000);
      rafId = requestAnimationFrame(loop);
    } else if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  // ---------- input ----------
  canvas.addEventListener('pointerdown', (e) => {
    drag = { down: true, lx: e.clientX, ly: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag.down) return;
    yaw -= (e.clientX - drag.lx) * 0.005;
    pitch = Math.max(-1.2, Math.min(1.2, pitch - (e.clientY - drag.ly) * 0.005));
    drag.lx = e.clientX; drag.ly = e.clientY;
  });
  canvas.addEventListener('pointerup', () => { drag.down = false; });
  canvas.addEventListener('pointercancel', () => { drag.down = false; });

  window.addEventListener('deviceorientation', (e) => {
    if (!active || e.beta == null) return;
    yaw = ((e.alpha || 0) * Math.PI) / 180;
    pitch = (((e.beta || 0) - 90) * Math.PI) / 180;
  }, { passive: true });

  window.addEventListener('resize', () => { if (active) fitCanvas(); });

  // ---------- controls ----------
  $$modeTabs().forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  $('#voiceBtn')?.addEventListener('click', (e) => {
    voiceOn = !voiceOn;
    e.currentTarget.classList.toggle('is-on', voiceOn);
    e.currentTarget.setAttribute('aria-pressed', voiceOn ? 'true' : 'false');
    if (!voiceOn) clearSpeaking();
    else lastSpeak = 0;
  });
  $('#captionsBtn')?.addEventListener('click', (e) => {
    captionsOn = !captionsOn;
    e.currentTarget.classList.toggle('is-on', captionsOn);
    e.currentTarget.setAttribute('aria-pressed', captionsOn ? 'true' : 'false');
    if (!captionsOn) { const line = $('#captionLine'); if (line) line.textContent = ''; }
  });

  $('#hapticBtn')?.addEventListener('click', async () => {
    const status = $('#hapticStatus');
    const ok = await pulseHaptics(160);
    if (status) status.textContent = ok ? t('app.hapticOk') : t('app.hapticNo');
    if (!ok) toast(t('app.hapticNo'));
  });

  // ---------- boot ----------
  renderReality();
  renderPresence();
  renderBlueprint();
  setMode('local');

  return { setActive };
}
