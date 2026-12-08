(function () {
  'use strict';

  const root = document.documentElement;
  const key = 'lqc-flow-theme';
  const systemTheme = () => window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const isTheme = value => value === 'light' || value === 'dark';

  function readPreference() {
    try {
      const value = localStorage.getItem(key);
      if (isTheme(value)) return value;
    } catch {
      // Storage may be unavailable in an embedded wallet browser.
    }
    return systemTheme();
  }

  function apply(theme) {
    root.dataset.theme = theme;
    const dark = theme === 'dark';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#101113' : '#ffffff';
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      const label = root.lang === 'ko' ? '다크 모드' : 'Dark mode';
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(dark));
      button.title = label;
    });
  }

  apply(readPreference());
  document.addEventListener('DOMContentLoaded', () => {
    apply(root.dataset.theme);
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      button.addEventListener('click', () => {
        const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
        try {
          localStorage.setItem(key, next);
        } catch {
          // Keep the current page usable when preference storage is unavailable.
        }
        apply(next);
      });
    });
  });
  window.addEventListener('lqc:localechange', () => apply(root.dataset.theme));
  window.addEventListener('pageshow', event => {
    if (event.persisted) apply(readPreference());
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(readPreference());
  });
})();
