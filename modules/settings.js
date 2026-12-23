import { DEFAULT_PROFILE, sanitizeProfile } from './headset-profile.js';

export function initSettings({ t, toast, profileStore, onProfileChange, getPlayerDiagnostics, getLibraryCount, clearLibrary, confirmVrEntry }) {
  const $ = (selector) => document.querySelector(selector);
  const profileSelect = $('#profileSelect');
  const profileName = $('#profileNameInput');
  const status = $('#settingsStatus');
  let current = profileStore.settings;
  let saveTimer = null;

  function setStatus(key) { if (status) status.textContent = key ? t(key) : ''; }

  function renderControls() {
    current = sanitizeProfile(current);
    document.querySelectorAll('[data-profile]').forEach((input) => {
      const key = input.dataset.profile;
      if (!(key in current)) return;
      if (input.type === 'checkbox') input.checked = current[key] === true;
      else input.value = String(current[key]);
      const output = document.querySelector(`[data-profile-output="${key}"]`);
      if (output) output.textContent = key === 'eyeSeparation' ? `${current[key]} mm` : key === 'screenDistance' ? `${Number(current[key]).toFixed(1)} m` : key === 'brightness' ? `${current[key]}%` : String(current[key]);
    });
    if (profileName) profileName.value = current.profileName || 'Default';
    onProfileChange?.(current);
  }

  function renderProfileList() {
    if (!profileSelect) return;
    const selected = profileSelect.value;
    profileSelect.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = t('app.profileChoose');
    profileSelect.appendChild(placeholder);
    for (const name of Object.keys(profileStore.profiles).sort((a, b) => a.localeCompare(b))) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      profileSelect.appendChild(option);
    }
    profileSelect.value = Object.hasOwn(profileStore.profiles, selected) ? selected : '';
  }

  function collect() {
    const next = { ...current };
    document.querySelectorAll('[data-profile]').forEach((input) => {
      const key = input.dataset.profile;
      if (input.type === 'checkbox') next[key] = input.checked;
      else next[key] = input.value;
    });
    next.profileName = (profileName?.value || current.profileName || 'Default').trim().slice(0, 48) || 'Default';
    return sanitizeProfile(next);
  }

  async function persistCurrent() {
    try {
      current = await profileStore.saveSettings(current);
      setStatus('app.settingsSaved');
    } catch { setStatus('app.settingsSaveError'); }
  }

  function changed() {
    current = collect();
    renderControls();
    setStatus('app.settingsSaving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void persistCurrent(), 260);
  }

  async function apply(next) {
    try {
      current = await profileStore.saveSettings(next);
      renderControls();
      setStatus('app.settingsSaved');
      return true;
    } catch { setStatus('app.settingsSaveError'); return false; }
  }

  function downloadJson(filename, data) {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    } catch { return false; }
  }

  async function diagnostics() {
    const video = document.createElement('video');
    const canvas = document.createElement('canvas');
    let webgl = false;
    try {
      const gl = canvas.getContext('webgl');
      webgl = !!gl;
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch { webgl = false; }
    const supportTypes = [
      'video/mp4; codecs="avc1.42E01E"',
      'video/webm; codecs="vp9"',
      'video/webm; codecs="vp8"',
      'video/mp4; codecs="hvc1"',
    ];
    const mediaSupport = supportTypes.map((type) => ({ type: type.split(';')[0], support: video.canPlayType(type) || '—' }));
    let storage = 'unavailable';
    try {
      const estimate = await navigator.storage?.estimate?.();
      if (estimate) storage = `${Math.round((estimate.usage || 0) / 1048576)} MB used`;
    } catch { /* keep generic */ }
    const details = {
      runtime: window.innerWidth < 700 ? 'phone-size browser' : 'large-screen browser',
      secureContext: !!window.isSecureContext,
      webgl,
      mediaSupport,
      playback: getPlayerDiagnostics?.() || { mode: 'none', renderer: 'not started', playing: false },
      libraryItems: Number(getLibraryCount?.()) || 0,
      storage,
      // Intentionally omit raw user agent, device identifiers, file names, URLs and location.
    };
    const list = $('#diagnosticList');
    if (list) {
      list.replaceChildren();
      const rows = [
        [t('app.diagRuntime'), details.runtime],
        [t('app.diagSecure'), details.secureContext ? t('app.diagYes') : t('app.diagNo')],
        [t('app.diagWebgl'), details.webgl ? t('app.diagAvailable') : t('app.diagUnavailable')],
        [t('app.diagPlayback'), `${details.playback.mode} · ${details.playback.renderer}`],
        [t('app.diagLibrary'), String(details.libraryItems)],
        [t('app.diagStorage'), details.storage],
        ...mediaSupport.map((item) => [item.type, item.support]),
      ];
      for (const [labelText, valueText] of rows) {
        const row = document.createElement('div');
        row.className = 'diagnostic-row';
        const label = document.createElement('span');
        label.textContent = labelText;
        const value = document.createElement('b');
        value.textContent = String(valueText);
        row.append(label, value);
        list.appendChild(row);
      }
    }
    return details;
  }

  document.querySelectorAll('[data-profile]').forEach((input) => {
    const eventName = input.type === 'range' ? 'input' : 'change';
    const handler = input.dataset.profile === 'splitScreen' ? async () => {
      if (input.checked && !current.splitScreen && !(await confirmVrEntry?.())) { input.checked = false; return; }
      changed();
    } : changed;
    input.addEventListener(eventName, handler);
  });
  profileName?.addEventListener('input', changed);
  $('#saveProfileBtn')?.addEventListener('click', async () => {
    clearTimeout(saveTimer);
    current = collect();
    try {
      current = await profileStore.saveSettings(current);
      await profileStore.saveNamed(profileName?.value || current.profileName, current);
      renderControls();
      renderProfileList();
      toast(t('app.profileSaved'));
    } catch { toast(t('app.settingsSaveError')); }
  });
  $('#loadProfileBtn')?.addEventListener('click', async () => {
    const loaded = await profileStore.applyNamed(profileSelect?.value || '');
    if (!loaded) { toast(t('app.profileChooseFirst')); return; }
    current = loaded;
    renderControls();
    toast(t('app.profileLoaded'));
  });
  $('#deleteProfileBtn')?.addEventListener('click', async () => {
    const name = profileSelect?.value || '';
    if (!name) { toast(t('app.profileChooseFirst')); return; }
    try {
      await profileStore.removeNamed(name);
      renderProfileList();
      toast(t('app.profileDeleted'));
    } catch { toast(t('app.settingsSaveError')); }
  });
  $('#resetProfileBtn')?.addEventListener('click', () => {
    current = { ...DEFAULT_PROFILE };
    void apply(current);
    toast(t('app.profileResetToast'));
  });
  $('#exportSettingsBtn')?.addEventListener('click', () => {
    clearTimeout(saveTimer);
    current = collect();
    void persistCurrent().then(() => {
      if (!downloadJson('sovereign-vr-settings.json', profileStore.exportData())) toast(t('app.exportFailed'));
    });
  });
  $('#importSettingsInput')?.addEventListener('change', async (event) => {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    try {
      if (file.size > 128 * 1024) throw new Error('size');
      const imported = await profileStore.importSettings(JSON.parse(await file.text()));
      current = imported.settings;
      renderControls();
      renderProfileList();
      toast(t('app.settingsImported'));
    } catch { toast(t('app.settingsImportFailed')); }
    event.currentTarget.value = '';
  });
  $('#runDiagnosticsBtn')?.addEventListener('click', () => { void diagnostics().then(() => setStatus('app.diagComplete')).catch(() => setStatus('app.diagFailed')); });
  $('#exportDiagnosticsBtn')?.addEventListener('click', async () => {
    try {
      const report = await diagnostics();
      if (!downloadJson('sovereign-vr-diagnostics.json', { version: 1, generatedAt: new Date().toISOString(), ...report })) toast(t('app.exportFailed'));
    } catch { toast(t('app.diagFailed')); }
  });
  $('#clearLibraryBtn')?.addEventListener('click', () => {
    if (window.confirm(t('app.clearLibraryConfirm'))) void clearLibrary();
  });

  renderControls();
  renderProfileList();
  void diagnostics().catch(() => {});
  return {
    get settings() { return current; },
    refresh() { current = profileStore.settings; renderControls(); renderProfileList(); },
    diagnostics,
  };
}
