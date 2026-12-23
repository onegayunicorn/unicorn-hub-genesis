/**
 * Reusable tilt-to-steering input for browser games.
 *
 * The steering value is derived from the device's roll angle, computed from
 * the real orientation sensors (beta/gamma) compensated for the screen
 * orientation, calibrated against a held-level baseline, and shaped through
 * a deadzone + response curve. The same pipeline was validated in a
 * standalone gyro tilt probe.
 *
 * @module sandbox-motion
 * @example
 * import { SteeringController } from './modules/sandbox-motion.js';
 * const steering = new SteeringController();
 * steering.onSteer((value) => car.setSteeringAngle(value * MAX_ANGLE));
 * await steering.init({ sensitivity: 1, axis: 'x' }); // call from a user gesture on iOS
 * // Later: steering.destroy();
 */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const DEG = Math.PI / 180;

/**
 * Read device tilt and expose a normalized steering value in [-1, 1].
 * DeviceOrientationEvent is the primary source (screen-angle compensated
 * roll), DeviceMotionEvent is the fallback, and arrow keys remain available
 * for desktop and sensor-denied browsers.
 */
export class SteeringController {
  /**
   * @typedef {Object} SteeringOptions
   * @property {number} [sensitivity=1] Multiplier applied after normalization.
   * @property {'x'|'y'} [axis='x'] x uses gamma (left/right); y uses beta (pitch).
   * @property {number} [deadzone=0.045] Roll deadzone in radians around center.
   * @property {number} [fullTilt=0.4] Roll in radians that maps to full steering.
   * @property {number} [curve=1.25] Response curve exponent (1 = linear).
   * @property {number} [follow=14] Smoothing rate for the steering output.
   * @property {number} [recentre=6] Drift recentring rate near level.
   * @property {number} [calibrationMs=700] Hold-level calibration duration.
   * @property {number} [fallbackDelayMs=700] Wait before trying motion sensors.
   * @property {number} [sampleTimeoutMs=1600] Wait for a usable sensor sample.
   */

  /**
   * @param {Object} [deps]
   * @param {(key:string, values?:Object)=>string} [deps.t] Localization helper.
   * @param {(status:Object)=>void} [deps.onStatus] Optional state callback.
   */
  constructor({ t, onStatus, onSample } = {}) {
    this._t = typeof t === 'function' ? t : (key) => key;
    this._onStatus = typeof onStatus === 'function' ? onStatus : null;
    this._onSample = typeof onSample === 'function' ? onSample : null;
    this._callback = null;
    this._options = {};
    this._active = false;
    this._mode = 'idle';
    this._sensorPlan = 'keyboard';
    this._canOrientation = false;
    this._canMotion = false;
    this._hasOrientationSample = false;
    this._hasMotionSample = false;
    this._lastValue = 0;
    this._pressedKeys = new Set();
    this._pauseReasons = new Set();
    this._orientationAttached = false;
    this._motionAttached = false;
    this._keyboardAttached = false;
    this._lifecycleAttached = false;
    this._fallbackTimer = 0;
    this._sampleTimer = 0;
    this._operation = 0;
    this._pendingInit = null;
    // Probe pipeline state: raw roll, calibration baseline, smoothed steer.
    this._tilt = 0;
    this._baseline = 0;
    this._steer = 0;
    this._invert = false;
    this._calibrating = false;
    this._calibLeft = 0;
    this._calibSum = 0;
    this._calibCount = 0;
    this._lastTick = 0;
    this._beta = 0;
    this._gamma = 0;
    this._screenAngle = 0;
    this._rollDeg = 0;
    this._raf = 0;

    this._handleOrientation = this._handleOrientation.bind(this);
    this._handleMotion = this._handleMotion.bind(this);
    this._handleKeyDown = this._handleKeyDown.bind(this);
    this._handleKeyUp = this._handleKeyUp.bind(this);
    this._handleVisibility = this._handleVisibility.bind(this);
    this._handlePageHide = this._handlePageHide.bind(this);
    this._handlePageShow = this._handlePageShow.bind(this);
    this._tick = this._tick.bind(this);
  }

  /** @returns {string} The current active input mode. */
  get mode() { return this._mode; }
  /** @returns {number} The most recent normalized steering value. */
  get value() { return this._lastValue; }
  /** @returns {boolean} Whether steering is active and not lifecycle-paused. */
  get active() { return this._active && this._pauseReasons.size === 0; }

  /** @returns {number} Current steering sensitivity multiplier. */
  get sensitivity() {
    return Number.isFinite(this._options.sensitivity) ? this._options.sensitivity : 1;
  }

  /**
   * Update the multiplier immediately without restarting sensors or permissions.
   * @param {number|string} value Sensitivity multiplier clamped to 0–5.
   * @returns {number} Applied multiplier.
   */
  setSensitivity(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return this.sensitivity;
    const sensitivity = clamp(parsed, 0, 5);
    this._options = { ...this._options, sensitivity };
    return sensitivity;
  }

  /** @returns {boolean} Whether tilt direction is inverted. */
  get invert() { return this._invert; }

  /**
   * Reverse the tilt direction. Recalibrates against the current hold.
   * @param {boolean} value
   */
  setInvert(value) {
    this._invert = !!value;
    if (this._hasOrientationSample) this._beginCalibration();
  }

  /** Re-run the hold-level calibration (the Recentre control). */
  recentre() {
    if (this._hasOrientationSample) this._beginCalibration();
  }

  /** Raw roll angle in degrees, for diagnostics. */
  get rollDeg() { return this._rollDeg; }
  /** Calibration baseline in degrees, for diagnostics. */
  get baselineDeg() { return this._baseline / DEG; }

  /**
   * Register or replace the steering callback. It can be set before or after init.
   * @param {((value:number)=>void)|null} callback Receives values in [-1, 1].
   */
  onSteer(callback) {
    this._callback = typeof callback === 'function' ? callback : null;
    if (this._callback) this._callback(this._lastValue);
  }

  /** Register a status callback used by the Sandbox adapter. */
  onStatus(callback) {
    this._onStatus = typeof callback === 'function' ? callback : null;
  }

  /**
   * Start sensing. Call from a user gesture where iOS permission is required.
   * Repeated init calls share the current request and do not stack listeners.
   * @param {SteeringOptions} [options={}]
   * @returns {Promise<{mode:string, permissionGranted:boolean}>}
   */
  async init(options = {}) {
    if (this._pendingInit) return this._pendingInit;
    this._resetForInit();
    this._options = {
      sensitivity: Number.isFinite(options.sensitivity) ? clamp(options.sensitivity, 0, 5) : 1,
      axis: options.axis === 'y' ? 'y' : 'x',
      deadzone: Number.isFinite(options.deadzone) ? clamp(options.deadzone, 0, 0.95) : 0.045,
      fullTilt: Number.isFinite(options.fullTilt) && options.fullTilt > 0 ? options.fullTilt : 0.4,
      curve: Number.isFinite(options.curve) && options.curve > 0 ? options.curve : 1.25,
      follow: Number.isFinite(options.follow) && options.follow > 0 ? options.follow : 14,
      recentre: Number.isFinite(options.recentre) && options.recentre > 0 ? options.recentre : 6,
      calibrationMs: Number.isFinite(options.calibrationMs) && options.calibrationMs > 0 ? options.calibrationMs : 700,
      fallbackDelayMs: Number.isFinite(options.fallbackDelayMs) ? clamp(options.fallbackDelayMs, 100, 5000) : 700,
      sampleTimeoutMs: Number.isFinite(options.sampleTimeoutMs) ? clamp(options.sampleTimeoutMs, 300, 10000) : 1600,
    };
    const operation = this._operation;
    this._active = true;
    this._pauseReasons.clear();
    this._hasOrientationSample = false;
    this._hasMotionSample = false;
    this._pressedKeys.clear();
    this._lastValue = 0;
    this._tilt = 0;
    this._baseline = 0;
    this._steer = 0;
    this._calibrating = false;
    this._lastTick = 0;
    this._attachLifecycle();
    this._attachKeyboard();
    this._emit(0, true);
    this._setStatus('requesting', 'sandbox.motion.requesting', 'Requesting sensor permission…');

    const pending = this._start(operation);
    this._pendingInit = pending;
    try {
      return await pending;
    } finally {
      if (this._pendingInit === pending) this._pendingInit = null;
    }
  }

  /**
   * Pause sensor/key listeners without discarding permission or toggle intent.
   * @param {string} reason Unique pause reason, e.g. 'navigation' or 'visibility'.
   * @param {string} [statusKey='sandbox.motion.paused']
   * @param {string} [fallbackText='Device motion paused']
   */
  suspend(reason = 'manual', statusKey = 'sandbox.motion.paused', fallbackText = 'Device motion paused') {
    if (!this._active) return;
    const wasRunning = this._pauseReasons.size === 0;
    this._pauseReasons.add(reason);
    if (!wasRunning) {
      this._setStatus('paused', statusKey, fallbackText);
      return;
    }
    this._clearTimers();
    this._stopTick();
    this._detachSensors();
    this._detachKeyboard();
    this._pressedKeys.clear();
    this._mode = 'paused';
    this._emit(0, true);
    this._setStatus('paused', statusKey, fallbackText);
  }

  /** Resume after a matching suspend reason when the document is visible. */
  resume(reason = 'manual', statusKey = 'sandbox.motion.resumed', fallbackText = 'Device motion resumed') {
    this._pauseReasons.delete(reason);
    if (!this._active || this._pauseReasons.size || (typeof document !== 'undefined' && document.hidden)) return false;
    this._attachKeyboard();
    this._activateSensorPlan(true);
    this._emit(0, true);
    this._setStatus('resumed', statusKey, fallbackText);
    return true;
  }

  /** Stop listening and reset steering, but keep the callback for later re-init. */
  stop(statusKey = 'sandbox.motion.off', fallbackText = 'Device motion off') {
    this._operation += 1;
    this._pendingInit = null;
    this._active = false;
    this._pauseReasons.clear();
    this._clearTimers();
    this._stopTick();
    this._detachSensors();
    this._detachKeyboard();
    this._detachLifecycle();
    this._pressedKeys.clear();
    this._mode = 'idle';
    this._sensorPlan = 'keyboard';
    this._canOrientation = false;
    this._canMotion = false;
    this._calibrating = false;
    this._steer = 0;
    this._emit(0, true);
    this._setStatus('idle', statusKey, fallbackText);
  }

  /** Remove every listener and callback. */
  destroy() {
    this.stop();
    this._callback = null;
    this._onStatus = null;
    this._onSample = null;
  }

  /** Register a callback that receives the first real sensor sample. */
  onSample(callback) {
    this._onSample = typeof callback === 'function' ? callback : null;
  }

  async _start(operation) {
    const orientationCtor = typeof window !== 'undefined' ? window.DeviceOrientationEvent : null;
    const motionCtor = typeof window !== 'undefined' ? window.DeviceMotionEvent : null;
    const hasOrientation = typeof orientationCtor === 'function';
    const hasMotion = typeof motionCtor === 'function';
    const secure = typeof window === 'undefined' || typeof window.isSecureContext !== 'boolean' || window.isSecureContext;

    if (!secure) {
      this._sensorPlan = 'keyboard';
      this._mode = 'keyboard';
      this._setStatus('secure-context', 'sandbox.motion.secureContext', 'Sensors require HTTPS; keyboard arrows are available.');
      return { mode: this._mode, permissionGranted: false };
    }
    if (!hasOrientation && !hasMotion) {
      this._sensorPlan = 'keyboard';
      this._mode = 'keyboard';
      this._setStatus('unsupported', 'sandbox.motion.unsupported', 'Motion sensors are unavailable; keyboard arrows are active.');
      return { mode: this._mode, permissionGranted: false };
    }

    const permission = await this._requestPermissions(orientationCtor, motionCtor);
    if (operation !== this._operation || !this._active) return { mode: 'idle', permissionGranted: false };

    this._canOrientation = hasOrientation && permission.orientation;
    this._canMotion = hasMotion && permission.motion;
    if (this._canOrientation) this._sensorPlan = 'orientation';
    else if (this._canMotion) this._sensorPlan = 'motion';
    else this._sensorPlan = 'keyboard';

    if (this._pauseReasons.size) {
      this._mode = 'paused';
      this._setStatus('paused', 'sandbox.motion.pausedBg', 'Motion sensing is paused while the app is in the background.');
      return { mode: this._mode, permissionGranted: false };
    }

    if (this._sensorPlan === 'keyboard') {
      this._mode = 'keyboard';
      const key = permission.requested ? 'sandbox.motion.denied' : 'sandbox.motion.unsupported';
      const fallback = permission.requested
        ? 'Sensor permission was not granted; keyboard arrows are active.'
        : 'No motion sensor is available; keyboard arrows are active.';
      this._setStatus(permission.requested ? 'denied' : 'unsupported', key, fallback);
      return { mode: this._mode, permissionGranted: false };
    }

    this._activateSensorPlan(false);
    this._setStatus(this._sensorPlan === 'motion' ? 'fallback-waiting' : 'waiting',
      this._sensorPlan === 'motion' ? 'sandbox.motion.fallbackWaiting' : 'sandbox.motion.waiting',
      this._sensorPlan === 'motion' ? 'Listening for motion sensor data…' : 'Listening for device tilt…');
    return { mode: this._mode, permissionGranted: true };
  }

  async _requestPermissions(orientationCtor, motionCtor) {
    // Sequential, not parallel: on iOS a second requestPermission() call while
    // one is pending can hang or silently fail. Orientation first; motion only
    // when orientation is unavailable or denied.
    let orientation = true;
    let motion = true;
    let requested = false;
    if (typeof orientationCtor?.requestPermission === 'function') {
      requested = true;
      try { orientation = (await orientationCtor.requestPermission()) === 'granted'; }
      catch { orientation = false; }
    }
    if (!orientation && typeof motionCtor?.requestPermission === 'function') {
      requested = true;
      try { motion = (await motionCtor.requestPermission()) === 'granted'; }
      catch { motion = false; }
    }
    return { orientation, motion, requested };
  }

  _activateSensorPlan(resuming) {
    if (!this._active || this._pauseReasons.size) return;
    // Attach every permitted sensor at once. Whichever delivers a usable
    // sample first wins; the other is detached in its handler. This avoids
    // the old race where a slow orientation stream was abandoned for motion.
    if (this._canOrientation) this._attachOrientation();
    if (this._canMotion) this._attachMotion();
    if (this._canOrientation) {
      this._sensorPlan = 'orientation';
      this._mode = 'orientation';
    } else if (this._canMotion) {
      this._sensorPlan = 'motion';
      this._mode = 'motion';
    } else {
      this._sensorPlan = 'keyboard';
      this._mode = 'keyboard';
      return;
    }
    this._startTick();
    if (!this._hasOrientationSample && !this._hasMotionSample) {
      this._armSampleTimeout();
    } else if (resuming) {
      this._armSampleTimeout();
    }
  }

  _tryMotionFallback() {
    this._fallbackTimer = 0;
    if (!this._active || this._pauseReasons.size || this._hasOrientationSample) return;
    this._detachOrientation();
    if (!this._canMotion) {
      this._sensorPlan = 'keyboard';
      this._mode = 'keyboard';
      this._setStatus('unsupported', 'sandbox.motion.unsupported', 'No usable motion sensor data; keyboard arrows are active.');
      this._emit(0, true);
      return;
    }
    this._sensorPlan = 'motion';
    this._mode = 'motion';
    this._attachMotion();
    this._setStatus('fallback-waiting', 'sandbox.motion.fallbackWaiting', 'Trying the motion sensor fallback…');
    this._armSampleTimeout();
  }

  _armSampleTimeout() {
    this._clearSampleTimer();
    this._sampleTimer = window.setTimeout(() => {
      this._sampleTimer = 0;
      if (!this._active || this._pauseReasons.size) return;
      if (this._hasOrientationSample || this._hasMotionSample) return;
      // No sample from either sensor yet. Keep listening instead of dropping
      // to keyboard: desktop browsers fire orientation events with null
      // angles, and some devices deliver the first sample slowly. The status
      // line tells the user exactly what is happening.
      this._setStatus('waiting', 'sandbox.motion.stillWaiting', 'Still waiting for sensor data — tilt the device or use arrow keys.');
    }, this._options.sampleTimeoutMs);
  }

  _attachOrientation() {
    if (this._orientationAttached || typeof window === 'undefined') return;
    window.addEventListener('deviceorientation', this._handleOrientation, { passive: true });
    this._orientationAttached = true;
  }

  _attachMotion() {
    if (this._motionAttached || typeof window === 'undefined') return;
    window.addEventListener('devicemotion', this._handleMotion, { passive: true });
    this._motionAttached = true;
  }

  _attachKeyboard() {
    if (this._keyboardAttached || typeof window === 'undefined') return;
    window.addEventListener('keydown', this._handleKeyDown, true);
    window.addEventListener('keyup', this._handleKeyUp, true);
    this._keyboardAttached = true;
  }

  _attachLifecycle() {
    if (this._lifecycleAttached || typeof window === 'undefined') return;
    window.addEventListener('pagehide', this._handlePageHide);
    window.addEventListener('pageshow', this._handlePageShow);
    document.addEventListener('visibilitychange', this._handleVisibility);
    this._lifecycleAttached = true;
  }

  _detachSensors() {
    this._detachOrientation();
    this._detachMotion();
  }

  _detachOrientation() {
    if (!this._orientationAttached || typeof window === 'undefined') return;
    window.removeEventListener('deviceorientation', this._handleOrientation);
    this._orientationAttached = false;
  }

  _detachMotion() {
    if (!this._motionAttached || typeof window === 'undefined') return;
    window.removeEventListener('devicemotion', this._handleMotion);
    this._motionAttached = false;
  }

  _detachKeyboard() {
    if (!this._keyboardAttached || typeof window === 'undefined') return;
    window.removeEventListener('keydown', this._handleKeyDown, true);
    window.removeEventListener('keyup', this._handleKeyUp, true);
    this._keyboardAttached = false;
  }

  _detachLifecycle() {
    if (!this._lifecycleAttached || typeof window === 'undefined') return;
    window.removeEventListener('pagehide', this._handlePageHide);
    window.removeEventListener('pageshow', this._handlePageShow);
    document.removeEventListener('visibilitychange', this._handleVisibility);
    this._lifecycleAttached = false;
  }

  _resetForInit() {
    this._operation += 1;
    this._pendingInit = null;
    this._clearTimers();
    this._stopTick();
    this._detachSensors();
    this._detachKeyboard();
    this._detachLifecycle();
    this._active = false;
    this._pauseReasons.clear();
    this._pressedKeys.clear();
    this._mode = 'idle';
    this._sensorPlan = 'keyboard';
    this._canOrientation = false;
    this._canMotion = false;
    this._lastValue = 0;
    this._tilt = 0;
    this._baseline = 0;
    this._steer = 0;
    this._calibrating = false;
    this._lastTick = 0;
  }

  _clearTimers() {
    if (this._fallbackTimer) window.clearTimeout(this._fallbackTimer);
    this._fallbackTimer = 0;
    this._clearSampleTimer();
  }

  _clearSampleTimer() {
    if (this._sampleTimer) window.clearTimeout(this._sampleTimer);
    this._sampleTimer = 0;
  }

  /** Current screen orientation angle in degrees (0/90/180/270). */
  _screenAngle() {
    const orientation = typeof screen !== 'undefined' ? screen.orientation : null;
    if (orientation && typeof orientation.angle === 'number') {
      return ((orientation.angle % 360) + 360) % 360;
    }
    const legacy = typeof window !== 'undefined' && typeof window.orientation === 'number' ? window.orientation : 0;
    return ((legacy % 360) + 360) % 360;
  }

  _handleOrientation(event) {
    if (!this.active) return;
    if (!Number.isFinite(event.beta) || !Number.isFinite(event.gamma)) return;
    const firstSample = !this._hasOrientationSample;
    this._hasOrientationSample = true;
    this._clearTimers();
    this._detachMotion();
    this._sensorPlan = 'orientation';
    this._mode = 'orientation';
    this._beta = event.beta;
    this._gamma = event.gamma;
    this._screenAngle = this._screenAngle();
    // Roll about the screen's forward axis, compensated for screen
    // orientation, so tilt steers correctly in any rotation.
    const b = event.beta * DEG;
    const g = event.gamma * DEG;
    const gx = Math.cos(b) * Math.sin(g);
    const gy = -Math.sin(b);
    const theta = this._screenAngle * DEG;
    const roll = Math.asin(clamp(gx * Math.cos(theta) - gy * Math.sin(theta), -1, 1));
    this._rollDeg = roll / DEG;
    this._tilt = this._invert ? -roll : roll;
    if (firstSample) {
      this._beginCalibration();
      this._setStatus('active', 'sandbox.motion.activeGyro', 'Device orientation is active. Tilt to steer.');
    }
    this._onSample?.({
      source: 'orientation',
      alpha: event.alpha,
      beta: event.beta,
      gamma: event.gamma,
      roll: this._rollDeg,
      value: this._lastValue,
      timestamp: Date.now(),
    });
  }

  _handleMotion(event) {
    if (!this.active || this._hasOrientationSample) return;
    const acceleration = event.accelerationIncludingGravity || event.acceleration;
    const rotation = event.rotationRate;
    let normalized = null;
    if (acceleration) {
      const component = this._options.axis === 'x' ? acceleration.x : acceleration.z;
      if (Number.isFinite(component)) normalized = component / 6.5;
    }
    if (normalized === null && rotation) {
      const component = this._options.axis === 'x' ? rotation.gamma : rotation.beta;
      if (Number.isFinite(component)) normalized = component / 120;
    }
    if (normalized === null) return;
    const firstSample = !this._hasMotionSample;
    this._hasMotionSample = true;
    this._clearSampleTimer();
    this._mode = 'motion';
    this._emit(this._shape(normalized * this._options.sensitivity), false);
    if (firstSample) {
      this._setStatus('active', 'sandbox.motion.activeMotion', 'Motion sensor fallback is active. Tilt to steer.');
    }
    this._onSample?.({
      source: 'motion',
      ax: acceleration?.x ?? null,
      ay: acceleration?.y ?? null,
      az: acceleration?.z ?? null,
      value: this._lastValue,
      timestamp: Date.now(),
    });
  }

  /** Start the hold-level calibration (probe: hold level for ~700 ms). */
  _beginCalibration() {
    this._calibrating = true;
    this._calibLeft = this._options.calibrationMs / 1000;
    this._calibSum = 0;
    this._calibCount = 0;
    this._steer = 0;
    this._setStatus('calibrating', 'sandbox.motion.calibrating', 'Hold the device level…');
  }

  /** Frame loop that runs the calibration + steering pipeline. */
  _startTick() {
    if (this._raf || typeof window === 'undefined') return;
    this._lastTick = 0;
    this._raf = window.requestAnimationFrame(this._tick);
  }

  _stopTick() {
    if (this._raf) window.cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._lastTick = 0;
  }

  _tick(now) {
    if (!this.active) {
      this._stopTick();
      return;
    }
    const dt = this._lastTick ? Math.min(0.1, (now - this._lastTick) / 1000) : 0;
    this._lastTick = now;
    const { deadzone, fullTilt, curve, follow, recentre } = this._options;
    if (this._hasOrientationSample) {
      if (this._calibrating) {
        this._calibLeft -= dt;
        this._calibSum += this._tilt;
        this._calibCount += 1;
        this._steer += (0 - this._steer) * (1 - Math.exp(-dt * follow));
        if (this._calibLeft <= 0) {
          this._baseline = this._calibCount > 3 ? this._calibSum / this._calibCount : this._tilt;
          this._calibrating = false;
          this._steer = 0;
          this._setStatus('active', 'sandbox.motion.activeGyro', 'Device orientation is active. Tilt to steer.');
        }
      } else {
        const offset = this._tilt - this._baseline;
        const mag = Math.abs(offset);
        // Drift recentring: when nearly level, slowly pull the baseline
        // toward the current tilt so the device does not wander.
        if (mag < deadzone * 1.4) {
          this._baseline += (this._tilt - this._baseline) * (1 - Math.exp(-dt / recentre));
        }
        const span = Math.max(0.08, fullTilt - deadzone);
        const raw = mag <= deadzone ? 0 : Math.sign(offset) * Math.min(1, (mag - deadzone) / span);
        const shaped = Math.sign(raw) * Math.pow(Math.abs(raw), 1 / curve);
        this._steer += (shaped - this._steer) * (1 - Math.exp(-dt * follow));
      }
      const value = clamp(this._steer * this._options.sensitivity, -1, 1);
      if (Math.abs(value - this._lastValue) > 0.0005) this._emit(value, true);
    }
    this._raf = window.requestAnimationFrame(this._tick);
  }

  _handleKeyDown(event) {
    if (!this.active) return;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault();
    const wasEmpty = this._pressedKeys.size === 0;
    this._pressedKeys.add(event.key);
    this._mode = 'keyboard';
    if (wasEmpty) this._setStatus('keyboard', 'sandbox.motion.keyboard', 'Keyboard steering is active.');
    this._emit(this._keyboardValue(), true);
  }

  _handleKeyUp(event) {
    if (!this._active || !this._pressedKeys.has(event.key)) return;
    event.preventDefault();
    this._pressedKeys.delete(event.key);
    if (this._pauseReasons.size) return;
    this._emit(this._keyboardValue(), true);
    if (this._pressedKeys.size === 0 && this._sensorPlan !== 'keyboard') this._mode = this._sensorPlan;
  }

  _keyboardValue() {
    const negative = this._options.axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
    const positive = this._options.axis === 'x' ? 'ArrowRight' : 'ArrowDown';
    return (this._pressedKeys.has(positive) ? 1 : 0) - (this._pressedKeys.has(negative) ? 1 : 0);
  }

  _handleVisibility() {
    if (document.hidden) this.suspend('visibility', 'sandbox.motion.pausedBg', 'Paused while the app is in the background.');
    else this.resume('visibility', 'sandbox.motion.resumed', 'Device motion resumed.');
  }

  _handlePageHide() {
    this.suspend('pagehide', 'sandbox.motion.pausedBg', 'Paused while the app is in the background.');
  }

  _handlePageShow() {
    this.resume('pagehide', 'sandbox.motion.resumed', 'Device motion resumed.');
  }

  _shape(value) {
    const bounded = clamp(value, -1, 1);
    const { deadzone } = this._options;
    if (Math.abs(bounded) <= deadzone) return 0;
    const sign = Math.sign(bounded);
    return sign * clamp((Math.abs(bounded) - deadzone) / Math.max(0.001, 1 - deadzone), 0, 1);
  }

  _emit(value, immediate) {
    const target = clamp(value, -1, 1);
    const smoothing = Number.isFinite(this._options.smoothing) ? this._options.smoothing : 0.35;
    const next = immediate
      ? target
      : this._lastValue + (target - this._lastValue) * smoothing;
    this._lastValue = Math.abs(next) < 0.0001 ? 0 : clamp(next, -1, 1);
    this._callback?.(this._lastValue);
  }

  _setStatus(state, key, fallbackText) {
    if (!this._onStatus) return;
    const translated = this._t(key);
    this._onStatus({
      state,
      key,
      text: typeof translated === 'string' && translated !== key ? translated : fallbackText,
      mode: this._mode,
      value: this._lastValue,
    });
  }
}

/**
 * Localized, navigation-aware adapter for the app's Sandbox motion button.
 * The underlying SteeringController remains usable directly by other games.
 */
export class SandboxMotionController {
  /**
   * @param {Object} deps
   * @param {(key:string, values?:Object)=>string} deps.t
   * @param {(status:Object)=>void} [deps.onStatus]
   * @param {(value:number)=>void} [deps.onSteer]
   */
  constructor({ t, onStatus, onSteer, onSample } = {}) {
    this._screenActive = false;
    this._enabled = false;
    this._pending = null;
    this._operation = 0;
    this._onStatus = typeof onStatus === 'function' ? onStatus : null;
    this._steering = new SteeringController({
      t,
      onStatus: (status) => this._onStatus?.(status),
      onSample: (sample) => onSample?.(sample),
    });
    this._steering.onSteer((value) => onSteer?.(value));
  }

  get enabled() { return this._enabled; }
  get active() { return this._enabled && this._screenActive && this._steering.active; }
  get mode() { return this._steering.mode; }
  get value() { return this._steering.value; }
  get sensitivity() { return this._steering.sensitivity; }
  setSensitivity(value) { return this._steering.setSensitivity(value); }
  get invert() { return this._steering.invert; }
  setInvert(value) { this._steering.setInvert(value); }
  recentre() { this._steering.recentre(); }
  get rollDeg() { return this._steering.rollDeg; }
  get baselineDeg() { return this._steering.baselineDeg; }

  /** Toggle sensing from a button click; permission prompts stay in the gesture. */
  async toggle(options = {}) {
    if (this._pending) return this._pending;
    if (this._enabled) {
      this.disable();
      return false;
    }
    return this.enable(options);
  }

  /** Start steering only while the Sandbox is the active screen. */
  async enable(options = {}) {
    if (this._enabled) return true;
    if (!this._screenActive) return false;
    const operation = ++this._operation;
    this._enabled = true;
    const pending = this._steering.init(options).then(() => {
      return operation === this._operation && this._enabled;
    }).catch(() => {
      if (operation === this._operation) {
        this._enabled = false;
        this._steering.stop('sandbox.motion.unsupported', 'Steering could not start; keyboard arrows are available.');
      }
      return false;
    }).finally(() => {
      if (this._pending === pending) this._pending = null;
    });
    this._pending = pending;
    return pending;
  }

  /** Turn off steering and release sensor, keyboard, and lifecycle listeners. */
  disable() {
    this._operation += 1;
    this._pending = null;
    this._enabled = false;
    this._steering.stop();
  }

  /** Pause outside Sandbox; resume on return without stacking listeners. */
  onScreenChange(screenId) {
    const active = screenId === 'sandbox';
    if (active === this._screenActive) return;
    this._screenActive = active;
    if (!this._enabled) return;
    if (active) {
      this._steering.resume('navigation', 'sandbox.motion.resumed', 'Device motion resumed.');
    } else {
      this._steering.suspend('navigation', 'sandbox.motion.pausedNav', 'Paused while outside Sandbox.');
    }
  }

  /** Stop and release all listeners when the app is disposed. */
  destroy() {
    this._operation += 1;
    this._pending = null;
    this._enabled = false;
    this._steering.destroy();
    this._onStatus = null;
  }
}

/** Bind the localized Sandbox motion control and return its controller. */
export async function initSandboxMotion({ t, toast, onSteer, onSample, store } = {}) {
  const translate = typeof t === 'function' ? t : (key) => key;
  const minSensitivity = 0.25;
  const maxSensitivity = 2.5;
  const sensitivityStep = 0.05;
  const defaultSensitivity = 1.1;
  const normalizeSensitivity = (value) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return defaultSensitivity;
    const bounded = clamp(parsed, minSensitivity, maxSensitivity);
    return Number((minSensitivity + Math.round((bounded - minSensitivity) / sensitivityStep) * sensitivityStep).toFixed(2));
  };
  let sensitivity = defaultSensitivity;
  try {
    const saved = await store?.get?.('sandboxMotionSensitivity');
    if (saved !== null && saved !== undefined && String(saved).trim() !== '') sensitivity = normalizeSensitivity(saved);
  } catch { /* use the safe default */ }

  const button = document.querySelector('#motionBtn');
  const label = document.querySelector('#motionBtnLabel');
  const statusElement = document.querySelector('#motionStatus');
  const sensitivityInput = document.querySelector('#motionSensitivity');
  const sensitivityOutput = document.querySelector('#motionSensitivityValue');
  const recentreButton = document.querySelector('#recentreBtn');
  const invertInput = document.querySelector('#invertTilt');
  const verdictElement = document.querySelector('#steeringVerdict');
  let invert = false;
  try {
    const savedInvert = await store?.get?.('sandboxMotionInvert');
    invert = savedInvert === 'true';
  } catch { /* use the safe default */ }
  let controller;

  let statusState = 'idle';
  const updateVerdict = (value = 0) => {
    if (!verdictElement) return;
    const enabled = !!controller?.enabled;
    if (!enabled || statusState === 'calibrating' || statusState === 'idle') {
      verdictElement.textContent = '—';
      verdictElement.classList.remove('bad');
      return;
    }
    const verdictKey = value > 0.25 ? 'app.steerRight' : value < -0.25 ? 'app.steerLeft' : 'app.steerLevel';
    verdictElement.textContent = translate(verdictKey);
    verdictElement.classList.remove('bad');
  };

  const renderStatus = ({ state = 'idle', text = '' } = {}) => {
    statusState = state;
    const enabled = !!controller?.enabled;
    if (button) {
      button.setAttribute('aria-pressed', String(enabled));
      button.dataset.motionState = state;
    }
    if (label) {
      label.removeAttribute('data-i18n');
      label.textContent = translate(enabled ? 'app.motionStop' : 'app.liveMotion');
    }
    if (statusElement) statusElement.textContent = text || translate('app.motionIdle');
    updateVerdict(controller?.value ?? 0);
  };

  controller = new SandboxMotionController({
    t: translate,
    onSteer: (value) => {
      updateVerdict(value);
      onSteer?.(value);
    },
    onSample,
    onStatus: renderStatus,
  });
  controller.setInvert(invert);
  const syncSensitivity = (value) => {
    sensitivity = controller.setSensitivity(normalizeSensitivity(value));
    if (sensitivityInput) {
      sensitivityInput.value = sensitivity.toFixed(2);
      sensitivityInput.setAttribute('aria-valuetext', `${sensitivity.toFixed(2)}×`);
    }
    if (sensitivityOutput) sensitivityOutput.textContent = `${sensitivity.toFixed(2)}×`;
  };
  syncSensitivity(sensitivity);
  sensitivityInput?.addEventListener('input', () => syncSensitivity(sensitivityInput.value));
  sensitivityInput?.addEventListener('change', async () => {
    try {
      if (!store?.set) return;
      const saved = await store.set('sandboxMotionSensitivity', String(sensitivity));
      if (saved === false) toast?.(translate('app.motionSensitivitySaveFailed'));
    } catch {
      toast?.(translate('app.motionSensitivitySaveFailed'));
    }
  });
  if (invertInput) {
    invertInput.checked = invert;
    invertInput.addEventListener('change', async () => {
      invert = invertInput.checked;
      controller.setInvert(invert);
      try {
        if (store?.set) await store.set('sandboxMotionInvert', String(invert));
      } catch { /* preference still applies for this session */ }
    });
  }
  recentreButton?.addEventListener('click', () => controller.recentre());
  renderStatus({ state: 'idle', text: translate('app.motionIdle') });

  button?.addEventListener('click', async (event) => {
    const control = event.currentTarget;
    if (control.disabled) return;
    control.disabled = true;
    try {
      await controller.toggle({ sensitivity, axis: 'x' });
    } catch {
      toast?.(translate('app.motionUnavailable'));
    } finally {
      control.disabled = false;
    }
  });

  return controller;
}

export default SteeringController;
