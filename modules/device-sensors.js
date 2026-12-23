// Real browser sensor drivers for the Sandbox.
//
// Every reading comes from a Web API that is actually present on the device:
//   - Gamepad API (navigator.getGamepads + gamepadconnected events)
//   - Web Bluetooth GATT (service discovery, reads, notifications)
//   - Battery Status API (navigator.getBattery)
//   - Geolocation API (navigator.geolocation.watchPosition)
//   - Vibration API (navigator.vibrate)
//   - Capability probes (WebXR, WebGPU, WebAssembly, service worker, ...)
// Tilt/orientation steering lives in modules/sandbox-motion.js
// (SteeringController), which owns DeviceOrientationEvent /
// DeviceMotionEvent, iOS permission, and keyboard fallback.
//
// Nothing here is synthesized: when the browser cannot provide a signal the
// driver reports "unavailable" and the UI shows an honest empty state.
// Drivers are permission-gated where required and always release their
// listeners, watches, and timers when stopped.

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function capability(name, available) {
  return { name, available: !!available };
}

/** Probe real browser capabilities without claiming unsupported features. */
export function probeCapabilities() {
  const secure = typeof window === 'undefined' ? false : !!window.isSecureContext;
  const hasOrientation = typeof window !== 'undefined' && typeof window.DeviceOrientationEvent === 'function';
  const hasMotion = typeof window !== 'undefined' && typeof window.DeviceMotionEvent === 'function';
  const hasGamepad = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
  const hasBluetooth = typeof navigator !== 'undefined' && !!navigator.bluetooth;
  const hasGeolocation = typeof navigator !== 'undefined' && !!navigator.geolocation;
  const hasBattery = typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function';
  const hasXr = typeof navigator !== 'undefined' && !!navigator.xr;
  const hasGpu = typeof navigator !== 'undefined' && !!navigator.gpu;
  const hasWasm = typeof WebAssembly !== 'undefined' && typeof WebAssembly.compile === 'function';
  const hasServiceWorker = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  const hasCapture = secure && !!navigator.mediaDevices?.getDisplayMedia;
  const hasWakeLock = secure && 'wakeLock' in navigator;
  const hasVibration = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
  return [
    capability('deviceOrientation', hasOrientation),
    capability('deviceMotion', hasMotion),
    capability('gamepad', hasGamepad),
    capability('bluetooth', hasBluetooth),
    capability('geolocation', hasGeolocation),
    capability('battery', hasBattery),
    capability('webxr', hasXr),
    capability('webgpu', hasGpu),
    capability('webassembly', hasWasm),
    capability('serviceWorker', hasServiceWorker),
    capability('screenCapture', hasCapture),
    capability('wakeLock', hasWakeLock),
    capability('vibration', hasVibration),
  ];
}

/** Ask the browser whether an immersive-vr session could start. */
export async function probeWebXR() {
  try {
    if (!navigator.xr || typeof navigator.xr.isSessionSupported !== 'function') return false;
    return !!(await navigator.xr.isSessionSupported('immersive-vr'));
  } catch {
    return false;
  }
}

/**
 * Real gamepad driver. Polls navigator.getGamepads() on an interval while
 * running and reports the first connected pad plus its axes and buttons.
 */
export class GamepadDriver {
  constructor({ onSample, onStatus } = {}) {
    this._onSample = typeof onSample === 'function' ? onSample : null;
    this._onStatus = typeof onStatus === 'function' ? onStatus : null;
    this._running = false;
    this._timer = 0;
    this._last = null;
    this._handleConnected = (event) => this._onStatus?.('connected', event.gamepad?.id || '');
    this._handleDisconnected = () => this._onStatus?.('disconnected', '');
  }

  get running() { return this._running; }
  get lastSample() { return this._last; }

  start(pollMs = 100) {
    if (this._running) return true;
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      this._onStatus?.('unavailable', '');
      return false;
    }
    this._running = true;
    window.addEventListener('gamepadconnected', this._handleConnected);
    window.addEventListener('gamepaddisconnected', this._handleDisconnected);
    this._poll();
    this._timer = window.setInterval(() => this._poll(), Math.max(50, pollMs));
    this._onStatus?.('polling', '');
    return true;
  }

  stop() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('gamepadconnected', this._handleConnected);
      window.removeEventListener('gamepaddisconnected', this._handleDisconnected);
    }
    if (this._timer) window.clearInterval(this._timer);
    this._timer = 0;
    this._running = false;
    this._last = null;
  }

  _poll() {
    let pads = [];
    try { pads = Array.from(navigator.getGamepads() || []); } catch { pads = []; }
    const pad = pads.find((entry) => entry && entry.connected);
    if (!pad) {
      this._last = null;
      return;
    }
    const axes = Array.from(pad.axes || []).map((value) => finite(value) ?? 0);
    const buttons = Array.from(pad.buttons || []).map((button) => !!button?.pressed);
    const sample = {
      id: pad.id || '',
      index: pad.index,
      axes,
      buttons,
      steering: axes.length ? clamp(axes[0] || 0, -1, 1) : 0,
      timestamp: Date.now(),
    };
    this._last = sample;
    this._onSample?.(sample);
  }
}

/** Decode a BLE characteristic value into bytes plus best-effort text/number. */
export function decodeBleValue(view) {
  const bytes = Array.from(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  let text = null;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(view);
    if (/^[\x20-\x7E\r\n\t]+$/.test(decoded)) text = decoded;
  } catch { text = null; }
  let number = null;
  if (view.byteLength === 1) number = view.getUint8(0);
  else if (view.byteLength === 2) number = view.getUint16(0, true);
  else if (view.byteLength === 4) number = view.getUint32(0, true);
  return { bytes, text, number };
}

/**
 * Real Web Bluetooth driver. Connects to a user-selected device, opens GATT,
 * discovers services, reads the standard Battery Service when present, and
 * starts notifications on readable characteristics so live values stream in.
 * No data is fabricated: devices without readable characteristics report that.
 */
export class BluetoothDriver {
  constructor({ onSample, onStatus } = {}) {
    this._onSample = typeof onSample === 'function' ? onSample : null;
    this._onStatus = typeof onStatus === 'function' ? onStatus : null;
    this._device = null;
    this._server = null;
    this._characteristics = [];
    this._disconnectHandler = null;
    this._busy = false;
  }

  get connected() { return !!this._server?.connected; }
  get deviceName() { return this._device?.name || ''; }

  async connect() {
    if (this._busy) return false;
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      this._onStatus?.('unavailable');
      return false;
    }
    this._busy = true;
    this._onStatus?.('connecting');
    try {
      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: ['battery_service', 'device_information', 'generic_access'],
      });
      if (!device.gatt) throw new Error('GATT unavailable');
      const server = await device.gatt.connect();
      if (!server.connected) throw new Error('GATT connection did not open');
      this._device = device;
      this._server = server;
      this._disconnectHandler = () => {
        this._device = null;
        this._server = null;
        this._characteristics = [];
        this._onStatus?.('disconnected');
      };
      device.addEventListener('gattserverdisconnected', this._disconnectHandler, { once: true });

      const services = await server.getPrimaryServices().catch(() => []);
      let battery = null;
      let streamed = 0;
      for (const service of services) {
        const characteristics = await service.getCharacteristics().catch(() => []);
        for (const characteristic of characteristics) {
          const props = characteristic.properties || {};
          if (!props.read && !props.notify && !props.indicate) continue;
          this._characteristics.push(characteristic);
          characteristic.addEventListener('characteristicvaluechanged', (event) => {
            const decoded = decodeBleValue(event.target.value);
            this._onSample?.({
              type: 'ble',
              service: service.uuid,
              characteristic: characteristic.uuid,
              device: device.name || '',
              ...decoded,
              timestamp: Date.now(),
            });
          });
          if (props.read) {
            try {
              const value = await characteristic.readValue();
              const decoded = decodeBleValue(value);
              if (service.uuid === 'battery_service' && decoded.number !== null) battery = decoded.number;
              this._onSample?.({
                type: 'ble',
                service: service.uuid,
                characteristic: characteristic.uuid,
                device: device.name || '',
                ...decoded,
                timestamp: Date.now(),
              });
            } catch { /* unreadable characteristic; notifications may still work */ }
          }
          if (props.notify || props.indicate) {
            try {
              await characteristic.startNotifications();
              streamed += 1;
            } catch { /* device refused notifications */ }
          }
        }
      }
      this._onStatus?.('connected', {
        device: device.name || '',
        battery,
        services: services.length,
        streamed,
      });
      return true;
    } catch (error) {
      this._onStatus?.(error?.name === 'NotFoundError' ? 'cancelled' : 'failed');
      return false;
    } finally {
      this._busy = false;
    }
  }

  disconnect() {
    const device = this._device;
    this._device = null;
    this._server = null;
    this._characteristics = [];
    if (device && this._disconnectHandler) {
      device.removeEventListener('gattserverdisconnected', this._disconnectHandler);
    }
    this._disconnectHandler = null;
    try { if (device?.gatt?.connected) device.gatt.disconnect(); } catch { /* system releases it */ }
    if (device) this._onStatus?.('disconnected');
  }
}

/**
 * Real Battery Status API driver. Reports level and charging state from
 * navigator.getBattery() and keeps them updated via change events.
 */
export class BatteryDriver {
  constructor({ onSample, onStatus } = {}) {
    this._onSample = typeof onSample === 'function' ? onSample : null;
    this._onStatus = typeof onStatus === 'function' ? onStatus : null;
    this._battery = null;
    this._running = false;
    this._handleChange = () => this._emit();
  }

  get running() { return this._running; }

  async start() {
    if (this._running) return true;
    if (typeof navigator === 'undefined' || typeof navigator.getBattery !== 'function') {
      this._onStatus?.('unavailable');
      return false;
    }
    try {
      this._battery = await navigator.getBattery();
    } catch {
      this._onStatus?.('failed');
      return false;
    }
    this._running = true;
    this._battery.addEventListener('levelchange', this._handleChange);
    this._battery.addEventListener('chargingchange', this._handleChange);
    this._emit();
    this._onStatus?.('active');
    return true;
  }

  stop() {
    if (this._battery) {
      this._battery.removeEventListener('levelchange', this._handleChange);
      this._battery.removeEventListener('chargingchange', this._handleChange);
    }
    this._battery = null;
    this._running = false;
  }

  _emit() {
    if (!this._battery) return;
    this._onSample?.({
      type: 'battery',
      level: Math.round(this._battery.level * 100),
      charging: !!this._battery.charging,
      timestamp: Date.now(),
    });
  }
}

/**
 * Real Geolocation driver. Watches the device position and reports
 * latitude, longitude, accuracy, altitude, speed, and heading.
 */
export class GeolocationDriver {
  constructor({ onSample, onStatus } = {}) {
    this._onSample = typeof onSample === 'function' ? onSample : null;
    this._onStatus = typeof onStatus === 'function' ? onStatus : null;
    this._watchId = null;
    this._running = false;
  }

  get running() { return this._running; }

  start() {
    if (this._running) return true;
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      this._onStatus?.('unavailable');
      return false;
    }
    this._running = true;
    this._onStatus?.('watching');
    this._watchId = navigator.geolocation.watchPosition(
      (position) => {
        const { latitude, longitude, accuracy, altitude, speed, heading } = position.coords;
        this._onSample?.({
          type: 'geolocation',
          latitude,
          longitude,
          accuracy,
          altitude,
          speed,
          heading,
          timestamp: position.timestamp || Date.now(),
        });
      },
      (error) => {
        this._onStatus?.(error?.code === error?.PERMISSION_DENIED ? 'denied' : 'failed');
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
    );
    return true;
  }

  stop() {
    if (this._watchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(this._watchId);
    }
    this._watchId = null;
    this._running = false;
  }
}

/** Trigger the device's vibration actuator when the browser exposes it. */
export function vibrate(pattern = 120) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      return navigator.vibrate(pattern);
    }
  } catch { /* unsupported */ }
  return false;
}
