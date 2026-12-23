// Built-in miniapp translations take priority. The fetched English catalog is
// a fallback for the same static files when hosted independently on Pages.

let catalog = null;
let catalogPromise = null;

function lookup(key, values) {
  const value = key.split('.').reduce((current, part) => current?.[part], catalog);
  if (typeof value !== 'string') return key;
  return value.replace(/\{(\w+)\}/g, (match, name) => String(values?.[name] ?? match));
}

export function t(key, values) {
  try {
    if (window.miniappI18n?.t) {
      const translated = window.miniappI18n.t(key, values);
      if (translated && translated !== key) return translated;
    }
  } catch { /* use local catalog */ }
  return lookup(key, values);
}

export async function initI18n() {
  if (!catalogPromise) {
    catalogPromise = fetch('locales/en.json', { cache: 'no-store' })
      .then((response) => { if (!response.ok) throw new Error('Catalog unavailable'); return response.json(); })
      .then((data) => { catalog = data; })
      .catch(() => { catalog = null; });
  }
  await catalogPromise;
  const apply = () => {
    document.querySelectorAll('[data-i18n]').forEach((element) => {
      element.textContent = t(element.dataset.i18n);
    });
    const attributes = [
      ['placeholder', 'i18nPlaceholder'],
      ['title', 'i18nTitle'],
      ['alt', 'i18nAlt'],
      ['aria-label', 'i18nAriaLabel'],
    ];
    for (const [attribute, datasetKey] of attributes) {
      document.querySelectorAll(`[data-i18n-${attribute}]`).forEach((element) => {
        element.setAttribute(attribute, t(element.dataset[datasetKey]));
      });
    }
    try { document.documentElement.lang = window.miniappI18n?.getContext?.().resolvedLocale || 'en'; }
    catch { document.documentElement.lang = 'en'; }
  };
  apply();
  return t;
}
