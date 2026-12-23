export const MEDIA_LAYOUTS = [
  { id: 'flat', key: 'app.layoutFlat', mode: 0, source: 0 },
  { id: 'cinema', key: 'app.layoutCinema', mode: 0, source: 0 },
  { id: '360', key: 'app.layout360', mode: 1, source: 0 },
  { id: '180', key: 'app.layout180', mode: 2, source: 0 },
  { id: 'sbs', key: 'app.layoutSbs', mode: 0, source: 1 },
  { id: 'ou', key: 'app.layoutOu', mode: 0, source: 2 },
  { id: 'mono', key: 'app.layoutMono', mode: 0, source: 0 },
];

export function guessMediaLayout(file) {
  const name = String(file?.name || '').toLowerCase();
  if (/\b(180|vr180|half-sphere)\b/.test(name)) return { layout: '180', confidence: 'filename' };
  if (/\b(sbs|side[-_ ]?by[-_ ]?side|stereo[-_ ]?lr)\b/.test(name)) return { layout: 'sbs', confidence: 'filename' };
  if (/\b(ou|over[-_ ]?under|top[-_ ]?bottom|tb3d)\b/.test(name)) return { layout: 'ou', confidence: 'filename' };
  if (/\b(360|equirect|panorama|spherical|pano)\b/.test(name)) return { layout: '360', confidence: 'filename' };
  return { layout: 'flat', confidence: 'default' };
}

export function inspectMedia(file) {
  const type = String(file?.type || '').toLowerCase();
  const name = String(file?.name || '');
  const image = type.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif)$/i.test(name);
  const kind = image ? 'image' : 'video';
  const layout = guessMediaLayout(file);
  let support = 'unknown';
  if (image) {
    support = typeof createImageBitmap === 'function' || typeof Image !== 'undefined' ? 'likely' : 'unknown';
  } else if (type && typeof document !== 'undefined') {
    const video = document.createElement('video');
    try {
      const answer = video.canPlayType(type);
      support = answer === 'probably' ? 'likely' : answer === 'maybe' ? 'possible' : 'unsupported';
    } catch { support = 'unknown'; }
    if (type.includes('matroska') || type.includes('hevc') || type.includes('x-mkv')) support = 'uncertain';
  }
  const mime = type || 'application/octet-stream';
  return {
    kind,
    mime,
    support,
    layout: layout.layout,
    confidence: layout.confidence,
    size: Number.isFinite(file?.size) ? file.size : 0,
    modified: Number.isFinite(file?.lastModified) ? file.lastModified : Date.now(),
  };
}

export function normalizeLayout(value) {
  return MEDIA_LAYOUTS.some((item) => item.id === value) ? value : 'flat';
}

export function layoutMode(value) {
  return MEDIA_LAYOUTS.find((item) => item.id === normalizeLayout(value)) || MEDIA_LAYOUTS[0];
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}` : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

export async function readDuration(file, timeoutMs = 6000) {
  if (!file || !String(file.type || '').startsWith('video/') || typeof URL.createObjectURL !== 'function') return 0;
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(value) ? value : 0);
    };
    const timer = setTimeout(() => finish(0), timeoutMs);
    video.addEventListener('loadedmetadata', () => finish(video.duration), { once: true });
    video.addEventListener('error', () => finish(0), { once: true });
    video.src = url;
  });
}
