export const DEFAULT_PROFILE = Object.freeze({
  profileName: 'Default',
  splitScreen: false,
  eyeSeparation: 64,
  screenDistance: 1.2,
  screenScale: 1,
  fov: 90,
  lensWarp: 0.08,
  verticalOffset: 0,
  horizontalOffset: 0,
  recenterOffset: 0,
  lyingMode: false,
  swapEyes: false,
  brightness: 100,
  reducedMotion: true,
  vignette: false,
  staticCinema: true,
  deviceOrientation: false,
  gamepadControls: false,
  reminderMinutes: 20,
});

const PROFILE_KEY = 'viewerProfileSettings';
const NAMED_KEY = 'viewerNamedProfiles';
const clamp = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
};

export function sanitizeProfile(input = {}) {
  const value = input && typeof input === 'object' ? input : {};
  return {
    profileName: typeof value.profileName === 'string' ? value.profileName.slice(0, 48) : DEFAULT_PROFILE.profileName,
    splitScreen: value.splitScreen === true,
    eyeSeparation: clamp(value.eyeSeparation, 48, 80, DEFAULT_PROFILE.eyeSeparation),
    screenDistance: clamp(value.screenDistance, 0.4, 3, DEFAULT_PROFILE.screenDistance),
    screenScale: clamp(value.screenScale, 0.6, 1.6, DEFAULT_PROFILE.screenScale),
    fov: clamp(value.fov, 55, 115, DEFAULT_PROFILE.fov),
    lensWarp: clamp(value.lensWarp, 0, 0.3, DEFAULT_PROFILE.lensWarp),
    verticalOffset: clamp(value.verticalOffset, -100, 100, 0),
    horizontalOffset: clamp(value.horizontalOffset, -100, 100, 0),
    recenterOffset: clamp(value.recenterOffset, -6.28, 6.28, 0),
    lyingMode: value.lyingMode === true,
    swapEyes: value.swapEyes === true,
    brightness: clamp(value.brightness, 50, 150, DEFAULT_PROFILE.brightness),
    reducedMotion: value.reducedMotion !== false,
    vignette: value.vignette === true,
    staticCinema: value.staticCinema !== false,
    deviceOrientation: value.deviceOrientation === true,
    gamepadControls: value.gamepadControls === true,
    reminderMinutes: [10, 20, 30].includes(Number(value.reminderMinutes)) ? Number(value.reminderMinutes) : DEFAULT_PROFILE.reminderMinutes,
  };
}

async function readJson(store, key, fallback) {
  try {
    const raw = await store.get(key);
    if (raw == null || raw === '') return fallback;
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  } catch { return fallback; }
}

export function createProfileStore(store) {
  let settings = { ...DEFAULT_PROFILE };
  let profiles = {};
  return {
    async load() {
      settings = sanitizeProfile(await readJson(store, PROFILE_KEY, DEFAULT_PROFILE));
      const saved = await readJson(store, NAMED_KEY, {});
      profiles = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
      return { settings: { ...settings }, profiles: { ...profiles } };
    },
    get settings() { return { ...settings }; },
    get profiles() { return { ...profiles }; },
    async saveSettings(next) {
      settings = sanitizeProfile(next);
      const ok = await store.set(PROFILE_KEY, JSON.stringify(settings));
      if (!ok) throw new Error('save');
      return { ...settings };
    },
    async saveNamed(name, next = settings) {
      const cleanName = String(name || '').trim().slice(0, 48);
      if (!cleanName) throw new Error('name');
      profiles[cleanName] = sanitizeProfile({ ...next, profileName: cleanName });
      const ok = await store.set(NAMED_KEY, JSON.stringify(profiles));
      if (!ok) throw new Error('save');
      return { ...profiles[cleanName] };
    },
    async applyNamed(name) {
      if (!profiles[name]) return null;
      settings = sanitizeProfile(profiles[name]);
      await store.set(PROFILE_KEY, JSON.stringify(settings));
      return { ...settings };
    },
    async removeNamed(name) {
      if (!profiles[name]) return false;
      delete profiles[name];
      const ok = await store.set(NAMED_KEY, JSON.stringify(profiles));
      if (!ok) throw new Error('save');
      return true;
    },
    async importSettings(value) {
      const imported = sanitizeProfile(value?.settings || value);
      settings = imported;
      const ok = await store.set(PROFILE_KEY, JSON.stringify(settings));
      if (!ok) throw new Error('save');
      if (value?.profiles && typeof value.profiles === 'object' && !Array.isArray(value.profiles)) {
        profiles = Object.fromEntries(Object.entries(value.profiles).slice(0, 30).map(([name, profile]) => [String(name).slice(0, 48), sanitizeProfile(profile)]));
        await store.set(NAMED_KEY, JSON.stringify(profiles));
      }
      return { settings: { ...settings }, profiles: { ...profiles } };
    },
    exportData() { return { version: 1, settings: { ...settings }, profiles: { ...profiles } }; },
  };
}
