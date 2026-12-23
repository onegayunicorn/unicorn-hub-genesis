// Sovereign VR Sandbox — Deploy screen feature
// GitHub token login + push files to repo + push live to GitHub Pages,
// hosting options, imported games, and PWA install.

export function initDeploy({ store, toast, t, esc }) {
  const $ = (sel) => document.querySelector(sel);

  async function loadJSON(key, fallback) {
    const raw = await store.get(key);
    if (raw == null) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
  }

  // ---------- deploy log ----------
  function logDeploy(msg) {
    const el = $('#deployLog');
    if (!el) return;
    const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
    el.textContent = el.textContent ? el.textContent + '\n' + line : line;
    el.scrollTop = el.scrollHeight;
  }

  // ---------- GitHub ----------
  // SECURITY: the token is NEVER persisted. It lives only in memory and in
  // the password field for this page session, and is wiped on refresh/close.
  const gh = { token: '', user: null, repo: 'onegayunicorn/unicorn-hub-genesis', branch: 'main' };

  function clearTokenEverywhere() {
    gh.token = '';
    gh.user = null;
    const input = $('#tokenInput');
    if (input) input.value = '';
    const btn = $('#disconnectBtn');
    if (btn) btn.hidden = true;
    // Purge any token saved by older versions of this app.
    try { store.remove('ghToken'); } catch { /* ignore */ }
    try { localStorage.removeItem('svr:ghToken'); } catch { /* ignore */ }
    try { sessionStorage.removeItem('ghToken'); } catch { /* ignore */ }
  }

  function setConnectedUI(login) {
    const status = $('#ghStatus');
    if (status) status.textContent = `${t('app.connectedAs')} @${login} · ${t('app.tokenNotSaved')}`;
    const btn = $('#disconnectBtn');
    if (btn) btn.hidden = false;
  }

  function disconnectGitHub() {
    clearTokenEverywhere();
    const status = $('#ghStatus');
    if (status) status.textContent = t('app.disconnected');
    logDeploy('Disconnected — token cleared from memory.');
    toast(t('app.disconnected'));
  }

  async function ghFetch(path, opts = {}) {
    const res = await fetch('https://api.github.com' + path, {
      ...opts,
      headers: {
        Authorization: `Bearer ${gh.token}`,
        Accept: 'application/vnd.github+json',
        ...(opts.headers || {}),
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`GitHub ${res.status}: ${body.slice(0, 180)}`);
    }
    return res.json();
  }

  async function connectGitHub() {
    const tokenInput = $('#tokenInput');
    const status = $('#ghStatus');
    gh.token = (tokenInput?.value || '').trim();
    gh.repo = ($('#repoInput')?.value || gh.repo).trim() || gh.repo;
    gh.branch = ($('#branchInput')?.value || gh.branch).trim() || gh.branch;
    if (!gh.token) { if (status) status.textContent = 'Paste a GitHub token first (repo scope).'; return; }
    try {
      const user = await ghFetch('/user');
      gh.user = user;
      // Token stays in memory only — never written to storage.
      setConnectedUI(user.login);
      logDeploy(`Connected as @${user.login} → ${gh.repo}@${gh.branch} (token kept in memory only)`);
      toast(`Connected as @${user.login}`);
    } catch (err) {
      clearTokenEverywhere();
      if (status) status.textContent = 'Connection failed: ' + err.message;
      logDeploy('Connect failed: ' + err.message);
    }
  }

  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  async function pushFileToRepo(path, content, message) {
    const [owner, repo] = gh.repo.split('/');
    let sha;
    try {
      const existing = await ghFetch(`/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(gh.branch)}`);
      sha = existing.sha;
    } catch { sha = undefined; }
    const body = { message, content: b64encode(content), branch: gh.branch };
    if (sha) body.sha = sha;
    await ghFetch(`/repos/${owner}/${repo}/contents/${path}`, { method: 'PUT', body: JSON.stringify(body) });
  }

  async function collectAppFiles() {
    const files = [
      { path: 'index.html', url: 'index.html' },
      { path: 'styles.css', url: 'styles.css' },
      { path: 'main.js', url: 'main.js' },
      { path: 'vr-engine.js', url: 'vr-engine.js' },
      { path: 'vr-screen.js', url: 'vr-screen.js' },
      { path: 'deploy.js', url: 'deploy.js' },
      { path: 'manifest.webmanifest', url: 'manifest.webmanifest' },
      { path: 'icon.svg', url: 'icon.svg' },
      { path: 'sw.js', url: 'sw.js' },
      { path: 'locales/en.json', url: 'locales/en.json' },
    ];
    const out = [];
    for (const f of files) {
      try {
        const res = await fetch(f.url);
        if (res.ok) out.push({ path: f.path, content: await res.text() });
      } catch { /* skip missing */ }
    }
    return out;
  }

  async function pushAppFiles() {
    if (!gh.token) { toast('Connect GitHub first.'); return; }
    logDeploy(`Pushing app files to ${gh.repo}@${gh.branch}…`);
    try {
      const files = await collectAppFiles();
      for (const f of files) {
        await pushFileToRepo(f.path, f.content, `Sovereign VR Sandbox: update ${f.path}`);
        logDeploy(`✓ ${f.path}`);
      }
      logDeploy('All files pushed.');
      toast('App files pushed to GitHub.');
    } catch (err) {
      logDeploy('Push failed: ' + err.message);
      toast('Push failed — see deploy log.');
    }
  }

  async function pushToPages() {
    if (!gh.token) { toast('Connect GitHub first.'); return; }
    const [owner, repo] = gh.repo.split('/');
    logDeploy(`Enabling GitHub Pages for ${gh.repo}…`);
    try {
      await pushAppFiles();
      try {
        await ghFetch(`/repos/${owner}/${repo}/pages`, {
          method: 'POST',
          body: JSON.stringify({ source: { branch: gh.branch, path: '/' } }),
        });
        logDeploy('GitHub Pages enabled.');
      } catch (e) {
        logDeploy('Pages endpoint: ' + e.message + ' (may already be enabled — check repo Settings → Pages)');
      }
      const url = `https://${owner}.github.io/${repo.split('/')[1]}/`;
      logDeploy(`Live URL: ${url}`);
      toast('Live on GitHub Pages: ' + url);
    } catch (err) {
      logDeploy('Pages push failed: ' + err.message);
    }
  }

  // ---------- hosting options ----------
  const HOSTING = [
    { name: 'GitHub Pages', desc: 'Free static hosting straight from this repo. One tap above.' },
    { name: 'Netlify Drop', desc: 'Drag the folder onto app.netlify.com/drop for an instant URL.' },
    { name: 'Vercel', desc: 'Import the repo at vercel.com — zero-config static deploys.' },
    { name: 'Cloudflare Pages', desc: 'Global edge hosting, connect the repo and deploy on push.' },
    { name: 'Docker (portal-stream)', desc: 'Full stack: docker-compose -f infrastructure/docker-compose.vr.yml up -d' },
  ];
  function renderHosting() {
    const wrap = $('#hostingGrid');
    if (!wrap) return;
    wrap.innerHTML = '';
    for (const h of HOSTING) {
      const chip = document.createElement('div');
      chip.className = 'host-chip';
      chip.innerHTML = `<h4>${esc(h.name)}</h4><p>${esc(h.desc)}</p>`;
      wrap.appendChild(chip);
    }
  }

  // ---------- imported games ----------
  let games = [];
  function renderGames() {
    const list = $('#gameList');
    if (!list) return;
    list.innerHTML = '';
    for (const g of games) {
      const row = document.createElement('div');
      row.className = 'game-row';
      const name = document.createElement('span');
      name.className = 'g-name';
      name.textContent = g.name;
      const kind = document.createElement('span');
      kind.className = 'g-kind';
      kind.textContent = g.kind === 'file' ? 'File' : 'URL';
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'btn btn-primary';
      play.style.minHeight = '40px';
      play.textContent = 'Play';
      play.addEventListener('click', () => openGame(g));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn';
      del.textContent = '✕';
      del.setAttribute('aria-label', 'Delete game');
      del.addEventListener('click', async () => {
        games = games.filter((x) => x.id !== g.id);
        await store.set('games', JSON.stringify(games));
        renderGames();
      });
      row.append(name, kind, play, del);
      list.appendChild(row);
    }
    const empty = $('#emptyGames');
    if (empty) empty.hidden = games.length > 0;
  }
  function openGame(g) {
    const overlay = $('#gameOverlay');
    const frame = $('#gameFrame');
    const title = $('#gameTitle');
    if (!overlay || !frame) return;
    if (title) title.textContent = g.name;
    if (g.kind === 'file') {
      const blob = new Blob([g.html], { type: 'text/html' });
      frame.src = URL.createObjectURL(blob);
    } else {
      frame.src = g.url;
    }
    overlay.hidden = false;
  }
  function closeGame() {
    const overlay = $('#gameOverlay');
    const frame = $('#gameFrame');
    if (frame) frame.src = 'about:blank';
    if (overlay) overlay.hidden = true;
  }

  // ---------- PWA ----------
  let deferredInstall = null;
  function bindPWA() {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstall = e;
      const status = $('#pwaStatus');
      if (status) status.textContent = 'Ready to install — tap Install app.';
    });
    const btn = $('#installBtn');
    btn?.addEventListener('click', async () => {
      const status = $('#pwaStatus');
      if (deferredInstall) {
        deferredInstall.prompt();
        const choice = await deferredInstall.userChoice.catch(() => null);
        if (status) status.textContent = choice?.outcome === 'accepted' ? 'Installing Sovereign VR Sandbox…' : 'Install dismissed — you can add it from your browser menu.';
        deferredInstall = null;
      } else if (status) {
        status.textContent = 'Use your browser menu → “Add to Home screen” / “Install app”.';
      }
    });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  // ---------- bind + load ----------
  $('#connectBtn')?.addEventListener('click', connectGitHub);
  $('#disconnectBtn')?.addEventListener('click', disconnectGitHub);
  // Wipe the token the moment the page is refreshed, navigated away, or closed.
  window.addEventListener('pagehide', clearTokenEverywhere);
  window.addEventListener('beforeunload', clearTokenEverywhere);
  $('#pushFilesBtn')?.addEventListener('click', pushAppFiles);
  $('#pushPagesBtn')?.addEventListener('click', pushToPages);
  $('#gameCloseBtn')?.addEventListener('click', closeGame);
  $('#addGameForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#gameUrlInput');
    const url = (input?.value || '').trim();
    if (!/^https?:\/\//i.test(url)) { toast('Enter a full https:// URL.'); return; }
    games.unshift({ id: 'g' + Date.now(), kind: 'url', url, name: new URL(url).hostname });
    await store.set('games', JSON.stringify(games));
    renderGames();
    if (input) input.value = '';
    toast('Game imported.');
  });
  $('#gameFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const html = await file.text();
      games.unshift({ id: 'g' + Date.now(), kind: 'file', name: file.name.replace(/\.html?$/i, ''), html });
      await store.set('games', JSON.stringify(games));
      renderGames();
      toast('Game imported: ' + file.name);
    } catch {
      toast('Could not read that file.');
    }
    e.target.value = '';
  });

  renderHosting();
  bindPWA();

  (async () => {
    games = await loadJSON('games', []);
    if (!Array.isArray(games)) games = [];
    renderGames();

    // Tokens are never restored on load. Purge any token an older version
    // saved, and start every refresh with an empty token field.
    clearTokenEverywhere();

    logDeploy(t('app.ready'));
  })();

  return { log: logDeploy };
}
