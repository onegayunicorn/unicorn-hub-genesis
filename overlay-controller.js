// Browser overlay lifecycle. System-wide Android persistence is provided only by
// the separate native wrapper after explicit user consent; this module never claims it.
import { OverlayRenderer } from './overlay-renderer.js';
import { ControllerMap } from './controller-map.js';
import { runBrowserChecks } from './verification/browser-checks.js';

const DISTORTION_MODES = [
  { value: 0.22, key: 'app.overlayBarrel' },
  { value: -0.16, key: 'app.overlayPincushion' },
  { value: 0, key: 'app.overlayNoDistortion' },
];

export function initOverlay({ t, toast }) {
  const $ = (selector) => document.querySelector(selector);
  const state = {
    active: false,
    renderer: null,
    raf: null,
    controller: null,
    controllerEnabled: false,
    stream: null,
    ipd: 64,
    distortionIndex: 0,
    yaw: 0,
    pitch: 0,
    panelTimer: null,
    drag: null,
    frames: 0,
    fpsAt: 0,
    returnFocus: null,
    previousOverflow: '',
    wakeLock: null,
    fullscreenRequested: false,
  };

  function setStatus(key, values) {
    const element = $('#overlayStatus');
    if (element) element.textContent = t(key, values);
  }

  function overlayStatus(key, values) {
    const element = $('#vrOverlayStatus');
    if (element) element.textContent = t(key, values);
  }

  function updateSettings() {
    const distortion = DISTORTION_MODES[state.distortionIndex];
    state.renderer?.setOptions({
      ipd: state.ipd,
      distortion: distortion.value,
      yaw: state.yaw,
      pitch: state.pitch,
    });
    const ipdText = t('app.overlayIpdValue', { value: state.ipd });
    const distortionText = t(distortion.key);
    const ipdButton = $('#vrIpdBtn');
    if (ipdButton) ipdButton.textContent = ipdText;
    const distortionButton = $('#vrDistortionBtn');
    if (distortionButton) distortionButton.textContent = distortionText;
    const ipdValue = $('#overlayIpdValue');
    if (ipdValue) ipdValue.textContent = `${state.ipd} mm`;
    const pageDistortionButton = $('#overlayDistortionBtn');
    if (pageDistortionButton) pageDistortionButton.textContent = distortionText;
    const controllerButton = $('#vrControllerBtn');
    if (controllerButton && !controllerButton.textContent) controllerButton.textContent = t('app.controllerOff');
  }

  function hidePanel() {
    clearTimeout(state.panelTimer);
    state.panelTimer = null;
    const panel = $('#vrTogglePanel');
    if (panel) {
      if (panel.contains(document.activeElement)) $('#vrPanelToggle')?.focus();
      panel.hidden = true;
    }
    $('#vrPanelToggle')?.setAttribute('aria-expanded', 'false');
  }

  function showPanel(autoHide = true) {
    const panel = $('#vrTogglePanel');
    if (!panel || !state.active) return;
    clearTimeout(state.panelTimer);
    panel.hidden = false;
    $('#vrPanelToggle')?.setAttribute('aria-expanded', 'true');
    if (autoHide) {
      state.panelTimer = setTimeout(() => {
        if (!$('#vrTogglePanel')?.contains(document.activeElement)) hidePanel();
      }, 3000);
    }
  }

  function togglePanel() {
    if ($('#vrTogglePanel')?.hidden) showPanel();
    else hidePanel();
  }

  function adjustIpd(direction) {
    state.ipd = Math.max(50, Math.min(80, state.ipd + direction));
    updateSettings();
    showPanel();
  }

  function cycleDistortion() {
    state.distortionIndex = (state.distortionIndex + 1) % DISTORTION_MODES.length;
    updateSettings();
    showPanel();
  }

  function updateCaptureUi() {
    const active = !!state.stream;
    const viewfinder = $('#captureViewfinder');
    if (viewfinder) viewfinder.hidden = !active;
    const empty = $('#captureEmpty');
    if (empty) empty.hidden = active;
    const stop = $('#captureStopBtn');
    if (stop) stop.hidden = !active;
    const start = $('#captureBtn');
    if (start) start.disabled = active;
    const snapshot = $('#snapshotBtn');
    if (snapshot) snapshot.disabled = !active;
    const vrSnapshot = $('#vrSnapshotBtn');
    if (vrSnapshot) vrSnapshot.disabled = !active;
    if (active) {
      const video = $('#capturePreview');
      const label = $('#captureResolution');
      if (label && video) label.textContent = `${video.videoWidth || 0} × ${video.videoHeight || 0}`;
      setStatus('app.captureActive');
    } else {
      setStatus('app.captureStopped');
    }
  }

  function attachStream() {
    for (const selector of ['#capturePreview', '#vrCaptureVideo']) {
      const video = $(selector);
      if (!video) continue;
      video.srcObject = state.stream;
      video.play().catch(() => { /* user can retry from the capture button */ });
    }
    state.renderer?.setCapture(state.stream ? $('#vrCaptureVideo') : null);
  }

  function stopCapture(notify = true) {
    if (state.stream) {
      for (const track of state.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
    }
    state.stream = null;
    for (const selector of ['#capturePreview', '#vrCaptureVideo']) {
      const video = $(selector);
      if (video) { video.pause(); video.srcObject = null; }
    }
    state.renderer?.setCapture(null);
    updateCaptureUi();
    if (notify) toast(t('app.captureStoppedToast'));
  }

  async function startCapture() {
    if (state.stream) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getDisplayMedia) {
      setStatus('app.captureUnsupported');
      toast(t('app.captureUnsupported'));
      return;
    }
    const button = $('#captureBtn');
    if (button) button.disabled = true;
    setStatus('app.captureWaiting');
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 60, max: 60 } },
        audio: false,
      });
      state.stream = stream;
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('No video track');
      track.addEventListener('ended', () => {
        stopCapture(false);
        toast(t('app.captureEnded'));
      }, { once: true });
      attachStream();
      const video = $('#capturePreview');
      if (video) {
        video.addEventListener('loadedmetadata', updateCaptureUi, { once: true });
      }
      updateCaptureUi();
      toast(t('app.captureStarted'));
    } catch {
      stopCapture(false);
      setStatus('app.captureDenied');
      toast(t('app.captureDenied'));
    } finally {
      if (button) button.disabled = !!state.stream;
    }
  }

  function snapshot() {
    const video = state.stream ? $('#vrCaptureVideo') : null;
    if (!video || !video.videoWidth || video.readyState < 2) {
      toast(t('app.snapshotUnavailable'));
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d')?.drawImage(video, 0, 0);
      canvas.toBlob((blob) => {
        if (!blob) { toast(t('app.snapshotFailed')); return; }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `sovereign-vr-${Date.now()}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        toast(t('app.snapshotSaved'));
      }, 'image/png');
    } catch { toast(t('app.snapshotFailed')); }
  }

  function controllerStatus(status) {
    const element = $('#vrControllerStatus');
    if (!element) return;
    const key = status === 'connected' ? 'app.controllerConnected'
      : status === 'disconnected' ? 'app.controllerDisconnected' : 'app.controllerUnavailable';
    element.textContent = t(key);
  }

  function setControllerEnabled(enabled) {
    if (enabled && typeof navigator.getGamepads !== 'function') {
      toast(t('app.controllerUnavailable'));
      return;
    }
    state.controllerEnabled = enabled;
    const button = $('#vrControllerBtn');
    if (button) {
      button.setAttribute('aria-pressed', String(enabled));
      button.classList.toggle('is-on', enabled);
      button.textContent = t(enabled ? 'app.controllerOn' : 'app.controllerOff');
    }
    if (!state.controller) return;
    if (enabled && state.active) state.controller.start();
    else { state.controller.stop(); controllerStatus('disconnected'); }
    showPanel();
  }

  function onOrientation(event) {
    if (!state.active || event.alpha == null) return;
    state.yaw = Math.max(-1, Math.min(1, ((event.alpha || 0) / 180) - 0.5));
    state.pitch = Math.max(-1, Math.min(1, (((event.beta || 0) - 45) / 90)));
  }

  function onPointerDown(event) {
    if (!state.active || event.target.closest('button')) return;
    state.drag = { x: event.clientX, y: event.clientY, id: event.pointerId };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    showPanel();
  }

  function onPointerMove(event) {
    if (!state.drag || state.drag.id !== event.pointerId) return;
    state.yaw = Math.max(-1, Math.min(1, state.yaw - (event.clientX - state.drag.x) * 0.004));
    state.pitch = Math.max(-1, Math.min(1, state.pitch - (event.clientY - state.drag.y) * 0.004));
    state.drag.x = event.clientX;
    state.drag.y = event.clientY;
  }

  function onPointerUp() { state.drag = null; }

  function renderLoop(time) {
    if (!state.active || !state.renderer) return;
    state.renderer.setOptions({ yaw: state.yaw, pitch: state.pitch });
    state.renderer.render(time);
    if (!state.fpsAt) state.fpsAt = time;
    state.frames++;
    if (time - state.fpsAt >= 1000) {
      const fps = Math.round((state.frames * 1000) / (time - state.fpsAt));
      const meter = $('#vrFps');
      if (meter) meter.textContent = t('app.overlayFps', { value: fps });
      state.frames = 0;
      state.fpsAt = time;
    }
    state.raf = requestAnimationFrame(renderLoop);
  }

  async function enter() {
    if (state.active) { showPanel(); return; }
    const overlay = $('#vrOverlay');
    if (!overlay || !$('#vrEyeLeft') || !$('#vrEyeRight')) {
      toast(t('app.overlayError'));
      return;
    }
    state.returnFocus = document.activeElement;
    try {
      state.renderer = new OverlayRenderer($('#vrEyeLeft'), $('#vrEyeRight'));
    } catch {
      state.renderer = null;
      setStatus('app.overlayWebglError');
      toast(t('app.overlayWebglError'));
      return;
    }
    state.active = true;
    try {
      state.wakeLock = await navigator.wakeLock?.request?.('screen') ?? null;
      state.wakeLock?.addEventListener('release', () => { state.wakeLock = null; }, { once: true });
    } catch { state.wakeLock = null; }
    state.previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    overlay.hidden = false;
    state.yaw = 0;
    state.pitch = 0;
    state.fpsAt = 0;
    state.frames = 0;
    updateSettings();
    attachStream();
    state.renderer.resize();
    state.controller = new ControllerMap({
      onToggle: togglePanel,
      onDistortion: cycleDistortion,
      onExit: () => exit(),
      onIpd: (direction) => adjustIpd(direction * 2),
      onStatus: controllerStatus,
    });
    if (state.controllerEnabled) state.controller.start();
    window.addEventListener('resize', resize);
    window.addEventListener('deviceorientation', onOrientation, { passive: true });
    const eyes = $('#vrEyes');
    eyes?.addEventListener('pointerdown', onPointerDown);
    eyes?.addEventListener('pointermove', onPointerMove);
    eyes?.addEventListener('pointerup', onPointerUp);
    eyes?.addEventListener('pointercancel', onPointerUp);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const permission = await DeviceOrientationEvent.requestPermission();
        if (permission !== 'granted') toast(t('app.orientationDenied'));
      }
    } catch { /* drag and controller remain available */ }
    state.fullscreenRequested = true;
    try { if (overlay.requestFullscreen) await overlay.requestFullscreen(); }
    catch { /* inline overlay remains fully usable in embedded browsers */ }
    finally { state.fullscreenRequested = false; }
    $('#vrExitBtn')?.focus();
    showPanel();
    overlayStatus('app.overlayBrowserActive');
    setStatus('app.overlayActive');
    state.raf = requestAnimationFrame(renderLoop);
  }

  function resize() { if (state.active) state.renderer?.resize(); }

  function onFullscreenChange() {
    if (state.active && state.fullscreenRequested && document.fullscreenElement == null) exit(false);
  }

  function onKeyDown(event) {
    if (!state.active) return;
    if (event.key === 'Escape') { event.preventDefault(); exit(); return; }
    if (event.key.toLowerCase() === 'b') { event.preventDefault(); togglePanel(); }
    if (event.key === 'Tab') {
      const focusable = Array.from($('#vrOverlay')?.querySelectorAll('button:not(:disabled)') || [])
        .filter((button) => !button.closest('[hidden]'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }

  function exit(notify = true) {
    if (!state.active) return;
    state.active = false;
    state.fullscreenRequested = false;
    try { state.wakeLock?.release?.(); }
    catch { /* wake lock was already released */ }
    state.wakeLock = null;
    if (state.raf != null) cancelAnimationFrame(state.raf);
    state.raf = null;
    state.controller?.stop();
    state.controller = null;
    hidePanel();
    window.removeEventListener('resize', resize);
    window.removeEventListener('deviceorientation', onOrientation);
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    const eyes = $('#vrEyes');
    eyes?.removeEventListener('pointerdown', onPointerDown);
    eyes?.removeEventListener('pointermove', onPointerMove);
    eyes?.removeEventListener('pointerup', onPointerUp);
    eyes?.removeEventListener('pointercancel', onPointerUp);
    stopCapture(false);
    const overlay = $('#vrOverlay');
    if (overlay) overlay.hidden = true;
    document.body.style.overflow = state.previousOverflow;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    state.renderer?.destroy();
    state.renderer = null;
    setStatus('app.overlayExited');
    if (notify) toast(t('app.overlayExitedToast'));
    try { window.AndroidInterface?.exitVR?.(); }
    catch { /* local cleanup has already completed */ }
    if (state.returnFocus instanceof HTMLElement) state.returnFocus.focus();
  }

  async function runChecks() {
    const list = $('#checkResults');
    const button = $('#browserChecksBtn');
    if (button) button.disabled = true;
    if (list) list.replaceChildren();
    setStatus('app.checksRunning');
    try {
      const results = await runBrowserChecks();
      for (const result of results) {
        const row = document.createElement('div');
        row.className = 'check-row';
        const name = document.createElement('span');
        name.textContent = t(`app.check_${result.key}`);
        const status = document.createElement('strong');
        status.className = `check-status ${result.status}`;
        status.textContent = t(`app.check_${result.status}`);
        row.append(name, status);
        list?.appendChild(row);
      }
      setStatus('app.checksComplete');
    } catch {
      setStatus('app.checksFailed');
      toast(t('app.checksFailed'));
    } finally {
      if (button) button.disabled = false;
    }
  }

  $('#overlayEnterBtn')?.addEventListener('click', enter);
  $('#vrExitBtn')?.addEventListener('click', () => exit());
  $('#vrPanelToggle')?.addEventListener('click', togglePanel);
  $('#vrIpdBtn')?.addEventListener('click', () => adjustIpd(state.ipd >= 80 ? -30 : 2));
  $('#overlayIpdDown')?.addEventListener('click', () => adjustIpd(-2));
  $('#overlayIpdUp')?.addEventListener('click', () => adjustIpd(2));
  $('#vrDistortionBtn')?.addEventListener('click', cycleDistortion);
  $('#overlayDistortionBtn')?.addEventListener('click', cycleDistortion);
  $('#vrControllerBtn')?.addEventListener('click', () => setControllerEnabled(!state.controllerEnabled));
  $('#captureBtn')?.addEventListener('click', startCapture);
  $('#captureStopBtn')?.addEventListener('click', () => stopCapture());
  $('#snapshotBtn')?.addEventListener('click', snapshot);
  $('#vrSnapshotBtn')?.addEventListener('click', snapshot);
  $('#browserChecksBtn')?.addEventListener('click', runChecks);
  $('#vrTogglePanel')?.addEventListener('pointerdown', () => showPanel());
  window.addEventListener('pagehide', () => { if (state.active) exit(false); else stopCapture(false); });

  updateSettings();
  updateCaptureUi();
  setStatus('app.overlayReady');

  return {
    setActive(active) {
      if (!active && state.active) exit(false);
    },
    enter,
    exit,
    get active() { return state.active; },
  };
}
