// Minimal WebXR renderer for the Sovereign VR Sandbox.
// Uses the native WebXR + WebGL APIs; no headset session is opened unless a
// compatible immersive-vr device and a user gesture are available.

let activeSession = null;
let activeFrame = null;
let escapeHandler = null;

function createProgram(gl) {
  const vertexSource = `
    attribute vec2 aPosition;
    void main() { gl_Position = vec4(aPosition, 0.0, 1.0); }
  `;
  const fragmentSource = `
    precision highp float;
    uniform vec2 uResolution;
    uniform mat4 uProjection;
    uniform mat4 uCamera;
    uniform float uTime;
    uniform float uPulse;

    float sphereHit(vec3 ro, vec3 rd, vec3 center, float radius) {
      vec3 oc = ro - center;
      float b = dot(oc, rd);
      float c = dot(oc, oc) - radius * radius;
      float h = b * b - c;
      if (h < 0.0) return -1.0;
      return -b - sqrt(h);
    }

    void main() {
      vec2 uv = gl_FragCoord.xy / uResolution;
      vec2 ndc = uv * 2.0 - 1.0;
      vec4 eye = vec4(ndc.x / uProjection[0][0], ndc.y / uProjection[1][1], -1.0, 0.0);
      vec3 rd = normalize((uCamera * eye).xyz);
      vec3 ro = uCamera[3].xyz;
      float horizon = clamp(rd.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 color = mix(vec3(0.025, 0.008, 0.075), vec3(0.015, 0.12, 0.18), horizon);

      if (rd.y < -0.001) {
        float distanceToFloor = (-1.35 - ro.y) / rd.y;
        if (distanceToFloor > 0.0) {
          vec2 p = ro.xz + rd.xz * distanceToFloor;
          vec2 grid = abs(fract(p * 0.5) - 0.5);
          float line = smoothstep(0.45, 0.5, max(grid.x, grid.y));
          float fade = exp(-distanceToFloor * 0.08);
          color = mix(color, vec3(0.0, 0.65, 0.75), line * fade * 0.65);
        }
      }

      for (int i = 0; i < 3; i++) {
        float fi = float(i);
        vec3 center = vec3((fi - 1.0) * 1.7, 0.15 + sin(uTime * 0.7 + fi) * 0.18, -3.2 - fi * 0.35);
        float hit = sphereHit(ro, rd, center, 0.42 + uPulse * 0.08);
        if (hit > 0.0) {
          vec3 normal = normalize(ro + rd * hit - center);
          float light = max(0.0, dot(normal, normalize(vec3(-0.4, 0.8, 0.5))));
          vec3 orbColor = i == 0 ? vec3(0.0, 0.95, 1.0) : (i == 1 ? vec3(1.0, 0.18, 0.55) : vec3(0.55, 0.36, 0.96));
          color = orbColor * (0.35 + light * 0.9);
        }
      }
      float vignette = smoothstep(0.95, 0.25, length(uv - 0.5));
      gl_FragColor = vec4(color * (0.72 + vignette * 0.28), 1.0);
    }
  `;
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader) || 'Shader compilation failed';
      gl.deleteShader(shader);
      throw new Error(message);
    }
    return shader;
  };
  const vertex = compile(gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || 'Shader link failed');
  }
  return program;
}

function pulseControllers(session) {
  try {
    for (const source of session.inputSources || []) {
      const actuator = source.gamepad?.hapticActuators?.[0];
      if (actuator?.pulse) actuator.pulse(0.7, 80).catch(() => {});
    }
  } catch { /* haptics are optional */ }
}

export async function enterWebXR({ t, toast }) {
  if (activeSession) return 'active';
  if (!navigator.xr || typeof XRWebGLLayer === 'undefined') return 'unsupported';
  let supported = false;
  try { supported = await navigator.xr.isSessionSupported('immersive-vr'); } catch { return 'unsupported'; }
  if (!supported) return 'unsupported';

  const overlay = document.querySelector('#xrOverlay');
  const canvas = document.querySelector('#xrCanvas');
  const status = document.querySelector('#xrStatus');
  const exitBtn = document.querySelector('#xrExitBtn');
  if (!overlay || !canvas || !exitBtn) return 'unsupported';

  const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
  activeSession = session;
  let gl;
  const resizeMirror = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(canvas.clientWidth * ratio));
    canvas.height = Math.max(1, Math.floor(canvas.clientHeight * ratio));
  };
  try {
    gl = canvas.getContext('webgl', { xrCompatible: true, antialias: true, alpha: false });
    if (!gl) throw new Error('WebGL is unavailable');
    resizeMirror();
    if (gl.makeXRCompatible) await gl.makeXRCompatible();
    const layer = new XRWebGLLayer(session, gl);
    await session.updateRenderState({ baseLayer: layer });
    let referenceSpace;
    try { referenceSpace = await session.requestReferenceSpace('local-floor'); }
    catch { referenceSpace = await session.requestReferenceSpace('local'); }
    const program = createProgram(gl);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'aPosition');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const uniforms = {
      resolution: gl.getUniformLocation(program, 'uResolution'),
      projection: gl.getUniformLocation(program, 'uProjection'),
      camera: gl.getUniformLocation(program, 'uCamera'),
      time: gl.getUniformLocation(program, 'uTime'),
      pulse: gl.getUniformLocation(program, 'uPulse'),
    };
    gl.useProgram(program);
    gl.disable(gl.DEPTH_TEST);
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    resizeMirror();
    exitBtn.focus();
    if (status) status.textContent = t('app.xrActive');
    let pulse = 0;
    let running = true;
    const render = (time, frame) => {
      if (!running || activeSession !== session) return;
      const pose = frame.getViewerPose(referenceSpace);
      if (pose) {
        pulse *= 0.94;
        gl.useProgram(program);
        gl.uniform1f(uniforms.time, time / 1000);
        gl.uniform1f(uniforms.pulse, pulse);
        for (const view of pose.views) {
          const viewport = layer.getViewport(view);
          gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
          gl.uniform2f(uniforms.resolution, viewport.width, viewport.height);
          gl.uniformMatrix4fv(uniforms.projection, false, new Float32Array(view.projectionMatrix));
          const camera = view.transform.inverse.matrix;
          if (camera) gl.uniformMatrix4fv(uniforms.camera, false, new Float32Array(camera));
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      }
      activeFrame = session.requestAnimationFrame(render);
    };
    activeFrame = session.requestAnimationFrame(render);
    session.addEventListener('select', () => { pulse = 1; pulseControllers(session); });
    const cleanup = () => {
      if (!running) return;
      running = false;
      if (activeFrame != null) {
        try { session.cancelAnimationFrame(activeFrame); } catch { /* already ended */ }
      }
      activeFrame = null;
      activeSession = null;
      window.removeEventListener('resize', resizeMirror);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      overlay.hidden = true;
      document.body.style.overflow = '';
      if (escapeHandler) window.removeEventListener('keydown', escapeHandler);
      escapeHandler = null;
      exitBtn.onclick = null;
      toast(t('app.xrEnded'));
    };
    session.addEventListener('end', cleanup, { once: true });
    exitBtn.onclick = () => session.end().catch(() => cleanup());
    escapeHandler = (event) => { if (event.key === 'Escape') session.end().catch(() => cleanup()); };
    window.addEventListener('keydown', escapeHandler);
    window.addEventListener('resize', resizeMirror);
    return 'started';
  } catch (error) {
    try { await session.end(); } catch { /* ignore */ }
    activeSession = null;
    window.removeEventListener('resize', resizeMirror);
    overlay.hidden = true;
    document.body.style.overflow = '';
    throw error;
  }
}
