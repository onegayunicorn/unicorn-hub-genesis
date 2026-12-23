// Real Web Bluetooth smart ring driver. Parses gesture commands and int16 IMU
// frames from a user-selected BLE ring. Nothing is synthesized when offline.

const GESTURES = new Set([
  'pinch', 'swipe_left', 'swipe_right', 'swipe_up', 'swipe_down',
  'tap', 'fist', 'open', 'rotate_left', 'rotate_right', 'up', 'down', 'neutral',
]);

const RING_SERVICE_UUIDS = [
  0x180f, // Battery Service (often used by BLE rings for notifications)
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART
  '0000fff0-0000-1000-8000-00805f9b34fb', // Common custom ring service
];

function decodeText(value) {
  try { return new TextDecoder().decode(value).trim(); }
  catch { return ''; }
}

function parseImu(value) {
  if (value.byteLength < 6 || value.byteLength > 12 || value.byteLength % 2 !== 0) return null;
  const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
  const ax = view.getInt16(0, true) / 1000;
  const ay = view.getInt16(2, true) / 1000;
  const az = view.getInt16(4, true) / 1000;
  if (![ax, ay, az].every(Number.isFinite)) return null;
  return { ax, ay, az };
}

export function parseRingPacket(data) {
  const text = typeof data === 'string' ? data.trim() : decodeText(data);
  if (text) {
    const lower = text.toLowerCase().replace(/[\s-]+/g, '_');
    if (GESTURES.has(lower)) return { gesture: lower, source: 'command' };
    try {
      const json = JSON.parse(text);
      if (json && typeof json === 'object') {
        const gesture = typeof json.gesture === 'string' ? json.gesture.toLowerCase().replace(/[\s-]+/g, '_') : '';
        const ax = Number(json.ax ?? json.accel?.[0]);
        const ay = Number(json.ay ?? json.accel?.[1]);
        const az = Number(json.az ?? json.accel?.[2]);
        const hasImu = [ax, ay, az].every(Number.isFinite);
        if (GESTURES.has(gesture) || hasImu) {
          return { ...(GESTURES.has(gesture) ? { gesture } : {}), ...(hasImu ? { ax, ay, az } : {}), source: 'json' };
        }
      }
    } catch { /* plain command or binary frame */ }
    return null;
  }
  if (data instanceof DataView) return parseImu(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  if (data instanceof ArrayBuffer) return parseImu(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) return parseImu(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return null;
}

export function classifyImu({ ax, ay, az }, baseline = { ax: 0, ay: 0, az: 0 }, threshold = 0.35) {
  const dx = ax - baseline.ax;
  const dy = ay - baseline.ay;
  const dz = az - baseline.az;
  const magnitude = Math.hypot(dx, dy, dz);
  if (magnitude < threshold) return { gesture: 'neutral', magnitude };
  if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > Math.abs(dz)) {
    return { gesture: dx > 0 ? 'swipe_right' : 'swipe_left', magnitude };
  }
  if (Math.abs(dy) > Math.abs(dz)) {
    return { gesture: dy > 0 ? 'up' : 'down', magnitude };
  }
  return { gesture: dz > 0 ? 'pinch' : 'open', magnitude };
}

export class SmartRingDriver {
  constructor({ onSample, onStatus } = {}) {
    this.onSample = onSample;
    this.onStatus = onStatus;
    this.device = null;
    this.server = null;
    this.characteristic = null;
    this.connected = false;
    this.busy = false;
    this.baseline = null;
    this.packets = 0;
    this.lastGesture = null;
    this.lastSample = null;
    this._onDisconnect = () => this._handleDisconnect();
  }

  async connect() {
    if (this.busy || this.connected) return this.connected;
    if (!navigator.bluetooth) { this.onStatus?.('unavailable'); return false; }
    this.busy = true;
    try {
      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: RING_SERVICE_UUIDS,
      });
      if (!device?.gatt) throw new Error('GATT unavailable');
      device.addEventListener('gattserverdisconnected', this._onDisconnect, { once: true });
      const server = await device.gatt.connect();
      const services = await server.getPrimaryServices();
      let characteristic = null;
      for (const service of services) {
        try {
          const chars = await service.getCharacteristics();
          characteristic = chars.find((c) => c.properties.notify || c.properties.read) || null;
          if (characteristic) break;
        } catch { /* skip inaccessible service */ }
      }
      if (!characteristic) throw new Error('No readable or notifiable characteristic');
      this.device = device;
      this.server = server;
      this.characteristic = characteristic;
      this.connected = true;
      if (characteristic.properties.notify) {
        await characteristic.startNotifications();
        characteristic.addEventListener('characteristicvaluechanged', (event) => {
          this.handleRaw(event.target.value);
        });
      } else {
        const value = await characteristic.readValue();
        this.handleRaw(value);
      }
      this.onStatus?.('connected', { name: device.name || 'Smart ring', streamed: this.packets });
      return true;
    } catch (error) {
      this._cleanup();
      this.onStatus?.(error?.name === 'NotFoundError' ? 'cancelled' : 'failed');
      return false;
    } finally {
      this.busy = false;
    }
  }

  handleRaw(value) {
    const parsed = parseRingPacket(value);
    if (!parsed) return;
    this.packets += 1;
    this.lastSample = parsed;
    if (typeof parsed.ax === 'number') {
      const imu = { ax: parsed.ax, ay: parsed.ay, az: parsed.az };
      const classified = classifyImu(imu, this.baseline || { ax: 0, ay: 0, az: 0 });
      if (classified.gesture !== 'neutral') this.lastGesture = classified.gesture;
      this.onSample?.({
        ...imu,
        gesture: parsed.gesture || classified.gesture,
        magnitude: classified.magnitude,
        source: parsed.source,
        packets: this.packets,
        timestamp: Date.now(),
      });
    } else {
      this.lastGesture = parsed.gesture;
      this.onSample?.({
        ax: null, ay: null, az: null,
        gesture: parsed.gesture,
        magnitude: null,
        source: parsed.source,
        packets: this.packets,
        timestamp: Date.now(),
      });
    }
  }

  calibrate() {
    if (!this.lastSample || typeof this.lastSample.ax !== 'number') return false;
    this.baseline = { ax: this.lastSample.ax, ay: this.lastSample.ay, az: this.lastSample.az };
    return true;
  }

  disconnect() {
    this._cleanup();
    this.onStatus?.('disconnected');
  }

  _handleDisconnect() {
    this._cleanup();
    this.onStatus?.('disconnected');
  }

  _cleanup() {
    try { this.characteristic?.stopNotifications?.(); } catch { /* ignore */ }
    try { this.device?.removeEventListener?.('gattserverdisconnected', this._onDisconnect); } catch { /* ignore */ }
    try { if (this.server?.connected) this.server.disconnect(); } catch { /* ignore */ }
    this.characteristic = null;
    this.server = null;
    this.device = null;
    this.connected = false;
  }
}
