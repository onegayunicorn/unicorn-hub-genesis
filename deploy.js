// Deploy screen: memory-only GitHub token, static-file publishing, PWA install,
// hosting references and bounded, sandboxed game imports.

const APP_FILES = [
  'index.html', 'styles.css', 'main.js', 'steering-controller.js', 'vr-engine.js', 'vr-screen.js',
  'deploy.js', 'webxr-viewer.js', 'home-content.js', 'watch.js', 'i18n.js', 'worlds.js', 'bootstrap.js', 'babylon.js', 'unity.js',
  'manifest.webmanifest', 'icon.svg', 'sw.js', 'locales/en.json',
  'overlay-controller.js', 'overlay-renderer.js', 'controller-map.js',
  'modules/media-formats.js', 'modules/projection.js', 'modules/headset-profile.js',
  'modules/comfort.js', 'modules/scene-registry.js', 'modules/library.js',
  'modules/player.js', 'modules/sandbox-motion.js', 'modules/sandbox-hardware.js', 'modules/device-sensors.js', 'modules/settings.js', 'modules/local-workspace.js', 'modules/game-portal.js', 'modules/smart-ring.js',
  'verification/browser-checks.js', 'verification/adb-verify.sh', 'verification/README.md',
  'android/README.md', 'android/settings.gradle', 'android/build.gradle', 'android/gradle.properties',
  'android/gradle/wrapper/gradle-wrapper.properties', 'android/app/build.gradle', 'android/app/proguard-rules.pro',
  'android/app/src/main/AndroidManifest.xml',
  'android/app/src/main/java/com/onegayunicorn/vroverlay/MainActivity.kt',
  'android/app/src/main/java/com/onegayunicorn/vroverlay/VrOverlayService.kt',
  'android/app/src/main/res/values/strings.xml', 'android/app/src/main/res/layout/activity_main.xml',
  'android/app/src/main/res/layout/overlay_layout.xml', 'android/app/src/main/res/drawable/ic_vr.xml',
];
const MAX_GAME_FILE_CHARS = 256 * 1024;
const MAX_GAMES = 12;

function validRepo(value) {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) && !value.includes('..');
}

function validBranch(value) {
  return /^[A-Za-z0-9._/-]{1,100}$/.test(value) && !value.startsWith('/') && !value.endsWith('/') && !value.includes('..') && !value.includes('//');
}

function validGameUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048 ? url : null;
  } catch { return null; }
}

export function initDeploy({ store, toast, t }) {
  const $ = (selector) => document.querySelector(selector);
  const gh = { token: '', user: null };
  let games = [];
  let deferredInstall = null;
  let gameObjectUrl = null;
  let busy = false;

  function logDeploy(message) {
    const element = $('#deployLog');
    if (!element) return;
    const line = `[${new Date().toLocaleTimeString()}] ${message}`;
    element.textContent = element.textContent ? element.textContent + '\n' + line : line;
    element.scrollTop = element.scrollHeight;
  }

  function clearTokenEverywhere() {
    gh.token = '';
    gh.user = null;
    const input = $('#tokenInput');
    if (input) input.value = '';
    const button = $('#disconnectBtn');
    if (button) button.hidden = true;
    // Best-effort purge of values written by older versions. Never read them.
    void store.remove('ghToken');
    try { localStorage.removeItem('svr:ghToken'); } catch { /* ignore */ }
    try { sessionStorage.removeItem('ghToken'); } catch { /* ignore */ }
    try { sessionStorage.removeItem('svr:ghToken'); } catch { /* ignore */ }
  }

  function repoBranch() {
    const repo = ($('#repoInput')?.value || '').trim();
    const branch = ($('#branchInput')?.value || '').trim();
    if (!validRepo(repo)) throw new Error(t('app.invalidRepo'));
    if (!validBranch(branch)) throw new Error(t('app.invalidBranch'));
    return { repo, branch, owner: repo.split('/')[0], name: repo.split('/')[1] };
  }

  function setStatus(message) {
    const status = $('#ghStatus');
    if (status) status.textContent = message;
  }

  function disconnectGitHub() {
    clearTokenEverywhere();
    setStatus(t('app.disconnected'));
    const link = $('#pagesLink');
    if (link) link.hidden = true;
    logDeploy(t('app.disconnected'));
    toast(t('app.disconnected'));
  }

  async function ghFetch(path, options = {}) {
    if (!gh.token) throw new Error(t('app.connectFirst'));
    let response;
    try {
      response = await fetch('https://api.github.com' + path, {
        ...options,
        headers: {
          Authorization: `Bearer ${gh.token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {}),
        },
      });
    } catch { throw new Error(t('app.networkError')); }
    if (!response.ok) {
      let message = '';
      try {
        const body = await response.json();
        message = typeof body.message === 'string' ? body.message : '';
      } catch { /* no JSON error body */ }
      const error = new Error(`GitHub ${response.status}${message ? ': ' + message.slice(0, 160) : ''}`);
      error.status = response.status;
      throw error;
    }
    if (response.status === 204) return null;
    return response.json();
  }

  async function connectGitHub() {
    const button = $('#connectBtn');
    if (busy) return;
    const token = ($('#tokenInput')?.value || '').trim();
    if (!token) { setStatus(t('app.tokenRequired')); return; }
    let target;
    try { target = repoBranch(); } catch (error) { setStatus(error.message); return; }
    busy = true;
    if (button) button.disabled = true;
    gh.token = token;
    setStatus(t('app.connecting'));
    try {
      const user = await ghFetch('/user');
      if (!user || typeof user.login !== 'string') throw new Error(t('app.connectionFailed'));
      gh.user = user;
      const disconnect = $('#disconnectBtn');
      if (disconnect) disconnect.hidden = false;
      setStatus(`${t('app.connectedAs')} @${user.login} · ${t('app.tokenNotSaved')}`);
      logDeploy(`${t('app.connectedAs')} @${user.login} → ${target.repo}@${target.branch}`);
      toast(`${t('app.connectedAs')} @${user.login}`);
    } catch (error) {
      clearTokenEverywhere();
      setStatus(`${t('app.connectionFailed')} ${error.message}`);
      logDeploy(`${t('app.connectionFailed')} ${error.message}`);
    } finally {
      busy = false;
      if (button) button.disabled = false;
    }
  }

  function base64Encode(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    const chunk = 0x8000;
    for (let index = 0; index < bytes.length; index += chunk) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
  }

  async function pushFile(target, path, content) {
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const base = `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.name)}/contents/${encodedPath}`;
    let sha;
    try {
      const existing = await ghFetch(`${base}?ref=${encodeURIComponent(target.branch)}`);
      if (!existing || Array.isArray(existing) || typeof existing.sha !== 'string') throw new Error(t('app.invalidRepoResponse'));
      sha = existing.sha;
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    const body = { message: `Sovereign VR Sandbox: update ${path}`, content: base64Encode(content), branch: target.branch };
    if (sha) body.sha = sha;
    await ghFetch(base, { method: 'PUT', body: JSON.stringify(body) });
  }

  async function collectAppFiles() {
    const files = [];
    for (const path of APP_FILES) {
      let response;
      try { response = await fetch(path, { cache: 'no-store' }); }
      catch { throw new Error(`${t('app.fileFetchFailed')} ${path}`); }
      if (!response.ok) throw new Error(`${t('app.fileFetchFailed')} ${path} (${response.status})`);
      files.push({ path, content: await response.text() });
    }
    return files;
  }

  async function pushAppFiles() {
    if (!gh.token || !gh.user) throw new Error(t('app.connectFirst'));
    const target = repoBranch();
    await ghFetch(`/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.name)}/branches/${encodeURIComponent(target.branch)}`);
    setStatus(t('app.collectingFiles'));
    const files = await collectAppFiles();
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      setStatus(`${t('app.pushingFile')} ${index + 1}/${files.length}: ${file.path}`);
      await pushFile(target, file.path, file.content);
      logDeploy(`✓ ${file.path}`);
    }
    logDeploy(t('app.allFilesPushed'));
    setStatus(t('app.allFilesPushed'));
    toast(t('app.allFilesPushed'));
    return target;
  }

  function showPagesLink(target) {
    const link = $('#pagesLink');
    if (!link) return;
    link.href = `https://${target.owner}.github.io/${target.name}/`;
    link.textContent = t('app.openPages');
    link.hidden = false;
  }

  async function pushToPages() {
    if (!gh.token || !gh.user) { toast(t('app.connectFirst')); return; }
    const target = repoBranch();
    await pushAppFiles();
    setStatus(t('app.enablingPages'));
    const base = `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.name)}/pages`;
    try {
      await ghFetch(base, {
        method: 'POST',
        body: JSON.stringify({ source: { branch: target.branch, path: '/' } }),
      });
    } catch (error) {
      // A 409 commonly means Pages already exists. Verify with GET rather
      // than treating every permission/server error as success.
      if (error.status !== 409) throw error;
      await ghFetch(base);
    }
    showPagesLink(target);
    logDeploy(`${t('app.pagesQueued')} ${target.owner}.github.io/${target.name}/`);
    setStatus(t('app.pagesQueued'));
    toast(t('app.pagesQueued'));
  }

  async function runBusy(button, task) {
    if (busy) return;
    busy = true;
    if (button) button.disabled = true;
    try { await task(); }
    catch (error) {
      logDeploy(`${t('app.pushFailed')} ${error.message}`);
      setStatus(`${t('app.pushFailed')} ${error.message}`);
      toast(t('app.pushFailedToast'));
    } finally {
      busy = false;
      if (button) button.disabled = false;
    }
  }

  function renderHosting() {
    const wrap = $('#hostingGrid');
    if (!wrap) return;
    wrap.replaceChildren();
    for (let index = 1; index <= 5; index++) {
      const chip = document.createElement('article');
      chip.className = 'host-chip';
      const title = document.createElement('h4');
      title.textContent = t(`app.hosting${index}Name`);
      const description = document.createElement('p');
      description.textContent = t(`app.hosting${index}Desc`);
      chip.append(title, description);
      wrap.appendChild(chip);
    }
  }

  function cleanStoredGames(value) {
    if (!Array.isArray(value)) return [];
    return value.slice(0, MAX_GAMES).filter((game) => {
      if (!game || typeof game.id !== 'string' || typeof game.name !== 'string') return false;
      if (game.kind === 'file') return typeof game.html === 'string' && game.html.length <= MAX_GAME_FILE_CHARS;
      return game.kind === 'url' && !!validGameUrl(game.url);
    }).map((game) => ({
      id: game.id.slice(0, 80),
      kind: game.kind,
      name: game.name.slice(0, 120),
      ...(game.kind === 'file' ? { html: game.html } : { url: game.url }),
    }));
  }

  async function saveGames(next) {
    const saved = await store.set('games', JSON.stringify(next));
    if (!saved) { toast(t('app.saveFailed')); return false; }
    games = next;
    renderGames();
    return true;
  }

  function renderGames() {
    const list = $('#gameList');
    if (!list) return;
    list.replaceChildren();
    for (const game of games) {
      const row = document.createElement('div');
      row.className = 'game-row';
      const name = document.createElement('span');
      name.className = 'g-name';
      name.textContent = game.name;
      const kind = document.createElement('span');
      kind.className = 'g-kind';
      kind.textContent = game.kind === 'file' ? t('app.gameFile') : t('app.gameUrl');
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'btn btn-primary';
      play.textContent = t('app.playGame');
      play.addEventListener('click', () => openGame(game));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-ghost';
      remove.textContent = t('app.removeGame');
      remove.setAttribute('aria-label', `${t('app.removeGame')}: ${game.name}`);
      remove.addEventListener('click', () => {
        if (game.kind === 'url' && $('#gameFrame')?.src === game.url) closeGame();
        void saveGames(games.filter((item) => item.id !== game.id));
      });
      row.append(name, kind, play, remove);
      list.appendChild(row);
    }
    const empty = $('#emptyGames');
    if (empty) empty.hidden = games.length > 0;
  }

  function openGame(game) {
    const overlay = $('#gameOverlay');
    const frame = $('#gameFrame');
    const title = $('#gameTitle');
    const open = $('#gameOpenBtn');
    if (!overlay || !frame) return;
    closeGame();
    if (title) title.textContent = game.name;
    if (game.kind === 'file' && typeof game.html === 'string' && game.html.length <= MAX_GAME_FILE_CHARS) {
      frame.srcdoc = game.html;
      if (open) open.hidden = true;
    } else {
      const url = validGameUrl(game.url);
      if (!url) { toast(t('app.invalidGameUrl')); return; }
      frame.src = url.href;
      if (open) {
        open.hidden = false;
        open.onclick = () => window.open(url.href, '_blank', 'noopener,noreferrer');
      }
    }
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    $('#gameCloseBtn')?.focus();
  }

  function closeGame() {
    const overlay = $('#gameOverlay');
    const frame = $('#gameFrame');
    if (frame) { frame.src = 'about:blank'; frame.srcdoc = ''; }
    if (gameObjectUrl) { URL.revokeObjectURL(gameObjectUrl); gameObjectUrl = null; }
    if (overlay) overlay.hidden = true;
    document.body.style.overflow = '';
  }

  function bindPWA() {
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredInstall = event;
      const status = $('#pwaStatus');
      if (status) status.textContent = t('app.installReady');
    });
    $('#installBtn')?.addEventListener('click', async () => {
      const status = $('#pwaStatus');
      if (!deferredInstall) { if (status) status.textContent = t('app.installManual'); return; }
      const promptEvent = deferredInstall;
      deferredInstall = null;
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (status) status.textContent = choice.outcome === 'accepted' ? t('app.installing') : t('app.installDismissed');
      } catch { if (status) status.textContent = t('app.installManual'); }
    });
    window.addEventListener('appinstalled', () => {
      deferredInstall = null;
      const status = $('#pwaStatus');
      if (status) status.textContent = t('app.installed');
    });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').then(() => {
        const status = $('#pwaStatus');
        if (status && !status.textContent) status.textContent = t('app.offlineReady');
      }).catch(() => {
        const status = $('#pwaStatus');
        if (status) status.textContent = t('app.offlineUnavailable');
      });
    }
  }

  $('#connectBtn')?.addEventListener('click', connectGitHub);
  $('#disconnectBtn')?.addEventListener('click', disconnectGitHub);
  $('#pushFilesBtn')?.addEventListener('click', (event) => void runBusy(event.currentTarget, pushAppFiles));
  $('#pushPagesBtn')?.addEventListener('click', (event) => void runBusy(event.currentTarget, pushToPages));
  $('#gameCloseBtn')?.addEventListener('click', closeGame);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#gameOverlay')?.hidden) closeGame();
  });
  window.addEventListener('pagehide', clearTokenEverywhere);
  window.addEventListener('beforeunload', clearTokenEverywhere);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) { clearTokenEverywhere(); setStatus(t('app.disconnected')); }
  });
  $('#addGameForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#gameUrlInput');
    const url = validGameUrl((input?.value || '').trim());
    if (!url) { toast(t('app.invalidGameUrl')); return; }
    if (games.length >= MAX_GAMES) { toast(t('app.gameLimit')); return; }
    if (games.some((game) => game.kind === 'url' && game.url === url.href)) { toast(t('app.duplicateGame')); return; }
    const next = [{ id: 'g' + Date.now(), kind: 'url', url: url.href, name: url.hostname }, ...games];
    if (await saveGames(next)) { if (input) input.value = ''; toast(t('app.gameImported')); }
  });
  $('#gameFileInput')?.addEventListener('change', async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (!/\.html?$/i.test(file.name) || file.size > MAX_GAME_FILE_CHARS) throw new Error(t('app.gameFileInvalid'));
      if (games.length >= MAX_GAMES) throw new Error(t('app.gameLimit'));
      const html = await file.text();
      if (html.length > MAX_GAME_FILE_CHARS) throw new Error(t('app.gameFileInvalid'));
      const next = [{ id: 'g' + Date.now(), kind: 'file', name: file.name.replace(/\.html?$/i, '').slice(0, 120), html }, ...games];
      if (await saveGames(next)) toast(t('app.gameImported'));
    } catch (error) { toast(error.message || t('app.gameFileInvalid')); }
    input.value = '';
  });

  renderHosting();
  bindPWA();
  clearTokenEverywhere();
  void store.get('games').then((raw) => {
    if (raw == null) return;
    try { games = cleanStoredGames(JSON.parse(raw)); }
    catch { games = []; }
    renderGames();
  }).catch(() => { games = []; renderGames(); });
  renderGames();
  logDeploy(t('app.ready'));

  window.__openPortalGame = openGame;
  return { log: logDeploy, closeGame, openGame };
}
