export const BUILT_IN_SCENES = [
  { id: 'calibration', title: 'app.sceneCalibration', description: 'app.sceneCalibrationDesc', palette: 'calibration' },
  { id: 'cinema', title: 'app.sceneCinema', description: 'app.sceneCinemaDesc', palette: 'cinema' },
  { id: 'panorama', title: 'app.scenePanorama', description: 'app.scenePanoramaDesc', palette: 'panorama' },
];

const DEFAULT_SCENE_SETTINGS = { scene: 'calibration', hue: 0, brightness: 100 };

export async function initSceneRegistry({ store, t, onChange }) {
  const container = document.querySelector('#sceneOptions');
  const canvas = document.querySelector('#sandboxCanvas');
  const hue = document.querySelector('#sceneHue');
  const brightness = document.querySelector('#sceneBrightness');
  const hueValue = document.querySelector('#sceneHueValue');
  const brightnessValue = document.querySelector('#sceneBrightnessValue');
  const resetButton = document.querySelector('#sceneResetBtn');
  let state = { ...DEFAULT_SCENE_SETTINGS };
  try {
    const raw = await store.get('sandboxSceneSettings');
    if (raw) {
      const saved = JSON.parse(raw);
      if (BUILT_IN_SCENES.some((scene) => scene.id === saved.scene)) state.scene = saved.scene;
      state.hue = Math.max(-45, Math.min(45, Number(saved.hue) || 0));
      state.brightness = Math.max(70, Math.min(130, Number(saved.brightness) || 100));
    }
  } catch { state = { ...DEFAULT_SCENE_SETTINGS }; }

  let saveTimer = null;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      void store.set('sandboxSceneSettings', JSON.stringify(state)).catch(() => {});
    }, 180);
  };
  const apply = () => {
    if (canvas) canvas.style.filter = `brightness(${state.brightness}%) hue-rotate(${state.hue}deg)`;
    if (hue) hue.value = String(state.hue);
    if (brightness) brightness.value = String(state.brightness);
    if (hueValue) hueValue.textContent = `${state.hue}°`;
    if (brightnessValue) brightnessValue.textContent = `${state.brightness}%`;
    container?.querySelectorAll('[data-scene]').forEach((button) => {
      const selected = button.dataset.scene === state.scene;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    onChange?.(state.scene);
  };

  if (container) {
    container.replaceChildren();
    for (const scene of BUILT_IN_SCENES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'scene-card';
      button.dataset.scene = scene.id;
      button.setAttribute('aria-pressed', 'false');
      const preview = document.createElement('span');
      preview.className = `scene-preview scene-${scene.id}`;
      preview.setAttribute('aria-hidden', 'true');
      const title = document.createElement('strong');
      title.textContent = t(scene.title);
      const description = document.createElement('span');
      description.textContent = t(scene.description);
      button.append(preview, title, description);
      button.addEventListener('click', () => {
        state.scene = scene.id;
        apply();
        save();
      });
      container.appendChild(button);
    }
  }
  hue?.addEventListener('input', () => { state.hue = Number(hue.value) || 0; apply(); save(); });
  brightness?.addEventListener('input', () => { state.brightness = Number(brightness.value) || 100; apply(); save(); });
  resetButton?.addEventListener('click', () => { state = { ...DEFAULT_SCENE_SETTINGS }; apply(); save(); });
  apply();

  return {
    get active() { return state.scene; },
    setActive(scene) {
      if (!BUILT_IN_SCENES.some((item) => item.id === scene)) return;
      state.scene = scene;
      apply();
      save();
    },
  };
}
