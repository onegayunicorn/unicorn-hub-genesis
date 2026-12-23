// YouTube 360/VR180 watch feature. Seed IDs were checked against YouTube
// oEmbed during the audit; custom IDs are validated before creating an iframe.

const SEED_VIDEOS = [
  { id: 'hFjzFSidX3s', title: 'NASA VR: Cassini’s Grand Finale (360°)', channel: 'NASA JPL' },
  { id: 'wE-aQO9XD1g', title: 'Perseverance Rover’s First 360 View of Mars', channel: 'NASA JPL' },
  { id: '5jq9b4FrWCg', title: 'Mastcam-Z View of Van Zyl Overlook (360° + audio)', channel: 'NASA JPL' },
  { id: '1-goEmM0c4Q', title: 'Orion Nebula — 360 Video', channel: 'NASA Video' },
  { id: 'Em4OFLjMux0', title: 'Between Two Supermassive Black Holes (360°)', channel: 'NASA Goddard' },
  { id: 'dGEIsnBRWGs', title: 'NASA Simulation: Flight Around a Black Hole', channel: 'NASA Goddard' },
  { id: 'NJzDNgs7Db8', title: 'Curiosity Mars Rover Explores Teal Ridge (360°)', channel: 'NASA JPL' },
];
const VALID_ID = /^[A-Za-z0-9_-]{11}$/;

function extractYouTubeId(value) {
  const input = String(value || '').trim();
  if (VALID_ID.test(input)) return input;
  try {
    const url = new URL(input);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') return VALID_ID.test(url.pathname.slice(1)) ? url.pathname.slice(1) : null;
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      const id = url.searchParams.get('v') || url.pathname.match(/^\/(?:embed|shorts|live)\/([^/?]+)/)?.[1];
      return id && VALID_ID.test(id) ? id : null;
    }
  } catch { /* invalid URL */ }
  return null;
}

export function initWatch({ store, toast, t }) {
  const $ = (selector) => document.querySelector(selector);
  let customVideos = [];
  let currentVideoId = null;

  function closePlayer() {
    const frame = $('#ytFrame');
    if (frame) frame.src = 'about:blank';
    const card = $('#playerCard');
    if (card) card.hidden = true;
    currentVideoId = null;
  }

  function playVideo(id) {
    if (!VALID_ID.test(id)) { toast(t('app.invalidVideo')); return; }
    currentVideoId = id;
    const card = $('#playerCard');
    const frame = $('#ytFrame');
    if (!card || !frame) return;
    frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0`;
    card.hidden = false;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderVideoCard(video, isCustom) {
    if (!VALID_ID.test(video.id)) return null;
    const card = document.createElement('article');
    card.className = 'video-card';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'video-thumb';
    button.setAttribute('aria-label', `${t('app.playVideo')}: ${video.title}`);
    const image = document.createElement('img');
    image.src = `https://i.ytimg.com/vi/${encodeURIComponent(video.id)}/hqdefault.jpg`;
    image.alt = '';
    image.loading = 'lazy';
    image.addEventListener('error', () => { image.hidden = true; });
    const play = document.createElement('span');
    play.className = 'play-badge';
    play.setAttribute('aria-hidden', 'true');
    play.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="m8 5 11 7-11 7z" fill="currentColor"/></svg>';
    button.append(image, play);
    button.addEventListener('click', () => playVideo(video.id));
    const meta = document.createElement('div');
    meta.className = 'video-meta';
    const title = document.createElement('h4');
    title.textContent = video.title;
    const channel = document.createElement('p');
    channel.textContent = video.channel || 'YouTube';
    meta.append(title, channel);
    card.append(button, meta);
    if (isCustom) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'video-del';
      remove.textContent = t('app.removeVideo');
      remove.setAttribute('aria-label', `${t('app.removeVideo')}: ${video.title}`);
      remove.addEventListener('click', async () => {
        customVideos = customVideos.filter((item) => item.id !== video.id);
        if (currentVideoId === video.id) closePlayer();
        const saved = await store.set('customVideos', JSON.stringify(customVideos));
        if (saved === false) toast(t('app.saveFailed'));
        renderCustomVideos();
      });
      card.appendChild(remove);
    }
    return card;
  }

  function renderGrid(selector, videos, isCustom) {
    const grid = $(selector);
    if (!grid) return;
    grid.replaceChildren();
    for (const video of videos) {
      const card = renderVideoCard(video, isCustom);
      if (card) grid.appendChild(card);
    }
  }

  function renderCustomVideos() {
    renderGrid('#customVideoGrid', customVideos, true);
    const empty = $('#emptyVideos');
    if (empty) empty.hidden = customVideos.length > 0;
  }

  async function load() {
    const saved = await store.get('customVideos');
    if (saved != null) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          customVideos = parsed.filter((video) => video && VALID_ID.test(video.id)).slice(0, 30).map((video) => ({
            id: video.id,
            title: String(video.title || t('app.customVideoTitle')).slice(0, 120),
            channel: 'YouTube',
          }));
        }
      } catch { customVideos = []; }
    }
    renderCustomVideos();
  }

  renderGrid('#videoGrid', SEED_VIDEOS, false);
  $('#ytCloseBtn')?.addEventListener('click', closePlayer);
  $('#ytOpenBtn')?.addEventListener('click', () => {
    if (currentVideoId) window.open(`https://www.youtube.com/watch?v=${encodeURIComponent(currentVideoId)}`, '_blank', 'noopener,noreferrer');
  });
  $('#addVideoForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#videoInput');
    const id = extractYouTubeId(input?.value);
    if (!id) { toast(t('app.invalidVideo')); return; }
    if (customVideos.some((video) => video.id === id)) { toast(t('app.duplicateVideo')); return; }
    customVideos.unshift({ id, title: t('app.customVideoTitle'), channel: 'YouTube' });
    customVideos = customVideos.slice(0, 30);
    const saved = await store.set('customVideos', JSON.stringify(customVideos));
    if (saved === false) toast(t('app.saveFailed'));
    renderCustomVideos();
    if (input) input.value = '';
    toast(t('app.videoAdded'));
  });

  load();
  return { closePlayer };
}
