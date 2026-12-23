const $ = (selector) => document.querySelector(selector);

const CAPABILITIES = [
  { label: 'app.capWebXr', available: () => !!navigator.xr },
  { label: 'app.capBluetooth', available: () => !!navigator.bluetooth },
  { label: 'app.capMotion', available: () => 'DeviceOrientationEvent' in window || 'DeviceMotionEvent' in window },
  { label: 'app.capWebGpu', available: () => !!navigator.gpu },
  { label: 'app.capWasm', available: () => typeof WebAssembly !== 'undefined' },
  { label: 'app.capPwa', available: () => 'serviceWorker' in navigator },
];

/** Render local capabilities and own the optional Sandbox BLE connection.
 * Uses the shared BluetoothDriver so reads + notifications stream into the
 * Sandbox sensor panel. No data is fabricated. */
export function initSandboxHardware({ t, toast, onSample } = {}) {
  const translate = typeof t === 'function' ? t : (key) => key;
  const capList = $('#capList');
  const button = $('#bleBtn');
  const buttonLabel = $('#bleBtnLabel');
  const status = $('#bleStatus');
  let driver = null;
  let busy = false;
  let screenActive = false;
  let attempt = 0;

  const renderCapabilities = () => {
    if (!capList) return;
    capList.replaceChildren();
    for (const capability of CAPABILITIES) {
      let available = false;
      try { available = !!capability.available(); } catch { available = false; }
      const row = document.createElement('div');
      row.className = 'cap-row';
      const label = document.createElement('span');
      label.textContent = translate(capability.label);
      const badge = document.createElement('span');
      badge.className = `cap-badge ${available ? 'ok' : 'no'}`;
      badge.textContent = translate(available ? 'app.available' : 'app.notAvailable');
      row.append(label, badge);
      capList.appendChild(row);
    }
  };

  const renderButton = () => {
    const connected = !!driver?.connected;
    if (button) {
      button.disabled = busy;
      button.setAttribute('aria-pressed', String(connected));
      button.setAttribute('aria-busy', String(busy));
    }
    if (buttonLabel) {
      buttonLabel.removeAttribute('data-i18n');
      buttonLabel.textContent = translate(connected ? 'app.bleDisconnect' : 'app.bleConnect');
    }
  };

  const setStatus = (key) => {
    if (status) status.textContent = translate(key);
  };

  const disconnect = (announce = true) => {
    const wasConnected = !!driver?.connected;
    driver?.disconnect();
    renderButton();
    if (announce && wasConnected) setStatus('app.bleDisconnected');
  };

  const connectOrDisconnect = async () => {
    if (busy || !screenActive) return;
    if (driver?.connected) {
      disconnect(true);
      return;
    }
    if (!navigator.bluetooth) {
      setStatus('app.bleUnavailable');
      return;
    }

    busy = true;
    const operation = ++attempt;
    renderButton();
    setStatus('app.bleConnecting');
    const { BluetoothDriver } = await import('./device-sensors.js');
    driver = new BluetoothDriver({
      onSample: (sample) => onSample?.(sample),
      onStatus: (state, info) => {
        if (operation !== attempt) return;
        if (state === 'connected') {
          const name = info?.device || translate('app.bleDevice');
          const streamed = info?.streamed ?? 0;
          if (status) status.textContent = `${translate('app.bleConnected')} ${name}. ${streamed > 0 ? translate('app.bleStreaming') : translate('app.bleNoStream')}`;
          renderButton();
          toast?.(translate('app.bleConnectedToast'));
        } else if (state === 'disconnected') {
          renderButton();
          setStatus('app.bleDisconnected');
        } else if (state === 'cancelled') {
          setStatus('app.bleCancelled');
        } else if (state === 'unavailable') {
          setStatus('app.bleUnavailable');
        } else if (state === 'failed') {
          setStatus('app.bleConnectionFailed');
        }
      },
    });
    try {
      const ok = await driver.connect();
      if (operation !== attempt || !screenActive || document.hidden) return;
      if (!ok) return;
      renderButton();
    } catch (error) {
      if (operation === attempt && screenActive) {
        setStatus(error?.name === 'NotFoundError' ? 'app.bleCancelled' : 'app.bleConnectionFailed');
      }
    } finally {
      if (operation === attempt) {
        busy = false;
        renderButton();
      }
    }
  };

  const onVisibilityChange = () => {
    if (!document.hidden) return;
    attempt += 1;
    busy = false;
    disconnect(true);
  };
  const onPageHide = () => {
    attempt += 1;
    busy = false;
    disconnect(true);
  };

  renderCapabilities();
  renderButton();
  button?.addEventListener('click', connectOrDisconnect);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);

  return {
    onScreenChange(screenId) {
      screenActive = screenId === 'sandbox';
      if (!screenActive) {
        attempt += 1;
        busy = false;
        disconnect(true);
      }
      renderButton();
    },
    refresh: renderCapabilities,
    destroy() {
      attempt += 1;
      busy = false;
      button?.removeEventListener('click', connectOrDisconnect);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      disconnect(false);
    },
  };
}
