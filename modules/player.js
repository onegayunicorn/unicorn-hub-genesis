import { ProjectionRenderer } from './projection.js';
import { formatDuration, layoutMode, normalizeLayout } from './media-formats.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));

export function initPlayer({ t: fallbackT, toast, showScreen, profileStore, comfort, updateEntry }) {
  const $ = (selector) => document.querySelector(selector);
  const translate = (key, values) => {
    try { if (window.miniappI18n?.t) return window.miniappI18n.t(key, values) || key; }
    catch { /* use local catalog */ }
    return fallbackT(key, values);
  };
  const video = $('#workspaceVideo');
  const image = $('#workspaceImage');
  const canvas = $('#projectionCanvas');
  const stage = $('#playerStage');
  let activeEntry = null;
  let activeFile = null;
  let activeUrl = '';
  let renderer = null;
  let renderRaf = 0;
  let activeScreen = false;
  let rendererStatus = 'not-started';
  let lastSavedAt = 0;
  let subtitleUrl = '';
  let orientationActive = false;
  let orientationBase = null;
  let latestOrientation = null;
  let pointer = { down: false, x: 0, y: 0 };
  let previousButtons = [];
  let lastGamepadPoll = 0;
  let profile = profileStore.settings;

  const setStatus = (key) => { const node = $('#playerStatus'); if (node) node.textContent = key ? translate(key) : ''; };
  const duration = () => video && Number.isFinite(video.duration) ? video.duration : 0;
  const activeSource = () => activeEntry?.kind === 'image' ? image : video;

  function setLayoutBadge(layout, confidence = 'default') {
    const badge = $('#playerLayoutBadge');
    if (!badge) return;
    const item = layoutMode(layout);
    const key = confidence === 'manual' ? 'app.layoutManual' : 'app.layoutGuess';
    badge.textContent = `${translate(item.key)} · ${translate(key)}`;
  }

  function configureRenderer() {
    if (!canvas) return false;
    try {
      if (!renderer) renderer = new ProjectionRenderer(canvas);
      canvas.hidden = false;
      video?.classList.add('media-source-hidden');
      if (video) video.controls = false;
      if (image) image.hidden = true;
      rendererStatus = 'webgl';
      return true;
    } catch {
      rendererStatus = 'native-fallback';
      canvas.hidden = true;
      if (video) { video.classList.remove('media-source-hidden'); video.controls = true; }
      if (image && activeEntry?.kind === 'image') image.hidden = false;
      return false;
    }
  }

  function updatePlayButton() {
    const button = $('#playerPlayBtn');
    if (!button) return;
    const label = $('#playerPlayLabel');
    const playing = activeEntry?.kind === 'image' ? false : !!video && !video.paused && !video.ended;
    if (label) {
      label.removeAttribute('data-i18n');
      label.textContent = translate(playing ? 'app.playerPause' : 'app.playerPlay');
    }
    button.setAttribute('aria-pressed', String(playing));
    button.disabled = !activeEntry || activeEntry.kind !== 'video' || !video;
  }

  function updateProgressUi() {
    const total = duration();
    const time = video?.currentTime || 0;
    const seek = $('#seekSlider');
    const current = $('#currentTime');
    const totalNode = $('#totalTime');
    if (seek) {
      seek.value = total ? String(Math.round(time / total * 1000)) : '0';
      seek.disabled = !total;
      seek.setAttribute('aria-valuetext', `${formatDuration(time)} / ${formatDuration(total)}`);
    }
    if (current) current.textContent = formatDuration(time);
    if (totalNode) totalNode.textContent = formatDuration(total);
  }

  function setAudioTracks() {
    const select = $('#audioTrackSelect');
    const note = $('#audioTrackInfo');
    if (!select || !video) return;
    const tracks = video.audioTracks;
    select.replaceChildren();
    if (tracks && tracks.length) {
      tracks.forEach((track, index) => {
        const option = document.createElement('option');
        option.value = String(index);
        option.textContent = track.label || track.language || `${translate('app.audioTrack')} ${index + 1}`;
        option.selected = track.enabled;
        select.appendChild(option);
      });
      select.hidden = false;
      if (note) note.textContent = translate('app.audioTracksAvailable');
    } else {
      select.hidden = true;
      if (note) note.textContent = translate('app.audioTracksUnavailable');
    }
  }

  function updateProfileControls() {
    const split = $('#splitViewToggle');
    if (split) split.checked = profile.splitScreen;
    const swap = $('#swapEyesBtn');
    if (swap) {
      swap.setAttribute('aria-pressed', String(profile.swapEyes));
      swap.textContent = translate(profile.swapEyes ? 'app.swapEyesOn' : 'app.swapEyesOff');
    }
    const orientation = $('#orientationBtn');
    if (orientation) {
      const label = orientation.querySelector('span');
      orientation.setAttribute('aria-pressed', String(orientationActive));
      if (label) {
        label.removeAttribute('data-i18n');
        label.textContent = translate(orientationActive ? 'app.orientationOn' : 'app.orientationOff');
      } else {
        orientation.textContent = translate(orientationActive ? 'app.orientationOn' : 'app.orientationOff');
      }
    }
    const splitNote = $('#splitViewNote');
    if (splitNote) splitNote.textContent = translate(profile.splitScreen ? 'app.splitViewOn' : 'app.splitViewOff');
    comfort.apply(profile);
  }

  async function saveProfile(next) {
    try {
      profile = await profileStore.saveSettings(next);
      updateProfileControls();
      return true;
    } catch {
      toast(translate('app.settingsSaveError'));
      return false;
    }
  }

  function releaseSource() {
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); video.classList.remove('media-source-hidden'); video.controls = false; }
    if (image) { image.removeAttribute('src'); image.hidden = true; }
    if (activeUrl && activeUrl.startsWith('blob:')) URL.revokeObjectURL(activeUrl);
    activeUrl = '';
    activeFile = null;
    activeEntry = null;
    if (subtitleUrl) URL.revokeObjectURL(subtitleUrl);
    subtitleUrl = '';
    $('#playerActive')?.setAttribute('hidden', '');
    $('#playerEmpty')?.removeAttribute('hidden');
    if (canvas) canvas.hidden = true;
    if ($('#subtitleCaption')) $('#subtitleCaption').hidden = true;
    updatePlayButton();
    updateProgressUi();
  }

  async function open(entry, file) {
    if (!entry) return;
    if (activeUrl && activeUrl.startsWith('blob:')) URL.revokeObjectURL(activeUrl);
    activeUrl = '';
    activeEntry = { ...entry };
    activeFile = file || null;
    if (subtitleUrl) { URL.revokeObjectURL(subtitleUrl); subtitleUrl = ''; }
    const title = $('#activeMediaTitle');
    const meta = $('#activeMediaMeta');
    if (title) title.textContent = activeEntry.name || translate('app.unnamedMedia');
    if (meta) meta.textContent = activeEntry.source === 'url' ? translate('app.mediaNetworkNote') : translate('app.mediaLocalNote');
    const detectedLayout = normalizeLayout(activeEntry.layout || 'flat');
    const layout = profile.staticCinema && detectedLayout === 'flat' ? 'cinema' : detectedLayout;
    const select = $('#mediaLayout');
    if (select) select.value = layout;
    setLayoutBadge(layout, activeEntry.confidence);
    if ($('#playerEmpty')) $('#playerEmpty').hidden = true;
    if ($('#playerActive')) $('#playerActive').hidden = false;
    showScreen('player');
    try {
      activeUrl = activeEntry.source === 'url' ? activeEntry.url : URL.createObjectURL(file);
      if (activeEntry.kind === 'image') {
        if (video) { video.pause(); video.removeAttribute('src'); video.load(); video.hidden = true; }
        if (image) { image.hidden = false; image.src = activeUrl; }
        rendererStatus = 'image';
      } else {
        if (image) { image.removeAttribute('src'); image.hidden = true; }
        if (video) {
          video.hidden = false;
          if (activeEntry.source === 'url') video.crossOrigin = 'anonymous';
          else video.removeAttribute('crossorigin');
          video.src = activeUrl;
          video.preload = 'metadata';
          video.load();
        }
      }
      if (!configureRenderer() && activeEntry.kind === 'video') setStatus('app.webglFallback');
      else setStatus('app.mediaReady');
      updateProfileControls();
      updateAudioTracksSoon();
      updateProgressUi();
      updatePlayButton();
      if (activeEntry.kind === 'video' && activeEntry.progress > 0 && activeEntry.progress < 0.95) {
        video.addEventListener('loadedmetadata', () => { if (duration()) video.currentTime = duration() * activeEntry.progress; }, { once: true });
      }
      if (activeScreen && !renderRaf) renderFrameRequest();
    } catch {
      rendererStatus = 'source-error';
      setStatus('app.mediaOpenError');
    }
  }

  function updateAudioTracksSoon() {
    setTimeout(setAudioTracks, 350);
    setTimeout(setAudioTracks, 1500);
  }

  function makeRenderOptions() {
    return {
      layout: normalizeLayout($('#mediaLayout')?.value || activeEntry?.layout || 'flat'),
      splitScreen: profile.splitScreen,
      swapEyes: profile.swapEyes,
      fov: profile.fov,
      lensWarp: profile.lensWarp,
      eyeSeparation: profile.eyeSeparation,
      brightness: profile.brightness,
      verticalOffset: profile.verticalOffset,
      horizontalOffset: profile.horizontalOffset,
      recenterOffset: profile.recenterOffset,
    };
  }

  function updateCaptions() {
    const caption = $('#subtitleCaption');
    if (!caption) return;
    const cue = video?.textTracks?.[0]?.activeCues?.[0];
    const text = cue && typeof cue.text === 'string' ? cue.text : '';
    caption.textContent = text;
    caption.hidden = !text;
  }

  function pollGamepad(now) {
    if (!profile.gamepadControls || now - lastGamepadPoll < 60 || !navigator.getGamepads) return;
    lastGamepadPoll = now;
    let pad = null;
    try { pad = Array.from(navigator.getGamepads() || []).find(Boolean); } catch { pad = null; }
    if (!pad) { previousButtons = []; return; }
    const pressed = Array.from(pad.buttons || []).map((button) => !!button?.pressed);
    const edge = (index) => !!pressed[index] && !previousButtons[index];
    if (edge(0) && activeEntry?.kind === 'video') togglePlayback();
    if (edge(1)) recenter();
    if (edge(14) && video) video.currentTime = Math.max(0, video.currentTime - 10);
    if (edge(15) && video) video.currentTime = Math.min(duration(), video.currentTime + 10);
    previousButtons = pressed;
  }

  function renderFrame(now = performance.now()) {
    renderRaf = 0;
    if (!activeScreen || !activeEntry) return;
    const virtualScreenScale = clamp((Number(profile.screenScale) || 1) * (1.2 / (Number(profile.screenDistance) || 1.2)), 0.65, 1.35);
    [canvas, video, image].forEach((surface) => { if (surface) surface.style.transform = `scale(${virtualScreenScale})`; });
    const source = activeSource();
    if (renderer && source) {
      const rendered = renderer.render(source, makeRenderOptions());
      if (!rendered && renderer.lastError) {
        rendererStatus = 'native-fallback';
        renderer.dispose();
        renderer = null;
        canvas.hidden = true;
        if (activeEntry.kind === 'video') { video.classList.remove('media-source-hidden'); video.controls = true; }
        else if (image) image.hidden = false;
        setStatus(activeEntry.source === 'url' ? 'app.remoteProjectionFallback' : 'app.webglFallback');
      }
    }
    pollGamepad(now);
    updateCaptions();
    renderFrameId();
  }

  function renderFrameId() {
    if (activeScreen) renderFrameRequest();
  }
  function renderFrameRequest() { renderRaf = requestAnimationFrame((time) => renderFrame(time)); }

  async function togglePlayback() {
    if (!video || !activeEntry || activeEntry.kind !== 'video') return;
    if (video.paused || video.ended) {
      try {
        await video.play();
        comfort.startSession(profile.reminderMinutes);
      } catch {
        setStatus('app.playbackError');
      }
    } else video.pause();
  }

  function recenter() {
    orientationBase = latestOrientation ? { ...latestOrientation } : null;
    renderer?.setPose(0, 0);
    toast(translate('app.recentered'));
  }

  function handleOrientation(event) {
    if (!orientationActive || !activeScreen || event.alpha == null || event.beta == null) return;
    latestOrientation = { alpha: event.alpha, beta: event.beta, gamma: Number(event.gamma) || 0 };
    if (!orientationBase) orientationBase = { ...latestOrientation };
    const yaw = -((latestOrientation.alpha - orientationBase.alpha) * Math.PI) / 180;
    const tilt = (latestOrientation.beta - orientationBase.beta) * Math.PI / 180;
    const pitch = profile.lyingMode ? -((latestOrientation.gamma - orientationBase.gamma) * Math.PI) / 180 : tilt;
    renderer?.setPose(yaw, pitch);
  }

  async function toggleOrientation() {
    if (orientationActive) {
      orientationActive = false;
      window.removeEventListener('deviceorientation', handleOrientation);
      updateProfileControls();
      return;
    }
    if (!profile.deviceOrientation) {
      const enabled = await saveProfile({ ...profile, deviceOrientation: true });
      if (!enabled) return;
    }
    try {
      if (typeof DeviceOrientationEvent === 'undefined') throw new Error('unavailable');
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        const permission = await DeviceOrientationEvent.requestPermission();
        if (permission !== 'granted') throw new Error('denied');
      }
      orientationActive = true;
      orientationBase = null;
      window.addEventListener('deviceorientation', handleOrientation, { passive: true });
      updateProfileControls();
      toast(translate('app.orientationStarted'));
    } catch { toast(translate('app.orientationDenied')); }
  }

  async function toggleSplit() {
    const checkbox = $('#splitViewToggle');
    if (!checkbox) return;
    if (checkbox.checked && !profile.splitScreen) {
      const approved = await comfort.requestVrEntry();
      if (!approved) { checkbox.checked = false; return; }
    }
    await saveProfile({ ...profile, splitScreen: checkbox.checked });
  }

  async function setLayout(value) {
    if (!activeEntry) return;
    const layout = normalizeLayout(value);
    activeEntry.layout = layout;
    activeEntry.confidence = 'manual';
    setLayoutBadge(layout, 'manual');
    await updateEntry(activeEntry.id, { layout, confidence: 'manual' });
  }

  async function loadSubtitle(file) {
    if (!file || file.size > 1024 * 1024 || !activeEntry || activeEntry.kind !== 'video') { toast(translate('app.subtitleInvalid')); return; }
    try {
      let text = await file.text();
      if (/\.srt$/i.test(file.name)) {
        text = text.replace(/^\s*\d+\s*$/gm, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
        text = `WEBVTT\n\n${text}`;
      }
      if (!/^WEBVTT/m.test(text)) { toast(translate('app.subtitleInvalid')); return; }
      if (subtitleUrl) URL.revokeObjectURL(subtitleUrl);
      subtitleUrl = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
      video.querySelectorAll('track').forEach((track) => track.remove());
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.label = file.name.slice(0, 80);
      track.srclang = 'und';
      track.src = subtitleUrl;
      track.default = true;
      video.appendChild(track);
      track.addEventListener('load', () => { if (video.textTracks[0]) video.textTracks[0].mode = 'hidden'; });
      toast(translate('app.subtitleLoaded'));
    } catch { toast(translate('app.subtitleInvalid')); }
  }

  function seekBy(seconds) {
    if (!video || !duration()) return;
    video.currentTime = clamp(video.currentTime + seconds, 0, duration());
  }

  video?.addEventListener('loadedmetadata', () => {
    updateProgressUi();
    setAudioTracks();
    if (activeEntry && duration()) void updateEntry(activeEntry.id, { duration: duration() });
  });
  video?.addEventListener('timeupdate', () => {
    updateProgressUi();
    if (!activeEntry || !duration()) return;
    const now = Date.now();
    if (now - lastSavedAt > 5000) {
      lastSavedAt = now;
      void updateEntry(activeEntry.id, { progress: Math.min(0.99, video.currentTime / duration()), lastOpened: now });
    }
  });
  video?.addEventListener('play', updatePlayButton);
  video?.addEventListener('pause', () => { updatePlayButton(); comfort.stopSession(); });
  video?.addEventListener('ended', () => { updatePlayButton(); if (activeEntry) void updateEntry(activeEntry.id, { progress: 0.99 }); });
  video?.addEventListener('error', () => {
    if (activeEntry?.source === 'url' && video.crossOrigin === 'anonymous' && activeUrl) {
      if (renderer) renderer.dispose();
      renderer = null;
      rendererStatus = 'native-fallback';
      if (canvas) canvas.hidden = true;
      video.classList.remove('media-source-hidden');
      video.controls = true;
      video.removeAttribute('crossorigin');
      video.src = activeUrl;
      video.load();
      setStatus('app.remoteProjectionFallback');
      return;
    }
    setStatus('app.mediaOpenError');
  });
  $('#playerPlayBtn')?.addEventListener('click', togglePlayback);
  $('#skipBackBtn')?.addEventListener('click', () => seekBy(-10));
  $('#skipForwardBtn')?.addEventListener('click', () => seekBy(10));
  $('#seekSlider')?.addEventListener('input', (event) => { if (duration()) video.currentTime = duration() * Number(event.currentTarget.value) / 1000; });
  $('#playbackSpeed')?.addEventListener('change', (event) => { if (video) video.playbackRate = clamp(event.currentTarget.value, 0.5, 2); });
  $('#playerVolume')?.addEventListener('input', (event) => { if (video) video.volume = clamp(event.currentTarget.value, 0, 1); });
  $('#mediaLayout')?.addEventListener('change', (event) => void setLayout(event.currentTarget.value));
  $('#splitViewToggle')?.addEventListener('change', () => void toggleSplit());
  $('#swapEyesBtn')?.addEventListener('click', () => void saveProfile({ ...profile, swapEyes: !profile.swapEyes }));
  $('#recenterBtn')?.addEventListener('click', recenter);
  $('#orientationBtn')?.addEventListener('click', toggleOrientation);
  $('#playerFullscreenBtn')?.addEventListener('click', () => {
    if (!stage?.requestFullscreen) { toast(translate('app.fullscreenUnavailable')); return; }
    stage.requestFullscreen().catch(() => toast(translate('app.fullscreenUnavailable')));
  });
  $('#subtitleBtn')?.addEventListener('click', () => $('#subtitleFileInput')?.click());
  $('#subtitleFileInput')?.addEventListener('change', (event) => { void loadSubtitle(event.currentTarget.files?.[0]); event.currentTarget.value = ''; });
  $('#audioTrackSelect')?.addEventListener('change', (event) => {
    const tracks = video?.audioTracks;
    if (!tracks) return;
    for (let index = 0; index < tracks.length; index++) tracks[index].enabled = index === Number(event.currentTarget.value);
  });
  $('#playerCloseBtn')?.addEventListener('click', () => { releaseSource(); showScreen('library'); });

  canvas?.addEventListener('pointerdown', (event) => {
    pointer = { down: true, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas?.addEventListener('pointermove', (event) => {
    if (!pointer.down || !renderer) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    renderer.setPose(renderer.yaw - dx * 0.004, renderer.pitch - dy * 0.004);
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  });
  const stopPointer = () => { pointer.down = false; };
  canvas?.addEventListener('pointerup', stopPointer);
  canvas?.addEventListener('pointercancel', stopPointer);
  document.addEventListener('keydown', (event) => {
    if (!activeScreen || /input|select|textarea/i.test(event.target?.tagName || '')) return;
    if (event.code === 'Space') { event.preventDefault(); togglePlayback(); }
    if (event.key === 'ArrowLeft') seekBy(-10);
    if (event.key === 'ArrowRight') seekBy(10);
    if (event.key.toLowerCase() === 'r') recenter();
  });
  window.addEventListener('pagehide', () => {
    activeScreen = false;
    video?.pause();
    comfort.stopSession();
    if (renderRaf) cancelAnimationFrame(renderRaf);
    renderRaf = 0;
    if (renderer) renderer.dispose();
    renderer = null;
  });

  return {
    open,
    setActive(screen) {
      activeScreen = screen === 'player';
      if (activeScreen) {
        configureRenderer();
        if (!renderRaf) renderFrameRequest();
      } else {
        video?.pause();
        comfort.stopSession();
        orientationActive = false;
        window.removeEventListener('deviceorientation', handleOrientation);
        updateProfileControls();
        if (renderRaf) cancelAnimationFrame(renderRaf);
        renderRaf = 0;
      }
    },
    setProfile(next) { profile = next; updateProfileControls(); },
    clear() { releaseSource(); },
    getDiagnostics() { return { mode: $('#mediaLayout')?.value || 'none', renderer: rendererStatus, playing: !!video && !video.paused }; },
  };
}
