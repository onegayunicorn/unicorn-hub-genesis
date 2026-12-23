// Game Portal controller: worlds, uploaded game/expansion bundles,
// optional engine bootstrap, and smart ring hand-input binding.

import { loadWorlds, saveCustomWorlds, launchWorld, validHttpsUrl, ENGINE_LABELS, BUNDLE_STORAGE_KEY } from '../worlds.js';
import { bootstrapEngine, engineDetection } from '../bootstrap.js';
import { babylonWorldHtml, BABYLON_ENGINE_CDN } from '../babylon.js';
import { unityWorldHtml } from '../unity.js';
import { SmartRingDriver } from './smart-ring.js';

const $ = (selector) => document.querySelector(selector);
const MAX_FILE_CHARS = 256 * 1024;
const MAX_BUNDLES = 20;
const ALLOWED_EXT = /\.(html?|m?js|json|glb|gltf|zip)$/i;

function extOf(name) {
  const match = String(name || '').match(/\.([a-z0-9]+)$/i);
  return match ? match[1].toLowerCase() : '';
}

function kindFromExt(ext) {
  if (ext === 'html' || ext === 'htm') return 'world';
  if (ext === 'js' || ext === 'mjs') return 'engine';
  if (ext === 'zip' || ext === 'glb' || ext === 'gltf') return 'expansion';
  return 'game';
}

function safeBundles(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_BUNDLES).filter((item) => {
    if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.content !== 'string') return false;
    return item.content.length <= MAX_FILE_CHARS && ['world', 'game', 'expansion', 'engine'].includes(item.kind);
  }).map((item) => ({
    id: item.id.slice(0, 80),
    name: item.name.slice(0, 80),
    kind: item.kind,
    ext: String(item.ext || 'html').slice(0, 8),
    size: Number(item.size) || 0,
    content: item.content,
  }));
}

export function initGamePortal({ store, toast, t: translate, showScreen, launchStereo, openGame }) {
  const t = (key, values) => translate(key.startsWith('app.') ? key : 'app.' + key, values);
  let worlds = [];
  let bundles = [];
  let activeTab = 'worlds';
  let ring = null;
  let ringInputEnabled = false;
  const ringState = { gesture: null, ax: null, ay: null, az: null, packets: 0, source: null };

  const setText = (selector, value) => {
    const element = typeof selector === 'string' ? $(selector) : selector;
    if (element) element.textContent = value;
  };

  function setTab(tab) {
    if (!['worlds', 'games', 'ring'].includes(tab)) return;
    activeTab = tab;
    document.querySelectorAll('[data-portal-tab]').forEach((button) => {
      const selected = button.dataset.portalTab === tab;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-selected', String(selected));
    });
    document.querySelectorAll('[data-portal-pane]').forEach((pane) => {
      pane.hidden = pane.dataset.portalPane !== tab;
    });
  }

  function renderBundleTypes() {
    const wrap = $('#bundleTypes');
    if (!wrap) return;
    wrap.replaceChildren();
    const detected = engineDetection();
    const labels = [
      ['.html', 'World / game bundle'],
      ['.js', 'Babylon / Unity engine'],
      ['.glb · .gltf', '3D model expansion'],
      ['.zip · .json', 'Expansion pack'],
      ['WebGL', detected.webgl ? t('app.available') : t('app.notAvailable')],
      ['Babylon', detected.babylon ? t('app.available') : t('app.notAvailable')],
      ['Unity', detected.unity ? t('app.available') : t('app.notAvailable')],
    ];
    for (const [label, value] of labels) {
      const chip = document.createElement('span');
      chip.className = 'bundle-type';
      chip.textContent = `${label} · ${value}`;
      wrap.appendChild(chip);
    }
  }

  function renderBundles() {
    const list = $('#bundleList');
    if (!list) return;
    list.replaceChildren();
    for (const bundle of bundles) {
      const row = document.createElement('div');
      row.className = 'bundle-row';
      const name = document.createElement('span');
      name.className = 'b-name';
      name.textContent = `${bundle.name} (${bundle.ext}, ${Math.max(1, Math.round(bundle.size / 1024))} KB)`;
      const kind = document.createElement('span');
      kind.className = 'b-kind';
      kind.textContent = t(`app.portalKind${bundle.kind[0].toUpperCase()}${bundle.kind.slice(1)}`);
      const useButton = document.createElement('button');
      useButton.type = 'button';
      useButton.className = 'btn btn-primary';
      useButton.textContent = t(bundle.kind === 'engine' ? 'portalAttach' : 'portalOpen');
      useButton.setAttribute('aria-label', `${useButton.textContent}: ${bundle.name}`);
      useButton.addEventListener('click', () => useBundle(bundle));
      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'btn btn-ghost';
      removeButton.textContent = t('portalRemove');
      removeButton.setAttribute('aria-label', `${t('portalRemove')}: ${bundle.name}`);
      removeButton.addEventListener('click', () => {
        bundles = bundles.filter((item) => item.id !== bundle.id);
        worlds = worlds.filter((world) => world.builtIn || world.bundleId !== bundle.id);
        void persist();
        toast(t('portalRemoved'));
      });
      row.append(name, kind, useButton, removeButton);
      list.appendChild(row);
    }
    const empty = $('#emptyBundles');
    if (empty) empty.hidden = bundles.length > 0;
  }

  async function persist() {
    const ok = await store.set(BUNDLE_STORAGE_KEY, JSON.stringify(bundles));
    const okWorlds = await saveCustomWorlds(store, worlds);
    if (!ok || !okWorlds) toast(t('app.saveFailed'));
    renderWorlds();
    renderBundles();
  }

  function renderWorlds() {
    const grid = $('#worldGrid');
    if (!grid) return;
    grid.replaceChildren();
    for (const world of worlds) {
      const card = document.createElement('article');
      card.className = 'world-card';
      const visual = document.createElement('div');
      visual.className = 'world-visual';
      visual.dataset.engine = world.engine || 'html';
      visual.textContent = ENGINE_LABELS[world.engine] || world.engine || 'World';
      const title = document.createElement('h3');
      title.className = 'world-title';
      title.textContent = world.name;
      const meta = document.createElement('p');
      meta.className = 'world-meta';
      meta.textContent = world.description || `${t('portalCustomWorld')} · ${ENGINE_LABELS[world.engine] || 'World'}`;
      const actions = document.createElement('div');
      actions.className = 'world-actions';
      const enter = document.createElement('button');
      enter.type = 'button';
      enter.className = 'btn btn-primary';
      enter.textContent = t('portalEnterWorld');
      enter.addEventListener('click', () => enterWorld(world));
      actions.appendChild(enter);
      if (!world.builtIn) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn-ghost';
        remove.textContent = t('portalRemove');
        remove.setAttribute('aria-label', `${t('portalRemove')}: ${world.name}`);
        remove.addEventListener('click', () => {
          worlds = worlds.filter((item) => item.id !== world.id);
          void persist();
          toast(t('portalRemoved'));
        });
        actions.appendChild(remove);
      }
      card.append(visual, title, meta, actions);
      grid.appendChild(card);
    }
    const empty = $('#emptyWorlds');
    if (empty) empty.hidden = worlds.length > 0;
  }

  async function enterWorld(world) {
    if (world.builtIn) {
      launchWorld(world, { showScreen, launchStereo });
      return;
    }
    if (world.kind === 'url') {
      launchWorld(world, { openGame });
      return;
    }
    const bundle = bundles.find((item) => item.id === world.bundleId);
    if (!bundle) { toast(t('portalBundleInvalid')); return; }
    if (bundle.ext === 'js' || bundle.ext === 'mjs') {
      try {
        await bootstrapEngine(bundle.kind === 'engine' ? 'babylon' : 'html', { code: bundle.content, t });
        toast(t('portalBundleSaved'));
      } catch (error) { toast(error.message); }
      return;
    }
    if (bundle.ext === 'json' || bundle.ext === 'glb' || bundle.ext === 'gltf' || bundle.ext === 'zip') {
      toast(t('portalNoEngine'));
      return;
    }
    launchWorld(world, { bundle, openGame });
  }

  async function useBundle(bundle) {
    const status = $('#bundleStatus');
    if (bundle.kind === 'engine' || bundle.ext === 'js' || bundle.ext === 'mjs') {
      try {
        const result = await bootstrapEngine('babylon', { code: bundle.content, t });
        setText(status, `${bundle.name}: ${result.name} ${result.ready ? t('app.available') : t('app.notAvailable')}`);
        renderBundleTypes();
      } catch (error) { setText(status, error.message); }
      return;
    }
    if (bundle.kind === 'expansion') {
      setText(status, t('portalNoEngine'));
      return;
    }
    const name = bundle.name.replace(/\.html?$/i, '');
    const world = {
      id: 'w' + Date.now(),
      name,
      engine: detectEngine(bundle.content),
      description: `${t('portalCustomWorld')} · ${bundle.ext.toUpperCase()}`,
      kind: 'bundle',
      bundleId: bundle.id,
    };
    worlds.push(world);
    await persist();
    setTab('worlds');
    toast(t('portalWorldAdded'));
  }

  function detectEngine(content) {
    const text = String(content || '').toLowerCase();
    if (text.includes('babylon')) return 'babylon';
    if (text.includes('unityinstance') || text.includes('unity webgl')) return 'unity';
    if (text.includes('xrsession') || text.includes('navigator.xr')) return 'webxr';
    return 'html';
  }

  async function addBundleFile(file, kind) {
    const status = $('#bundleStatus');
    if (!file) return;
    const ext = extOf(file.name);
    if (!ALLOWED_EXT.test(file.name)) { toast(t('portalBundleInvalid')); return; }
    if (file.size > MAX_FILE_CHARS) { toast(t('portalBundleTooLarge')); return; }
    if (bundles.length >= MAX_BUNDLES) { toast(t('portalBundleLimit')); return; }
    try {
      const content = await file.text();
      if (content.length > MAX_FILE_CHARS) { toast(t('portalBundleTooLarge')); return; }
      const name = ($('#bundleName')?.value || '').trim().slice(0, 80) || file.name.replace(/\.[^.]+$/, '');
      const entry = { id: 'b' + Date.now(), name, kind: kind || kindFromExt(ext), ext, size: content.length, content };
      bundles.unshift(entry);
      if (entry.kind === 'world' && (ext === 'html' || ext === 'htm')) {
        worlds.push({
          id: 'w' + Date.now(),
          name,
          engine: detectEngine(content),
          description: `${t('portalCustomWorld')} · ${ext.toUpperCase()}`,
          kind: 'bundle',
          bundleId: entry.id,
        });
      }
      const ok = await store.set(BUNDLE_STORAGE_KEY, JSON.stringify(bundles));
      if (!ok) { toast(t('portalBundleLimit')); return; }
      await saveCustomWorlds(store, worlds);
      setText(status, t('portalBundleSaved'));
      if ($('#bundleName')) $('#bundleName').value = '';
      renderWorlds();
      renderBundles();
      toast(t('portalBundleSaved'));
    } catch { toast(t('portalBundleInvalid')); }
  }

  function addWorldUrl(url) {
    const name = ($('#bundleName')?.value || '').trim().slice(0, 80) || new URL(url).hostname;
    const lower = url.toLowerCase();
    const engine = lower.includes('babylon') ? 'babylon' : lower.includes('unity') ? 'unity' : 'url';
    worlds.push({
      id: 'w' + Date.now(),
      name,
      engine,
      description: url,
      kind: 'url',
      url,
    });
    void persist();
    toast(t('portalWorldAdded'));
  }

  function renderRing() {
    const grid = $('#ringGrid');
    if (!grid) return;
    const chips = [
      ['ringGesture', ringState.gesture || t('ringNone')],
      ['ringAccel', typeof ringState.ax === 'number' ? `${ringState.ax.toFixed(2)}, ${ringState.ay.toFixed(2)}, ${ringState.az.toFixed(2)}` : t('ringNone')],
      ['ringHand', ringInputEnabled ? t('ringInputOn') : t('ringInputOff')],
      ['ringSource', ringState.source || t('ringNone')],
      ['ringPackets', String(ringState.packets)],
    ];
    grid.replaceChildren();
    for (const [labelKey, value] of chips) {
      const chip = document.createElement('div');
      chip.className = 'ring-chip' + (labelKey === 'ringGesture' && ringState.gesture && ringState.gesture !== 'neutral' ? ' is-active' : '');
      const label = document.createElement('div');
      label.className = 'r-label';
      label.textContent = t(labelKey);
      const amount = document.createElement('div');
      amount.className = 'r-value';
      amount.textContent = value;
      chip.append(label, amount);
      grid.appendChild(chip);
    }
  }

  function updateRingButtons() {
    const connected = !!ring?.connected;
    const connectBtn = $('#ringConnectBtn');
    const calibrateBtn = $('#ringCalibrateBtn');
    const toggleBtn = $('#ringToggleBtn');
    if (connectBtn) {
      connectBtn.setAttribute('aria-pressed', String(connected));
      connectBtn.disabled = !!ring?.busy;
    }
    setText('#ringConnectLabel', t(connected ? 'ringDisconnect' : 'ringConnect'));
    if (calibrateBtn) calibrateBtn.disabled = !connected;
    if (toggleBtn) {
      toggleBtn.disabled = !connected;
      toggleBtn.setAttribute('aria-pressed', String(ringInputEnabled));
    }
    setText('#ringToggleLabel', t(ringInputEnabled ? 'ringDisableInput' : 'ringEnableInput'));
  }

  function initRing() {
    ring = new SmartRingDriver({
      onSample: (sample) => {
        ringState.gesture = sample.gesture;
        ringState.ax = sample.ax;
        ringState.ay = sample.ay;
        ringState.az = sample.az;
        ringState.source = sample.source;
        ringState.packets = sample.packets;
        renderRing();
        // Gesture commands are forwarded to the Sandbox physics loop when enabled.
        window.__ringInput = ringInputEnabled ? { ...sample } : null;
      },
      onStatus: (state, info) => {
        const messages = {
          unavailable: 'ringUnavailable',
          connecting: 'ringConnecting',
          connected: 'ringConnected',
          disconnected: 'ringDisconnected',
          cancelled: 'ringCancelled',
          failed: 'ringFailed',
        };
        setText('#ringStatus', state === 'connected' && info?.streamed === 0 ? t('ringNoStream') : t(messages[state] || 'ringNone'));
        if (state === 'disconnected') { ringInputEnabled = false; window.__ringInput = null; }
        updateRingButtons();
        renderRing();
      },
    });
    renderRing();
    updateRingButtons();
  }

  // Wire fixed markup controls.
  document.querySelectorAll('[data-portal-tab]').forEach((button) => {
    button.addEventListener('click', () => setTab(button.dataset.portalTab));
  });
  $('#portalAddWorldBtn')?.addEventListener('click', () => { setTab('games'); $('#bundleName')?.focus(); });
  $('#bundleFileInput')?.addEventListener('change', (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (file) void addBundleFile(file, $('#bundleKind')?.value);
    input.value = '';
  });
  $('#bundleUrlForm')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('#bundleUrlInput');
    const url = validHttpsUrl((input?.value || '').trim());
    if (!url) { toast(t('portalInvalidUrl')); return; }
    addWorldUrl(url);
    if (input) input.value = '';
  });
  $('#ringConnectBtn')?.addEventListener('click', async () => {
    if (ring?.connected) { ring.disconnect(); return; }
    setText('#ringStatus', t('ringConnecting'));
    await ring?.connect();
  });
  $('#ringCalibrateBtn')?.addEventListener('click', () => {
    const ok = ring?.calibrate();
    setText('#ringStatus', t(ok ? 'ringCalibrated' : 'ringNoStream'));
  });
  $('#ringToggleBtn')?.addEventListener('click', () => {
    ringInputEnabled = !ringInputEnabled;
    if (!ringInputEnabled) window.__ringInput = null;
    updateRingButtons();
    renderRing();
    toast(t(ringInputEnabled ? 'ringInputOn' : 'ringInputOff'));
  });
  window.addEventListener('pagehide', () => ring?.disconnect());

  initRing();
  renderBundleTypes();

  return {
    async init() {
      try { worlds = await loadWorlds(store); }
      catch { worlds = []; }
      try {
        const raw = await store.get(BUNDLE_STORAGE_KEY);
        bundles = raw ? safeBundles(JSON.parse(raw)) : [];
      } catch { bundles = []; }
      renderWorlds();
      renderBundles();
    },
    onScreenChange(screen) {
      if (screen !== 'portal' && screen !== 'sandbox' && ring?.connected) ring.disconnect();
    },
    get ringSample() { return window.__ringInput; },
    helpers: { babylonWorldHtml, BABYLON_ENGINE_CDN, unityWorldHtml },
  };
}
