import { inspectMedia, readDuration, formatBytes, formatDuration, normalizeLayout } from './media-formats.js';

const LIBRARY_KEY = 'localMediaLibrary';
const PLAYLIST_KEY = 'localMediaPlaylists';
const MAX_ITEMS = 200;
let databasePromise;

function openHandleDatabase() {
  if (!('indexedDB' in window)) return Promise.resolve(null);
  if (!databasePromise) {
    databasePromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open('sovereign-vr-local-files', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('handles');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  return databasePromise;
}

function idbRequest(db, mode, action) {
  return new Promise((resolve) => {
    try {
      const transaction = db.transaction('handles', mode);
      const request = action(transaction.objectStore('handles'));
      request.onsuccess = () => resolve(request.result ?? true);
      request.onerror = () => resolve(null);
      transaction.onabort = () => resolve(null);
    } catch { resolve(null); }
  });
}

const makeId = () => `media-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
const isMediaFile = (file) => /^(video|image)\//i.test(file?.type || '') || /\.(mp4|m4v|mov|webm|ogv|mkv|avi|jpg|jpeg|png|webp|gif|avif)$/i.test(file?.name || '');

export function initLibrary({ store, t, toast, showScreen, onOpen, onClear }) {
  const $ = (selector) => document.querySelector(selector);
  const fileInput = $('#mediaFileInput');
  const folderInput = $('#folderFileInput');
  const entries = [];
  const fileRefs = new Map();
  const handles = new Map();
  const playlists = [];
  let pendingRelink = '';

  async function readStored(key, fallback) {
    try {
      const raw = await store.get(key);
      if (!raw) return fallback;
      const value = JSON.parse(raw);
      return value ?? fallback;
    } catch { return fallback; }
  }

  async function persist() {
    try {
      const ok = await store.set(LIBRARY_KEY, JSON.stringify(entries.slice(0, MAX_ITEMS)));
      if (!ok) throw new Error('storage');
      const savedLists = await store.set(PLAYLIST_KEY, JSON.stringify(playlists.slice(0, 40)));
      if (!savedLists) throw new Error('storage');
      return true;
    } catch {
      toast(t('app.saveFailed'));
      return false;
    }
  }

  function isAvailable(entry) {
    return entry.source === 'url' || fileRefs.has(entry.id) || handles.has(entry.id);
  }

  function openLocal(entry) {
    onOpen?.(entry, fileRefs.get(entry.id) || null);
  }

  async function addHandle(id, handle) {
    if (!handle) return;
    const db = await openHandleDatabase();
    if (!db) return;
    const result = await idbRequest(db, 'readwrite', (objectStore) => objectStore.put(handle, id));
    if (result !== null) handles.set(id, handle);
  }

  async function getHandle(id) {
    if (handles.has(id)) return handles.get(id);
    const db = await openHandleDatabase();
    if (!db) return null;
    const handle = await idbRequest(db, 'readonly', (objectStore) => objectStore.get(id));
    if (handle) handles.set(id, handle);
    return handle || null;
  }

  async function deleteHandle(id) {
    handles.delete(id);
    const db = await openHandleDatabase();
    if (db) await idbRequest(db, 'readwrite', (objectStore) => objectStore.delete(id));
  }

  function durationFor(file) {
    return readDuration(file).catch(() => 0);
  }

  async function buildEntry(file, handle) {
    const info = inspectMedia(file);
    const id = makeId();
    fileRefs.set(id, file);
    await addHandle(id, handle);
    return {
      id, name: String(file.name || t('app.unnamedMedia')).slice(0, 180), kind: info.kind,
      mime: info.mime.slice(0, 100), size: info.size, modified: info.modified,
      duration: 0, layout: normalizeLayout(info.layout), confidence: info.confidence,
      support: info.support, source: 'local', favorite: false, lastOpened: 0,
      progress: 0, playlistIds: [],
    };
  }

  async function attachFile(entry, file, handle) {
    if (!file || !isMediaFile(file)) { toast(t('app.mediaFileInvalid')); return; }
    const info = inspectMedia(file);
    const duration = info.kind === 'video' ? await durationFor(file) : 0;
    fileRefs.set(entry.id, file);
    await addHandle(entry.id, handle);
    Object.assign(entry, {
      name: String(file.name || entry.name).slice(0, 180), kind: info.kind, mime: info.mime.slice(0, 100),
      size: info.size, modified: info.modified, duration, layout: normalizeLayout(info.layout),
      confidence: info.confidence, support: info.support, source: 'local',
    });
    pendingRelink = '';
    await persist();
    render();
    toast(t('app.mediaRelinked'));
    if (entry.progress > 0) openLocal(entry);
  }

  async function importFiles(fileList, fileHandles = []) {
    const files = Array.from(fileList || []).filter(isMediaFile);
    if (!files.length) { toast(t('app.mediaFileInvalid')); return; }
    if (pendingRelink) {
      const target = entries.find((entry) => entry.id === pendingRelink);
      const index = files.findIndex((file) => file.name === target?.name);
      const selected = index >= 0 ? index : 0;
      const handlesList = fileHandles.length ? fileHandles : [];
      if (target) await attachFile(target, files[selected], handlesList[selected]);
      files.splice(selected, 1);
      fileHandles = handlesList.filter((_, itemIndex) => itemIndex !== selected);
    }
    const room = Math.max(0, MAX_ITEMS - entries.length);
    const limited = files.slice(0, room);
    if (!limited.length) { toast(t('app.libraryLimit')); return; }
    const created = [];
    for (let index = 0; index < limited.length; index++) {
      try { created.push(await buildEntry(limited[index], fileHandles[index])); }
      catch { /* keep other files if one decoder or handle fails */ }
    }
    entries.unshift(...created);
    await persist();
    render();
    for (const entry of created.slice(0, 12)) {
      const file = fileRefs.get(entry.id);
      if (entry.kind !== 'video' || !file) continue;
      void durationFor(file).then(async (duration) => {
        if (!duration || !entries.some((item) => item.id === entry.id)) return;
        entry.duration = duration;
        await persist();
        render();
      });
    }
    if (created.length) toast(t('app.mediaAdded'));
    if (files.length > room) toast(t('app.libraryLimit'));
  }

  async function pickFiles() {
    if (typeof window.showOpenFilePicker === 'function') {
      try {
        const selected = await window.showOpenFilePicker({
          multiple: true,
          types: [{ description: 'Media files', accept: { 'video/mp4': ['.mp4', '.m4v'], 'video/quicktime': ['.mov'], 'video/webm': ['.webm'], 'video/ogg': ['.ogv'], 'video/x-matroska': ['.mkv'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/png': ['.png'], 'image/webp': ['.webp'], 'image/avif': ['.avif'] } }],
        });
        const files = await Promise.all(selected.map((handle) => handle.getFile()));
        await importFiles(files, selected);
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
    fileInput?.click();
  }

  function clearRow(list, text, className = '') {
    const node = document.createElement('span');
    node.className = className;
    node.textContent = text;
    list.appendChild(node);
  }

  function render() {
    const list = $('#libraryList');
    const empty = $('#libraryEmpty');
    const search = ($('#librarySearch')?.value || '').trim().toLowerCase();
    const filter = $('#libraryFilter')?.value || 'all';
    const sort = $('#librarySort')?.value || 'recent';
    const playlistId = $('#playlistFilter')?.value || '';
    let visible = entries.filter((entry) => {
      if (filter === 'favorites' && !entry.favorite) return false;
      if (filter === 'recent' && !entry.lastOpened) return false;
      if (filter === 'continue' && !(entry.progress > 0 && entry.duration > 0 && entry.progress < 0.95)) return false;
      if (playlistId && !entry.playlistIds?.includes(playlistId)) return false;
      return !search || entry.name.toLowerCase().includes(search);
    });
    visible.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : sort === 'size' ? b.size - a.size : sort === 'duration' ? b.duration - a.duration : b.lastOpened - a.lastOpened);
    if (list) {
      list.replaceChildren();
      for (const entry of visible) list.appendChild(createRow(entry));
    }
    if (empty) empty.hidden = visible.length > 0;
    renderPlaylistFilters();
    renderContinue();
  }

  function createRow(entry) {
    const row = document.createElement('article');
    row.className = 'media-row';
    const details = document.createElement('div');
    details.className = 'media-details';
    const title = document.createElement('h3');
    title.textContent = entry.name || t('app.unnamedMedia');
    const meta = document.createElement('p');
    const supportKey = ({ likely: 'app.decoderLikely', possible: 'app.decoderPossible', unsupported: 'app.decoderUnsupported', uncertain: 'app.decoderUncertain' })[entry.support] || 'app.decoderUnknown';
    meta.textContent = `${entry.kind === 'image' ? t('app.mediaPhoto') : formatDuration(entry.duration)} · ${formatBytes(entry.size)} · ${t(supportKey)}`;
    const badge = document.createElement('span');
    badge.className = 'media-badge';
    const layoutKey = ({ flat: 'app.layoutFlat', cinema: 'app.layoutCinema', '360': 'app.layout360', '180': 'app.layout180', sbs: 'app.layoutSbs', ou: 'app.layoutOu', mono: 'app.layoutMono' })[entry.layout] || 'app.layoutFlat';
    badge.textContent = `${t(layoutKey)} · ${t(entry.confidence === 'manual' ? 'app.layoutManual' : 'app.layoutGuess')}`;
    const source = document.createElement('span');
    source.className = `media-availability ${isAvailable(entry) ? 'is-ready' : 'needs-relink'}`;
    source.textContent = isAvailable(entry) ? (entry.source === 'url' ? t('app.mediaNetwork') : t('app.mediaOnDevice')) : t('app.mediaRelink');
    details.append(title, meta, badge, source);
    const actions = document.createElement('div');
    actions.className = 'media-actions';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'btn btn-primary';
    open.textContent = isAvailable(entry) ? t('app.mediaPlay') : t('app.mediaRelinkButton');
    open.addEventListener('click', () => void openEntry(entry));
    const favorite = document.createElement('button');
    favorite.type = 'button';
    favorite.className = 'btn btn-ghost';
    favorite.textContent = entry.favorite ? t('app.mediaUnfavorite') : t('app.mediaFavorite');
    favorite.setAttribute('aria-pressed', String(!!entry.favorite));
    favorite.setAttribute('aria-label', `${favorite.textContent}: ${entry.name}`);
    favorite.addEventListener('click', async () => { entry.favorite = !entry.favorite; await persist(); render(); });
    const playlist = document.createElement('select');
    playlist.className = 'media-playlist-select';
    playlist.setAttribute('aria-label', `${t('app.mediaPlaylist')}: ${entry.name}`);
    const noList = document.createElement('option');
    noList.value = '';
    noList.textContent = t('app.noPlaylist');
    playlist.appendChild(noList);
    for (const item of playlists) {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.name;
      playlist.appendChild(option);
    }
    playlist.value = entry.playlistIds?.[0] || '';
    playlist.addEventListener('change', async () => { entry.playlistIds = playlist.value ? [playlist.value] : []; await persist(); render(); });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-ghost';
    remove.textContent = t('app.remove');
    remove.setAttribute('aria-label', `${t('app.remove')}: ${entry.name}`);
    remove.addEventListener('click', async () => {
      if (entry.source === 'local') await deleteHandle(entry.id);
      fileRefs.delete(entry.id);
      const index = entries.findIndex((item) => item.id === entry.id);
      if (index >= 0) entries.splice(index, 1);
      await persist();
      render();
    });
    actions.append(open, favorite, playlist, remove);
    row.append(details, actions);
    return row;
  }

  function renderPlaylistFilters() {
    const filter = $('#playlistFilter');
    if (!filter) return;
    const selected = filter.value;
    filter.replaceChildren();
    const all = document.createElement('option');
    all.value = '';
    all.textContent = t('app.allPlaylists');
    filter.appendChild(all);
    for (const item of playlists) {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.name;
      filter.appendChild(option);
    }
    filter.value = playlists.some((item) => item.id === selected) ? selected : '';
  }

  function renderContinue() {
    const card = $('#continueCard');
    const button = $('#continueBtn');
    const title = $('#continueTitle');
    const info = $('#continueInfo');
    const entry = entries.filter((item) => item.progress > 0 && item.duration > 0 && item.progress < 0.95).sort((a, b) => b.lastOpened - a.lastOpened)[0];
    if (!card || !entry) { if (card) card.hidden = true; return; }
    card.hidden = false;
    if (title) title.textContent = entry.name;
    if (info) info.textContent = `${formatDuration(entry.duration * entry.progress)} / ${formatDuration(entry.duration)} · ${isAvailable(entry) ? t('app.mediaOnDevice') : t('app.mediaRelink')}`;
    if (button) button.onclick = () => void openEntry(entry);
  }

  async function openEntry(entry) {
    if (entry.source === 'url') { entry.lastOpened = Date.now(); await persist(); render(); onOpen?.({ ...entry }, null); return; }
    let file = fileRefs.get(entry.id);
    if (!file) {
      const handle = await getHandle(entry.id);
      if (handle) {
        try {
          let permission = await handle.queryPermission({ mode: 'read' });
          if (permission !== 'granted') permission = await handle.requestPermission({ mode: 'read' });
          if (permission === 'granted') file = await handle.getFile();
        } catch { file = null; }
      }
    }
    if (!file) {
      pendingRelink = entry.id;
      toast(t('app.mediaRelinkPrompt'));
      fileInput?.click();
      return;
    }
    fileRefs.set(entry.id, file);
    entry.lastOpened = Date.now();
    await persist();
    render();
    onOpen?.({ ...entry }, file);
  }

  async function load() {
    const saved = await readStored(LIBRARY_KEY, []);
    if (Array.isArray(saved)) {
      for (const item of saved.slice(0, MAX_ITEMS)) {
        if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
        entries.push({
          id: item.id.slice(0, 100), name: item.name.slice(0, 180), kind: item.kind === 'image' ? 'image' : 'video',
          mime: typeof item.mime === 'string' ? item.mime.slice(0, 100) : '', size: Number(item.size) || 0,
          modified: Number(item.modified) || 0, duration: Number(item.duration) || 0,
          layout: normalizeLayout(item.layout), confidence: item.confidence === 'manual' ? 'manual' : 'default',
          support: typeof item.support === 'string' ? item.support : 'unknown', source: item.source === 'url' && /^https:\/\//i.test(item.url || '') ? 'url' : 'local',
          ...(item.source === 'url' && typeof item.url === 'string' ? { url: item.url.slice(0, 2048) } : {}),
          favorite: item.favorite === true, lastOpened: Number(item.lastOpened) || 0,
          progress: Math.max(0, Math.min(0.99, Number(item.progress) || 0)),
          playlistIds: Array.isArray(item.playlistIds) ? item.playlistIds.filter((id) => typeof id === 'string').slice(0, 10) : [],
        });
      }
    }
    const savedLists = await readStored(PLAYLIST_KEY, []);
    if (Array.isArray(savedLists)) {
      for (const item of savedLists.slice(0, 40)) if (item && typeof item.id === 'string' && typeof item.name === 'string') playlists.push({ id: item.id.slice(0, 80), name: item.name.slice(0, 60) });
    }
    for (const entry of entries) if (entry.source === 'local') await getHandle(entry.id);
    render();
  }

  async function updateEntry(id, patch) {
    const entry = entries.find((item) => item.id === id);
    if (!entry) return;
    Object.assign(entry, patch);
    await persist();
    render();
  }

  async function addDirectUrl(value) {
    let url;
    try { url = new URL(value); } catch { toast(t('app.mediaUrlInvalid')); return; }
    if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 2048) { toast(t('app.mediaUrlInvalid')); return; }
    if (entries.some((item) => item.source === 'url' && item.url === url.href)) { toast(t('app.mediaUrlDuplicate')); return; }
    if (entries.length >= MAX_ITEMS) { toast(t('app.libraryLimit')); return; }
    let displayName = url.pathname.split('/').pop() || url.hostname;
    try { displayName = decodeURIComponent(displayName); } catch { /* preserve encoded path */ }
    entries.unshift({ id: makeId(), name: displayName.slice(0, 180), kind: 'video', mime: '', size: 0, modified: Date.now(), duration: 0, layout: 'flat', confidence: 'default', support: 'unknown', source: 'url', url: url.href, favorite: false, lastOpened: 0, progress: 0, playlistIds: [] });
    await persist();
    render();
    const form = $('#networkMediaForm');
    if (form) form.hidden = true;
    toast(t('app.mediaUrlAdded'));
  }

  async function createPlaylist(name) {
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) return;
    if (playlists.some((item) => item.name.toLowerCase() === clean.toLowerCase())) { toast(t('app.playlistDuplicate')); return; }
    if (playlists.length >= 40) { toast(t('app.playlistLimit')); return; }
    playlists.unshift({ id: makeId(), name: clean });
    await persist();
    render();
    const input = $('#playlistNameInput');
    if (input) input.value = '';
    toast(t('app.playlistCreated'));
  }

  async function clearAll() {
    onClear?.();
    for (const id of [...handles.keys()]) await deleteHandle(id);
    entries.splice(0, entries.length);
    playlists.splice(0, playlists.length);
    await persist();
    render();
  }

  $('#chooseMediaBtn')?.addEventListener('click', () => void pickFiles());
  $('#chooseFolderBtn')?.addEventListener('click', () => folderInput?.click());
  fileInput?.addEventListener('change', (event) => { void importFiles(event.currentTarget.files); event.currentTarget.value = ''; });
  folderInput?.addEventListener('change', (event) => { void importFiles(event.currentTarget.files); event.currentTarget.value = ''; });
  $('#networkToggleBtn')?.addEventListener('click', () => {
    const form = $('#networkMediaForm');
    if (!form) return;
    form.hidden = !form.hidden;
    $('#networkToggleBtn')?.setAttribute('aria-expanded', String(!form.hidden));
  });
  $('#networkMediaForm')?.addEventListener('submit', (event) => {
    event.preventDefault();
    void addDirectUrl($('#networkUrlInput')?.value.trim() || '').then(() => { const input = $('#networkUrlInput'); if (input) input.value = ''; });
  });
  $('#playlistForm')?.addEventListener('submit', (event) => { event.preventDefault(); void createPlaylist($('#playlistNameInput')?.value || ''); });
  ['librarySearch', 'libraryFilter', 'librarySort', 'playlistFilter'].forEach((id) => $(`#${id}`)?.addEventListener('input', render));
  $('#continueOpenLibraryBtn')?.addEventListener('click', () => showScreen('library'));

  return { load, render, updateEntry, clearAll, openEntry, get entries() { return entries; }, get playlists() { return playlists; } };
}
