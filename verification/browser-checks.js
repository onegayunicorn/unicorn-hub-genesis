// Real, non-destructive browser capability checks. "info" means a native or
// optional capability cannot be proven by this page; it is not a passing test.

function webglCheck() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    if (!gl) return 'fail';
    const extension = gl.getExtension('WEBGL_lose_context');
    extension?.loseContext();
    return 'pass';
  } catch { return 'fail'; }
}

export async function runBrowserChecks() {
  const secure = window.isSecureContext;
  let serviceWorker = 'fail';
  try { serviceWorker = 'serviceWorker' in navigator ? 'pass' : 'fail'; }
  catch { serviceWorker = 'fail'; }
  return [
    { key: 'secureContext', status: secure ? 'pass' : 'fail' },
    { key: 'webgl', status: webglCheck() },
    { key: 'screenCapture', status: secure && navigator.mediaDevices?.getDisplayMedia ? 'pass' : 'warn' },
    { key: 'gamepad', status: typeof navigator.getGamepads === 'function' ? 'pass' : 'warn' },
    { key: 'deviceOrientation', status: typeof DeviceOrientationEvent !== 'undefined' ? 'pass' : 'warn' },
    { key: 'fullscreen', status: document.documentElement.requestFullscreen ? 'pass' : 'warn' },
    { key: 'serviceWorker', status: serviceWorker },
    { key: 'overlayDom', status: document.querySelector('#vrEyeLeft') && document.querySelector('#vrEyeRight') && document.querySelector('#vrTogglePanel') ? 'pass' : 'fail' },
    { key: 'androidBridge', status: window.AndroidInterface?.exitVR ? 'pass' : 'info' },
    { key: 'systemPersistence', status: 'info' },
  ];
}

export function browserReport(results) {
  return results.map((result) => `${result.key}: ${result.status}`).join('\n');
}
