// Sovereign VR Sandbox — engine module
// Layer 1: Physics (canvas rigid-body sim, Rapier-style forces)
// Layer 2: Sensor normalization (clamp + exponential smoothing)
// Layer 3: Symbolic mapping (biometrics -> environment, smoothstep easing)

export const clamp01 = (v) => Math.max(0, Math.min(1, v));
export const ease = (u) => { const c = clamp01(u); return 3 * c * c - 2 * c * c * c; };
export const lerp = (a, b, t) => a + (b - a) * t;

export class SensorNormalizer {
  constructor(alpha = 0.2) {
    this.alpha = alpha;
    this.smoothed = {};
  }
  normalize(value, min, max) {
    return clamp01((value - min) / (max - min + 0.001));
  }
  smooth(value, key) {
    const prev = this.smoothed[key] ?? value;
    const out = this.alpha * value + (1 - this.alpha) * prev;
    this.smoothed[key] = out;
    return out;
  }
  process(raw) {
    const n = {
      heartRate: this.normalize(raw.heartRate, 50, 180),
      hrv: this.normalize(raw.hrv, 20, 100),
      alpha: this.normalize(raw.alpha, 0, 1),
      beta: this.normalize(raw.beta, 0, 1),
      theta: this.normalize(raw.theta, 0, 1),
      gamma: this.normalize(raw.gamma, 0, 1),
      temperature: this.normalize(raw.temperature, 35, 40),
      coherence: 0,
      calmness: 0,
    };
    const ratio = raw.alpha / (raw.beta + 0.001);
    n.coherence = this.normalize(ratio, 0, 2);
    n.calmness = this.normalize(raw.alpha / (raw.alpha + raw.beta + raw.theta + raw.gamma + 0.001), 0, 1);
    const out = {};
    for (const k of Object.keys(n)) out[k] = this.smooth(n[k], k);
    return out;
  }
  reset() { this.smoothed = {}; }
}

export class SymbolicMapper {
  map(value, min, max, useEasing = true) {
    const c = clamp01(value);
    const m = useEasing ? ease(c) : c;
    return min + m * (max - min);
  }
  generate(data) {
    return {
      gravity: this.map(1 - data.alpha, 2.0, 9.81),
      drag: this.map(data.beta, 0.05, 0.3),
      glow: this.map(data.heartRate, 0.2, 2.0),
      fog: this.map(1 - data.calmness, 0.1, 0.9),
      wind: this.map(data.gamma, 0, 0.5),
      pulse: data.heartRate,
      timeScale: this.map(data.coherence, 0.5, 1.5),
      temp: data.temperature,
    };
  }
}

// Simulated MotoG35 driver — sine-driven mock biometrics (same shape as the hardware driver)
export function generateMockData(tSec, jitter = {}) {
  const j = (amp) => (Math.random() - 0.5) * 2 * amp;
  return {
    heartRate: 72 + Math.sin(tSec * 0.5) * 14 + j(3) + (jitter.heartRate || 0),
    hrv: 52 + Math.sin(tSec * 0.3) * 16 + j(3),
    alpha: clamp01(0.45 + Math.sin(tSec * 0.2) * 0.18 + j(0.04) + (jitter.alpha || 0)),
    beta: clamp01(0.5 + Math.sin(tSec * 0.4) * 0.18 + j(0.04) + (jitter.beta || 0)),
    theta: clamp01(0.25 + Math.sin(tSec * 0.1) * 0.1 + j(0.03) + (jitter.theta || 0)),
    gamma: clamp01(0.3 + Math.sin(tSec * 0.6) * 0.1 + j(0.03) + (jitter.gamma || 0)),
    temperature: 36.6 + Math.sin(tSec * 0.05) * 0.4,
  };
}

// ---- Layer 1: canvas physics (rigid bodies, gravity, drag, wind, collisions) ----
export class Sandbox {
  constructor(width, height) {
    this.w = width;
    this.h = height;
    this.bodies = [];
    this.paused = false;
  }
  spawn(n = 5) {
    const palette = ['#00f5ff', '#ff2d8d', '#8b5cf6', '#34d399', '#fbbf24'];
    for (let i = 0; i < n; i++) {
      this.bodies.push({
        x: 80 + Math.random() * (this.w - 160),
        y: 40 + Math.random() * 120,
        vx: (Math.random() - 0.5) * 3,
        vy: 0,
        r: 16 + Math.random() * 18,
        color: palette[Math.floor(Math.random() * palette.length)],
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.04,
      });
    }
  }
  clear() { this.bodies = []; }
  step(dt, env) {
    if (this.paused) return;
    const frames = dt * 60;
    const g = env.gravity * frames * frames * 3.2; // scaled gravity for canvas feel
    // Real horizontal acceleration from tilt/gamepad/ring steering. This is
    // the force that actually rolls the spheres across the floor.
    const ax = (env.tiltForce || 0) * frames * frames * 3.2;
    const dragF = Math.pow(1 - env.drag * 0.35, dt * 60);
    for (const b of this.bodies) {
      b.vy += g;
      b.vx += ax * (0.9 + b.r / 44);
      b.vx *= dragF; b.vy *= dragF;
      b.x += b.vx * frames;
      b.y += b.vy * frames;
      // Rolling coupling: horizontal travel spins the sphere by x / radius.
      b.rot += (b.vx * frames) / b.r + b.vr * frames;
      // walls
      if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx) * 0.82; b.vr = -b.vr * 0.8; }
      if (b.x > this.w - b.r) { b.x = this.w - b.r; b.vx = -Math.abs(b.vx) * 0.82; b.vr = -b.vr * 0.8; }
      if (b.y < b.r) { b.y = b.r; b.vy = Math.abs(b.vy) * 0.82; }
      if (b.y > this.h - b.r) { b.y = this.h - b.r; b.vy = -Math.abs(b.vy) * 0.78; b.vx *= 0.985; }
    }
    // pairwise collisions (elastic-ish)
    for (let i = 0; i < this.bodies.length; i++) {
      for (let j = i + 1; j < this.bodies.length; j++) {
        const a = this.bodies[i], c = this.bodies[j];
        const dx = c.x - a.x, dy = c.y - a.y;
        const dist = Math.hypot(dx, dy);
        const min = a.r + c.r;
        if (dist > 0 && dist < min) {
          const nx = dx / dist, ny = dy / dist;
          const overlap = (min - dist) / 2;
          a.x -= nx * overlap; a.y -= ny * overlap;
          c.x += nx * overlap; c.y += ny * overlap;
          const rvx = c.vx - a.vx, rvy = c.vy - a.vy;
          const imp = -(rvx * nx + rvy * ny) * 0.92;
          if (imp > 0) {
            a.vx -= imp * nx; a.vy -= imp * ny;
            c.vx += imp * nx; c.vy += imp * ny;
          }
        }
      }
    }
  }
  render(ctx, env, tSec) {
    const { w, h } = this;
    ctx.clearRect(0, 0, w, h);
    // Built-in scene palettes stay lightweight and work without a 3D engine.
    const scene = ['cinema', 'panorama'].includes(env.scene) ? env.scene : 'calibration';
    const warm = scene === 'cinema' ? 0.02 : scene === 'panorama' ? 0.14 : env.temp;
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, `rgb(${Math.round(10 + warm * 60)},${Math.round(6 + warm * 10)},${Math.round(28 - warm * 12)})`);
    grad.addColorStop(1, '#07030f');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    // Fog remains symbolic in calibration; other built-ins use stable ambience.
    const sceneFog = scene === 'cinema' ? 0 : scene === 'panorama' ? Math.max(env.fog, 0.16) : env.fog;
    if (sceneFog > 0.05) {
      ctx.fillStyle = `rgba(180,170,255,${(sceneFog * 0.14).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }
    if (scene === 'calibration') {
      ctx.strokeStyle = 'rgba(139,92,246,0.16)';
      ctx.lineWidth = 1;
      const step = 45;
      ctx.beginPath();
      for (let x = step; x < w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = step; y < h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
    } else if (scene === 'cinema') {
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(0, h * 0.84, w, h * 0.16);
      ctx.strokeStyle = 'rgba(0,245,255,0.28)';
      ctx.lineWidth = 3;
      ctx.strokeRect(w * 0.2, h * 0.15, w * 0.6, h * 0.52);
      ctx.fillStyle = 'rgba(0,245,255,0.045)';
      ctx.fillRect(w * 0.2, h * 0.15, w * 0.6, h * 0.52);
    } else {
      ctx.fillStyle = 'rgba(0,245,255,0.08)';
      ctx.fillRect(0, h * 0.58, w, h * 0.42);
      ctx.fillStyle = 'rgba(251,207,232,0.32)';
      ctx.beginPath();
      ctx.arc(w * 0.78, h * 0.22, Math.min(w, h) * 0.055, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,245,255,0.35)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, h * 0.62);
      ctx.quadraticCurveTo(w * 0.48, h * 0.5, w, h * 0.63);
      ctx.stroke();
    }
    // bodies with glow (heart rate -> glow)
    const pulse = 1 + Math.sin(tSec * (2 + (env.pulse || 0) * 6)) * 0.12 * (env.pulse || 0);
    const glow = Number.isFinite(env.glow) ? env.glow : 1;
    for (const b of this.bodies) {
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      ctx.shadowColor = b.color;
      ctx.shadowBlur = 26 * glow * pulse;
      ctx.fillStyle = b.color;
      ctx.globalAlpha = 0.88;
      ctx.beginPath();
      ctx.arc(0, 0, b.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath();
      ctx.arc(-b.r * 0.3, -b.r * 0.35, b.r * 0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath();
      ctx.moveTo(-b.r, 0); ctx.lineTo(b.r, 0);
      ctx.stroke();
      ctx.restore();
    }
    // Tilt direction cue: an arrow shows which way the balls are rolling.
    const tilt = env.tiltForce || 0;
    if (Math.abs(tilt) > 0.04) {
      ctx.save();
      ctx.strokeStyle = tilt > 0 ? 'rgba(0,245,255,0.9)' : 'rgba(255,45,141,0.9)';
      ctx.lineWidth = 3;
      const cx = w / 2, cy = h - 28;
      const dir = Math.sign(tilt);
      const len = 40 + Math.abs(tilt) * 90;
      ctx.beginPath();
      ctx.moveTo(cx - dir * len / 2, cy);
      ctx.lineTo(cx + dir * len / 2, cy);
      ctx.lineTo(cx + dir * (len / 2 - 12), cy - 8);
      ctx.moveTo(cx + dir * len / 2, cy);
      ctx.lineTo(cx + dir * (len / 2 - 12), cy + 8);
      ctx.stroke();
      ctx.restore();
    }
    // floor line
    ctx.strokeStyle = 'rgba(0,245,255,0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, h - 1); ctx.lineTo(w, h - 1); ctx.stroke();
  }
}

// ---- Stereo renderer (Cardboard): two eye views of a 3D-ish scene ----
export class StereoRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.yaw = 0; this.pitch = 0;
    this.stars = Array.from({ length: 220 }, () => ({
      az: Math.random() * Math.PI * 2,
      el: (Math.random() - 0.5) * Math.PI * 0.9,
      r: 0.6 + Math.random() * 1.8,
      c: ['#ffffff', '#a5f3fc', '#fbcfe8', '#c4b5fd'][Math.floor(Math.random() * 4)],
    }));
    this.orbs = Array.from({ length: 26 }, (_, i) => ({
      az: (i / 26) * Math.PI * 2 + Math.random() * 0.4,
      el: (Math.random() - 0.5) * 1.1,
      dist: 6 + Math.random() * 10,
      r: 0.35 + Math.random() * 0.5,
      color: ['#00f5ff', '#ff2d8d', '#8b5cf6', '#34d399', '#fbbf24'][i % 5],
      bob: Math.random() * Math.PI * 2,
    }));
  }
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(window.innerWidth * dpr);
    this.canvas.height = Math.floor(window.innerHeight * dpr);
  }
  project(az, el, dist, eyeW, eyeH, fov) {
    let dAz = az - this.yaw;
    while (dAz > Math.PI) dAz -= Math.PI * 2;
    while (dAz < -Math.PI) dAz += Math.PI * 2;
    const dEl = el - this.pitch;
    const scale = (eyeW / 2) / Math.tan(fov / 2);
    const x = eyeW / 2 + Math.tan(dAz) * scale;
    const y = eyeH / 2 - Math.tan(dEl) * scale;
    const size = (dist > 0 ? (3.2 / dist) * scale * 0.02 : 2);
    return { x, y, size, visible: Math.abs(dAz) < fov * 0.75 && Math.abs(dEl) < fov * 0.75 };
  }
  render(tSec, env) {
    const { ctx, canvas } = this;
    const W = canvas.width, H = canvas.height;
    const eyeW = W / 2, eyeH = H;
    const fov = (100 * Math.PI) / 180;
    ctx.fillStyle = '#020108';
    ctx.fillRect(0, 0, W, H);
    for (let eye = 0; eye < 2; eye++) {
      const ox = eye * eyeW;
      // sky gradient
      const grad = ctx.createLinearGradient(ox, 0, ox + eyeW, H);
      grad.addColorStop(0, '#12082e');
      grad.addColorStop(0.55, '#07030f');
      grad.addColorStop(1, '#1a0b2e');
      ctx.fillStyle = grad;
      ctx.fillRect(ox, 0, eyeW, eyeH);
      // stars
      for (const s of this.stars) {
        const p = this.project(s.az, s.el, 40, eyeW, eyeH, fov);
        if (!p.visible) continue;
        ctx.fillStyle = s.c;
        ctx.globalAlpha = 0.55 + 0.45 * Math.sin(tSec * 2 + s.az * 10);
        ctx.beginPath();
        ctx.arc(ox + p.x, p.y, s.r * (W / 900), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      // floor grid ring
      ctx.strokeStyle = 'rgba(0,245,255,0.35)';
      ctx.lineWidth = Math.max(1, W / 1200);
      for (let ring = 1; ring <= 4; ring++) {
        ctx.beginPath();
        ctx.ellipse(ox + eyeW / 2, eyeH * 0.78, eyeW * 0.12 * ring, eyeH * 0.05 * ring, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      // orbs
      for (const o of this.orbs) {
        const el = o.el + Math.sin(tSec * 0.8 + o.bob) * 0.08;
        const p = this.project(o.az, el, o.dist, eyeW, eyeH, fov);
        if (!p.visible) continue;
        const r = Math.max(3, p.size * (W / 900) * 14);
        ctx.save();
        ctx.shadowColor = o.color;
        ctx.shadowBlur = 30 * env.glow;
        ctx.fillStyle = o.color;
        ctx.globalAlpha = 0.92;
        ctx.beginPath();
        ctx.arc(ox + p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }
    // center divider + reticle
    ctx.fillStyle = 'rgba(0,0,0,0.9)';
    ctx.fillRect(eyeW - 2, 0, 4, H);
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 2;
    for (const cx of [eyeW / 2, eyeW + eyeW / 2]) {
      ctx.beginPath();
      ctx.arc(cx, H / 2, 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, H / 2, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
    }
  }
}
