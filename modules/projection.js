const VERTEX_SHADER = `
attribute vec2 aPosition;
varying vec2 vUv;
void main() {
  vUv = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D uVideo;
uniform vec2 uResolution;
uniform float uMode;
uniform float uLayout;
uniform float uSplit;
uniform float uSwap;
uniform float uYaw;
uniform float uPitch;
uniform float uFov;
uniform float uWarp;
uniform float uEyeOffset;
uniform float uBrightness;
uniform vec2 uOffset;
varying vec2 vUv;
const float PI = 3.141592653589793;
void main() {
  vec2 eyeUv = vUv;
  float eye = 0.0;
  if (uSplit > 0.5) {
    eye = step(0.5, vUv.x);
    eyeUv.x = fract(vUv.x * 2.0);
  }
  float eyeIndex = mix(eye, 1.0 - eye, uSwap);
  vec2 uv = eyeUv;
  if (uMode > 0.5) {
    vec2 screen = (eyeUv * 2.0 - 1.0);
    screen.x *= (uResolution.x / max(1.0, uResolution.y)) * (uSplit > 0.5 ? 2.0 : 1.0);
    screen.y = -screen.y;
    screen += uOffset;
    screen *= 1.0 + uWarp * dot(screen, screen);
    screen.x += (eyeIndex - 0.5) * uEyeOffset;
    float f = tan(radians(clamp(uFov, 55.0, 115.0)) * 0.5);
    vec3 ray = normalize(vec3(screen.x * f, screen.y * f, -1.0));
    float cp = cos(uPitch), sp = sin(uPitch);
    ray = vec3(ray.x, ray.y * cp - ray.z * sp, ray.y * sp + ray.z * cp);
    float cy = cos(uYaw), sy = sin(uYaw);
    ray = vec3(ray.x * cy - ray.z * sy, ray.y, ray.x * sy + ray.z * cy);
    float longitude = atan(ray.x, -ray.z);
    float latitude = asin(clamp(ray.y, -1.0, 1.0));
    if (uMode > 1.5 && abs(longitude) > 1.5707963) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
    uv = vec2(longitude / PI + 0.5, latitude / PI + 0.5);
  } else {
    if (uLayout > 0.5 && uLayout < 1.5) uv.x = (eyeUv.x + eyeIndex) * 0.5;
    if (uLayout > 1.5) uv.y = (eyeUv.y + (1.0 - eyeIndex)) * 0.5;
  }
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec4 color = texture2D(uVideo, uv);
  color.rgb *= uBrightness;
  gl_FragColor = color;
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || 'Shader compilation failed';
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

export class ProjectionRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: false });
    if (!this.gl) throw new Error('WebGL is unavailable');
    const gl = this.gl;
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'Renderer link failed');
    this.program = program;
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    this.buffer = buffer;
    this.locations = {};
    for (const name of ['uResolution', 'uMode', 'uLayout', 'uSplit', 'uSwap', 'uYaw', 'uPitch', 'uFov', 'uWarp', 'uEyeOffset', 'uBrightness', 'uOffset']) {
      this.locations[name] = gl.getUniformLocation(program, name);
    }
    this.position = gl.getAttribLocation(program, 'aPosition');
    this.yaw = 0;
    this.pitch = 0;
    this.lastError = '';
    this.resize();
    this.onResize = () => this.resize();
    window.addEventListener('resize', this.onResize, { passive: true });
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.round(rect.width * ratio));
    const height = Math.max(1, Math.round(rect.height * ratio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.viewport(0, 0, width, height);
  }

  setPose(yaw, pitch) {
    this.yaw = Number.isFinite(yaw) ? yaw : 0;
    this.pitch = Math.max(-1.35, Math.min(1.35, Number.isFinite(pitch) ? pitch : 0));
  }

  render(source, options = {}) {
    if (!source || !this.gl) return false;
    if (source instanceof HTMLVideoElement && source.readyState < 2) return false;
    if (source instanceof HTMLImageElement && (!source.complete || !source.naturalWidth)) return false;
    const gl = this.gl;
    const layout = options.layout || 'flat';
    const mode = layout === '360' ? 1 : layout === '180' ? 2 : 0;
    const sourceLayout = layout === 'sbs' ? 1 : layout === 'ou' ? 2 : 0;
    const split = options.splitScreen || sourceLayout > 0;
    this.resize();
    try {
      gl.useProgram(this.program);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.enableVertexAttribArray(this.position);
      gl.vertexAttribPointer(this.position, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      const loc = this.locations;
      gl.uniform1i(gl.getUniformLocation(this.program, 'uVideo'), 0);
      gl.uniform2f(loc.uResolution, this.canvas.width, this.canvas.height);
      gl.uniform1f(loc.uMode, mode);
      gl.uniform1f(loc.uLayout, sourceLayout);
      gl.uniform1f(loc.uSplit, split ? 1 : 0);
      gl.uniform1f(loc.uSwap, options.swapEyes ? 1 : 0);
      gl.uniform1f(loc.uYaw, this.yaw + (Number(options.recenterOffset) || 0));
      gl.uniform1f(loc.uPitch, this.pitch);
      gl.uniform1f(loc.uFov, Number(options.fov) || 90);
      gl.uniform1f(loc.uWarp, Number(options.lensWarp) || 0);
      gl.uniform1f(loc.uEyeOffset, Math.max(0, Math.min(0.06, (Number(options.eyeSeparation) || 64) / 64 * 0.018)));
      gl.uniform1f(loc.uBrightness, Math.max(0.5, Math.min(1.5, (Number(options.brightness) || 100) / 100)));
      gl.uniform2f(loc.uOffset, (Number(options.horizontalOffset) || 0) / 500, (Number(options.verticalOffset) || 0) / 500);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      this.lastError = '';
      return true;
    } catch (error) {
      this.lastError = error?.message || 'Media could not be drawn by WebGL';
      return false;
    }
  }

  dispose() {
    window.removeEventListener('resize', this.onResize);
    if (!this.gl) return;
    this.gl.deleteTexture(this.texture);
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteProgram(this.program);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
  }
}
