// Dual-eye WebGL renderer for the browser overlay. No remote library is needed.
// A capture video, when supplied by the user, is uploaded as a texture; otherwise
// a procedural stereo scene is rendered. Distortion is a real fragment-shader pass.

const VERTEX_SHADER = `
  attribute vec2 aPosition;
  varying vec2 vUv;
  void main() {
    vUv = aPosition * 0.5 + 0.5;
    gl_Position = vec4(aPosition, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  precision highp float;
  varying vec2 vUv;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform float uEye;
  uniform float uIpd;
  uniform float uDistortion;
  uniform float uYaw;
  uniform float uPitch;
  uniform float uHasCapture;
  uniform float uCaptureAspect;
  uniform sampler2D uCapture;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  void main() {
    vec2 centered = vUv * 2.0 - 1.0;
    float radius2 = dot(centered, centered);
    centered *= 1.0 + uDistortion * radius2;
    vec2 uv = centered * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }

    vec2 p = uv * 2.0 - 1.0;
    float eye = uEye * 2.0 - 1.0;
    p.x += eye * (0.025 + uIpd) + uYaw * 0.32;
    p.y += uPitch * 0.32;
    vec3 color = mix(vec3(0.015, 0.008, 0.055), vec3(0.015, 0.12, 0.17), uv.y);

    if (p.y < -0.08) {
      vec2 grid = abs(fract((p + vec2(uTime * 0.008, uTime * 0.015)) * 7.0) - 0.5);
      float line = smoothstep(0.46, 0.5, max(grid.x, grid.y));
      color += vec3(0.0, 0.32, 0.38) * line * (1.0 + p.y);
    }

    vec2 starCell = floor((p + vec2(uTime * 0.002, 0.0)) * 22.0);
    float star = step(0.982, hash(starCell));
    color += star * vec3(0.45, 0.75, 0.9) * (0.5 + 0.5 * sin(uTime * 2.0 + hash(starCell) * 20.0));

    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      vec2 orb = vec2((fi - 1.0) * 0.58 + sin(uTime * 0.35 + fi) * 0.08, 0.12 + sin(uTime * 0.7 + fi) * 0.12);
      orb.x += eye * (0.025 + uIpd) * (1.0 + fi * 0.25);
      float d = length(p - orb);
      vec3 orbColor = i == 0 ? vec3(0.0, 0.95, 1.0) : (i == 1 ? vec3(1.0, 0.18, 0.55) : vec3(0.55, 0.36, 0.96));
      float glow = smoothstep(0.22, 0.0, d);
      color += orbColor * glow * 0.85;
      color = mix(color, orbColor * 1.2, smoothstep(0.095, 0.075, d));
    }

    if (uHasCapture > 0.5) {
      vec2 captureUv = uv;
      float viewAspect = uResolution.x / max(1.0, uResolution.y);
      if (uCaptureAspect > viewAspect) {
        captureUv.x = (uv.x - 0.5) * (viewAspect / uCaptureAspect) + 0.5;
      } else {
        captureUv.y = (uv.y - 0.5) * (uCaptureAspect / viewAspect) + 0.5;
      }
      vec2 texel = 1.0 / uResolution;
      vec3 captured = texture2D(uCapture, captureUv).rgb * 0.4;
      captured += texture2D(uCapture, captureUv + vec2(texel.x, 0.0)).rgb * 0.15;
      captured += texture2D(uCapture, captureUv - vec2(texel.x, 0.0)).rgb * 0.15;
      captured += texture2D(uCapture, captureUv + vec2(0.0, texel.y)).rgb * 0.15;
      captured += texture2D(uCapture, captureUv - vec2(0.0, texel.y)).rgb * 0.15;
      color = captured;
    }

    float vignette = smoothstep(1.25, 0.25, length(uv - 0.5));
    gl_FragColor = vec4(color * (0.78 + vignette * 0.22), 1.0);
  }
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Unable to create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || 'Shader compilation failed';
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

class EyeRenderer {
  constructor(canvas, eye) {
    this.canvas = canvas;
    this.eye = eye;
    this.gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false });
    if (!this.gl) throw new Error('WebGL is unavailable');
    const gl = this.gl;
    const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    this.program = gl.createProgram();
    gl.attachShader(this.program, vertex);
    gl.attachShader(this.program, fragment);
    gl.linkProgram(this.program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(this.program) || 'Shader link failed');
    }
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.position = gl.getAttribLocation(this.program, 'aPosition');
    gl.enableVertexAttribArray(this.position);
    gl.vertexAttribPointer(this.position, 2, gl.FLOAT, false, 0, 0);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.uniforms = {};
    for (const name of ['Resolution', 'Time', 'Eye', 'Ipd', 'Distortion', 'Yaw', 'Pitch', 'HasCapture', 'CaptureAspect', 'Capture']) {
      this.uniforms[name] = gl.getUniformLocation(this.program, 'u' + name);
    }
    this.capture = null;
    this.options = { ipd: 64, distortion: 0.22, yaw: 0, pitch: 0 };
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.floor((rect.width || this.canvas.parentElement?.clientWidth || 1) * ratio));
    const height = Math.max(1, Math.floor((rect.height || window.innerHeight || 1) * ratio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  setCapture(video) { this.capture = video || null; }
  setOptions(options) { this.options = { ...this.options, ...options }; }

  render(time) {
    const gl = this.gl;
    const { width, height } = this.canvas;
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(this.position);
    gl.vertexAttribPointer(this.position, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    let hasCapture = 0;
    let captureAspect = 1;
    if (this.capture && this.capture.readyState >= 2 && this.capture.videoWidth > 0) {
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.capture);
        hasCapture = 1;
        captureAspect = this.capture.videoWidth / this.capture.videoHeight;
      } catch { hasCapture = 0; }
    }
    gl.uniform2f(this.uniforms.Resolution, width, height);
    gl.uniform1f(this.uniforms.Time, time / 1000);
    gl.uniform1f(this.uniforms.Eye, this.eye);
    gl.uniform1f(this.uniforms.Ipd, (this.options.ipd / 64) * 0.035);
    gl.uniform1f(this.uniforms.Distortion, this.options.distortion);
    gl.uniform1f(this.uniforms.Yaw, this.options.yaw);
    gl.uniform1f(this.uniforms.Pitch, this.options.pitch);
    gl.uniform1f(this.uniforms.HasCapture, hasCapture);
    gl.uniform1f(this.uniforms.CaptureAspect, captureAspect);
    gl.uniform1i(this.uniforms.Capture, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  destroy() {
    const gl = this.gl;
    if (!gl) return;
    gl.deleteBuffer(this.buffer);
    gl.deleteTexture(this.texture);
    gl.deleteProgram(this.program);
  }
}

export class OverlayRenderer {
  constructor(leftCanvas, rightCanvas) {
    this.left = new EyeRenderer(leftCanvas, 0);
    try { this.right = new EyeRenderer(rightCanvas, 1); }
    catch (error) { this.left.destroy(); throw error; }
    this.options = { ipd: 64, distortion: 0.22, yaw: 0, pitch: 0 };
  }
  resize() { this.left.resize(); this.right.resize(); }
  setCapture(video) { this.left.setCapture(video); this.right.setCapture(video); }
  setOptions(options) {
    this.options = { ...this.options, ...options };
    this.left.setOptions(this.options);
    this.right.setOptions(this.options);
  }
  render(time) { this.left.render(time); this.right.render(time); }
  destroy() { this.left.destroy(); this.right.destroy(); }
}
