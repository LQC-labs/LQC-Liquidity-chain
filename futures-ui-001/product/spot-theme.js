(() => {
  'use strict';

  const root = document.documentElement;
  const storageKey = 'lqc-spot-theme';
  const preference = matchMedia('(prefers-color-scheme: dark)');
  let chosen;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'dark' || saved === 'light') chosen = saved;
  } catch {
    // The theme remains available when embedded storage is unavailable.
  }

  function applyTheme() {
    const theme = chosen ?? (preference.matches ? 'dark' : 'light');
    root.dataset.spotTheme = theme;
    document.getElementById('spotTheme')?.setAttribute('aria-pressed', String(theme === 'dark'));
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#101a20' : '#f3f8f6');
  }

  applyTheme();
  preference.addEventListener('change', applyTheme);
  document.addEventListener('DOMContentLoaded', () => {
    applyTheme();
    document.getElementById('spotTheme').addEventListener('click', () => {
      chosen = root.dataset.spotTheme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(storageKey, chosen); } catch {}
      applyTheme();
    });
  });
})();
