export function initComfort({ store, toast, t }) {
  const dialog = document.querySelector('#vrSafetyDialog');
  const continueButton = document.querySelector('#safetyContinueBtn');
  const cancelButton = document.querySelector('#safetyCancelBtn');
  let accepted = false;
  let pendingResolve = null;
  let sessionTimer = null;

  async function loadConsent() {
    try { accepted = (await store.get('vrSafetyAccepted')) === 'true'; }
    catch { accepted = false; }
  }

  function closeDialog(value) {
    if (dialog) dialog.hidden = true;
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve?.(value);
  }

  continueButton?.addEventListener('click', async () => {
    accepted = true;
    try { await store.set('vrSafetyAccepted', 'true'); } catch { /* consent still applies for this session */ }
    closeDialog(true);
  });
  cancelButton?.addEventListener('click', () => closeDialog(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && dialog && !dialog.hidden) closeDialog(false);
  });

  return {
    async requestVrEntry() {
      if (accepted) return true;
      if (!dialog || pendingResolve) return false;
      dialog.hidden = false;
      continueButton?.focus();
      return new Promise((resolve) => { pendingResolve = resolve; });
    },
    apply(settings) {
      const stage = document.querySelector('#playerStage');
      if (stage) stage.classList.toggle('has-vignette', settings?.vignette === true);
      document.documentElement.classList.toggle('comfort-reduced-motion', settings?.reducedMotion !== false);
    },
    startSession(minutes = 20) {
      clearTimeout(sessionTimer);
      sessionTimer = setTimeout(() => toast(t('app.sessionReminder')), Math.max(1, Number(minutes) || 20) * 60 * 1000);
    },
    stopSession() {
      clearTimeout(sessionTimer);
      sessionTimer = null;
    },
    async ready() { await loadConsent(); },
  };
}
