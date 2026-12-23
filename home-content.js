// Home screen content and launch cards. Content is data; DOM is built with
// safe text nodes except for the fixed SVG icon template below.

const ICON_PATHS = {
  headset: '<rect x="3" y="7" width="18" height="11" rx="5"/><circle cx="8" cy="12.5" r="1.5"/><circle cx="16" cy="12.5" r="1.5"/>',
  cardboard: '<path d="M4 7h16v10H4zM8 7V4m8 3V4M8 17v3m8-3v3"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>',
  window: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9h16M9 9v11"/>',
  desktop: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  game: '<path d="M7 8h10c3 0 4 3 4 6s-2 4-4 2l-2-2H9l-2 2c-2 2-4 1-4-2s1-6 4-6z"/><path d="M7 11v4m-2-2h4m6-1h.01m2 2h.01"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 8a5 5 0 0 0 1 10z"/>',
  overlay: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M12 4v16M7 9h2m6 0h2"/>',
};

const VR_TYPES = [
  { icon: 'headset', title: 'WebXR Immersive VR', desc: 'Native browser VR for Quest, Pico, Vive Focus and compatible desktop headsets.', tag: 'Headset', action: 'xr' },
  { icon: 'cardboard', title: 'Google Cardboard', desc: 'Your Sovereign cardboard cut-out + phone. Stereo viewer with gyro look-around.', tag: 'DIY', screen: 'cardboard' },
  { icon: 'video', titleKey: 'app.vrTypeLocalTitle', descKey: 'app.vrTypeLocalDesc', tagKey: 'app.vrTypeLocalTag', screen: 'library' },
  { icon: 'video', title: '360° Video', desc: 'Verified NASA 360° films. Drag to look in YouTube, or open the YouTube app for Cardboard mode.', tag: 'Video', screen: 'watch' },
  { icon: 'video', title: 'VR180', desc: 'Open a compatible VR180 YouTube video in the YouTube app; no VR180 files are bundled.', tag: 'Video', screen: 'watch' },
  { icon: 'window', title: 'Magic Window', desc: 'Phone-as-window stereo demo. Move your device or drag to peer around the scene.', tag: 'Phone', screen: 'cardboard', action: 'stereo' },
  { icon: 'window', title: 'WebAR — design reference', desc: 'AR integration is documented, not implemented. A production version needs model-viewer or Scene Viewer.', tag: 'Roadmap', screen: 'vrscreen' },
  { icon: 'desktop', title: 'Desktop 2D demo', desc: 'Canvas physics and stereo demos run in desktop browsers; this is not a Three.js scene.', tag: 'Desktop', screen: 'sandbox' },
  { icon: 'game', title: 'Imported Games', desc: 'Drop in an .html game or HTTPS URL. Review imports before playing; file imports are sandboxed.', tag: 'Play', screen: 'deploy' },
  { icon: 'cloud', title: 'Cloud Play VR — simulator', desc: 'A visual simulation of stream modes and latency. No remote GPU or WebRTC service is connected.', tag: 'Demo', screen: 'vrscreen' },
  { icon: 'overlay', titleKey: 'app.vrTypeOverlayTitle', descKey: 'app.vrTypeOverlayDesc', tagKey: 'app.vrTypeOverlayTag', screen: 'overlay' },
];

const LAYERS = [
  { num: 'Layer 1', title: 'Physical demo', sub: 'Canvas rigid bodies', desc: 'A lightweight 2D sandbox with gravity, drag, wind and collisions. Rapier and Three.js are not bundled.', code: 'body.velocity += gravity * dt;' },
  { num: 'Layer 2', title: 'Real device drivers', sub: 'Browser sensors', desc: 'Device orientation/motion, gamepad, battery, geolocation and Web Bluetooth stream only real samples. Unsupported sensors show an honest empty state.', code: 'steer = roll(screenAngle) − baseline' },
  { num: 'Layer 3', title: 'Direct steering', sub: 'Tilt → environment', desc: 'Calibrated steering drives wind, gravity and drag directly. No synthetic biometrics or placeholder sensor values.', code: 'wind = steer * 0.5' },
];

const PACKAGES = [
  { name: 'Three.js', desc: 'Recommended rendering library; not bundled in this demo.', ver: 'Reference' },
  { name: 'Babylon.js', desc: 'Full engine option with XR and physics; not bundled.', ver: 'Reference' },
  { name: 'A-Frame', desc: 'Component-based WebXR option; snippets are documentation only.', ver: 'Reference' },
  { name: 'PlayCanvas', desc: 'Engine and cloud editor option; not bundled.', ver: 'Reference' },
  { name: 'model-viewer', desc: 'Possible future AR path using a .glb model; not bundled.', ver: 'Roadmap' },
  { name: 'Rapier 3D', desc: 'Recommended WASM physics upgrade; current sandbox uses canvas math.', ver: 'Roadmap' },
  { name: 'React Three Fiber', desc: 'React XR option for a future full application; not bundled.', ver: 'Reference' },
  { name: 'Wonderland Engine', desc: 'Commercial WebXR engine option; licence review required.', ver: 'Reference' },
];

const QUICK_STEPS = [
  'Open Sandbox and tap Use my device motion to steer with real tilt.',
  'Open Cardboard and launch the drag/gyro stereo viewer.',
  'Open Watch to play a verified NASA 360° YouTube video.',
  'Open VR Screen to explore the cloud-play design reference.',
  'Open Deploy to install the PWA or connect GitHub.',
];

export function renderHome({ showScreen, tryWebXR, launchStereo, t }) {
  const grid = document.querySelector('#vrTypeGrid');
  if (grid) {
    grid.replaceChildren();
    for (const item of VR_TYPES) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'vr-card';
      const icon = document.createElement('span');
      icon.className = 'vr-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = `<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[item.icon] || ICON_PATHS.window}</svg>`;
      const title = document.createElement('h3');
      title.textContent = item.titleKey ? t(item.titleKey) : item.title;
      const desc = document.createElement('p');
      desc.textContent = item.descKey ? t(item.descKey) : item.desc;
      const tag = document.createElement('span');
      tag.className = 'vr-tag';
      tag.textContent = item.tagKey ? t(item.tagKey) : item.tag;
      card.append(icon, title, desc, tag);
      card.addEventListener('click', () => {
        if (item.action === 'xr') tryWebXR();
        else if (item.action === 'stereo') { showScreen(item.screen); setTimeout(launchStereo, 60); }
        else showScreen(item.screen);
      });
      grid.appendChild(card);
    }
  }

  const layers = document.querySelector('#layerFlow');
  if (layers) {
    layers.replaceChildren();
    for (const layer of LAYERS) {
      const card = document.createElement('article');
      card.className = 'layer-card';
      const label = document.createElement('span');
      label.className = 'layer-num';
      label.textContent = `${layer.num} · ${layer.sub}`;
      const title = document.createElement('h3');
      title.textContent = layer.title;
      const desc = document.createElement('p');
      desc.textContent = layer.desc;
      const code = document.createElement('code');
      code.textContent = layer.code;
      card.append(label, title, desc, code);
      layers.appendChild(card);
    }
  }

  const packages = document.querySelector('#packageList');
  if (packages) {
    packages.replaceChildren();
    for (const pkg of PACKAGES) {
      const row = document.createElement('div');
      row.className = 'pkg-row';
      for (const [className, value] of [['pkg-name', pkg.name], ['pkg-desc', pkg.desc], ['pkg-ver', pkg.ver]]) {
        const span = document.createElement('span');
        span.className = className;
        span.textContent = value;
        row.appendChild(span);
      }
      packages.appendChild(row);
    }
  }

  const steps = document.querySelector('#quickSteps');
  if (steps) {
    steps.replaceChildren();
    for (const text of QUICK_STEPS) {
      const li = document.createElement('li');
      li.textContent = text;
      steps.appendChild(li);
    }
    const overlayStep = document.createElement('li');
    overlayStep.textContent = t('app.quickStepOverlay');
    steps.appendChild(overlayStep);
  }
}
