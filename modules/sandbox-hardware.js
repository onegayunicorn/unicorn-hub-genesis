const $ = (selector) => document.querySelector(selector);

const CAPABILITIES = [
  { label: 'app.capWebXr', available: () => !!navigator.xr },
  { label: 'app.capBluetooth', available: () => !!navigator.bluetooth },
  { label: 'app.capMotion', available: () => 'DeviceOrientationEvent' in window || 'DeviceMotionEvent' in window },
  { label: 'app.capWebGpu', available: () => !!navigator.gpu },
  { label: 'app.capWasm', available: () => typeof WebAssembly !== 'undefined' },
  { label: 'app.capPwa', available: () => 'serviceWorker' in navigator },
];

/** Render local capabilities and own the optional Sandbox BLE connection. */
export function initSandboxHardware({ t, toast } = {}) {
  const translate = typeof t === 'function' ? t : (key) => key;
  const capList = $('#capList');
  const button = $('#bleBtn');
  const buttonLabel = $('#bleBtnLabel');
  const status = $('#bleStatus');
  let device = null;
  let disconnectHandler = null;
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
    const connected = !!device?.gatt?.connected;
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
    const current = device;
    device = null;
    if (current && disconnectHandler) current.removeEventListener('gattserverdisconnected', disconnectHandler);
    disconnectHandler = null;
    try { if (current?.gatt?.connected) current.gatt.disconnect(); } catch { /* system will release the connection */ }
    renderButton();
    if (announce && current) setStatus('app.bleDisconnected');
  };

  const connectOrDisconnect = async () => {
    if (busy || !screenActive) return;
    if (device?.gatt?.connected) {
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
    try {
      const selected = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: ['battery_service'],
      });
      if (operation !== attempt || !screenActive || document.hidden) return;
      if (!selected.gatt) throw new Error('GATT unavailable');
      const server = await selected.gatt.connect();
      if (operation !== attempt || !screenActive || document.hidden) {
        if (server.connected) selected.gatt.disconnect();
        return;
      }
      if (!server.connected) throw new Error('GATT connection did not open');
      device = selected;
      disconnectHandler = () => {
        if (device !== selected) return;
        device = null;
        disconnectHandler = null;
        renderButton();
        setStatus('app.bleDisconnected');
      };
      selected.addEventListener('gattserverdisconnected', disconnectHandler, { once: true });
      if (status) status.textContent = `${translate('app.bleConnected')} ${selected.name || translate('app.bleDevice')}. ${translate('app.bleNoStream')}`;
      renderButton();
      toast?.(translate('app.bleConnectedToast'));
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
