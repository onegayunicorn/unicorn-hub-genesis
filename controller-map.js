// Gamepad input with edge detection, so holding a button never repeats an action.
// Button 0: panel; button 1: distortion; button 9: exit; d-pad left/right: IPD.

export class ControllerMap {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.running = false;
    this.frame = null;
    this.previous = [];
    this.lastAxis = 0;
    this.lastAxisAt = 0;
    this.connectedId = '';
  }

  start() {
    if (this.running) return;
    this.running = true;
    const poll = () => {
      if (!this.running) return;
      this.poll();
      this.frame = requestAnimationFrame(poll);
    };
    this.frame = requestAnimationFrame(poll);
  }

  poll() {
    let pads = [];
    try { pads = navigator.getGamepads ? navigator.getGamepads() : []; }
    catch { this.handlers.onStatus?.('error'); return; }
    const pad = Array.from(pads || []).find(Boolean);
    if (!pad) {
      if (this.connectedId) { this.connectedId = ''; this.handlers.onStatus?.('disconnected'); }
      this.previous = [];
      return;
    }
    if (this.connectedId !== pad.id) {
      this.connectedId = pad.id;
      this.previous = [];
      this.handlers.onStatus?.('connected');
    }
    const pressed = (index) => !!pad.buttons?.[index]?.pressed;
    const edge = (index) => pressed(index) && !this.previous[index];
    if (edge(0)) this.handlers.onToggle?.();
    if (edge(1)) this.handlers.onDistortion?.();
    if (edge(9)) this.handlers.onExit?.();
    if (edge(14)) this.handlers.onIpd?.(-1);
    if (edge(15)) this.handlers.onIpd?.(1);
    const axis = pad.axes?.[0] || 0;
    const now = performance.now();
    if (Math.abs(axis) > 0.72 && Math.abs(this.lastAxis) <= 0.72 && now - this.lastAxisAt > 240) {
      this.handlers.onIpd?.(axis > 0 ? 1 : -1);
      this.lastAxisAt = now;
    }
    this.lastAxis = axis;
    this.previous = Array.from(pad.buttons || []).map((button) => !!button.pressed);
  }

  stop() {
    this.running = false;
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.previous = [];
    this.connectedId = '';
  }
}
