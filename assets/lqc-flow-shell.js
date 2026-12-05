(function () {
  'use strict';

  const root = new URL('../', document.currentScript.src);
  const query = new URLSearchParams(location.search);
  const screen = document.body.dataset.flowScreen;
  const current = screen === 'network' ? (query.get('view') === 'space' ? 'space' : 'creator') : screen;
  const launchpad = 'lqc-system-e2e-32-stage114-d/app/';
  const destinations = [
    ['dex', 'dex/app/index.html', '마켓', 'Markets'],
    ['router', 'dex/app/router2-best-route-preflight-testnet.html', '사전검증', 'Preflight'],
    ['futures', 'lqc-system-e2e-32-stage114-a/app/futures.html', '선물', 'Futures'],
    ['lending', 'lqc-system-e2e-32-stage114-c/app/lending.html', '대출', 'Lending'],
    ['wallet', 'lqc-system-e2e-32-stage114-c/app/wallet.html', '지갑', 'Wallet'],
    ['portfolio', 'lqc-system-e2e-32-stage114-c/app/portfolio.html', '포트폴리오', 'Portfolio'],
    ['launchpad', launchpad + 'launchpad.html', '런치패드', 'Launchpad'],
    ['creator', launchpad + 'network.html?view=creator', 'Creator', 'Creator'],
    ['space', launchpad + 'network.html?view=space', 'Space', 'Space'],
  ];

  let project = query.get('project');
  const header = document.querySelector('[data-flow-header]');
  const language = header.querySelector('.flow-language') || document.createElement('select');
  if (!language.id) {
    language.id = 'language';
    language.className = 'flow-language';
    language.innerHTML = '<option value="ko">한국어</option><option value="en">English</option>';
  }
  header.innerHTML = `
    <div class="flow-shell-row">
      <a class="flow-brand" data-flow-home><img alt="" width="32" height="32"> <strong>LQC FLOW</strong></a>
      <div class="flow-preferences">
        <details class="flow-menu">
          <summary></summary>
          <nav class="flow-menu-links" data-flow-navigation></nav>
        </details>
        <span data-flow-language-slot></span>
        <button class="flow-toggle" type="button" data-theme-toggle aria-label="다크 모드" aria-pressed="false">
          <span class="flow-moon" aria-hidden="true">☾</span><span class="flow-sun" aria-hidden="true">☀</span>
        </button>
      </div>
    </div>`;
  const brand = header.querySelector('.flow-brand');
  brand.querySelector('img').src = new URL('lqc-token-symbol.png', root);
  header.querySelector('[data-flow-language-slot]').replaceWith(language);
  const menu = header.querySelector('details');
  const summary = menu.querySelector('summary');
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.open) {
      menu.open = false;
      summary.focus();
    }
  });

  function render() {
    const korean = document.documentElement.lang === 'ko';
    summary.textContent = korean ? '메뉴' : 'Menu';
    language.setAttribute('aria-label', korean ? '언어' : 'Language');

    function target(path) {
      const url = new URL(path, root);
      if (typeof project === 'string' && /^[1-9]\d{0,77}$/.test(project)) url.searchParams.set('project', project);
      return url.href;
    }

    brand.href = target(destinations[0][1]);
    for (const nav of document.querySelectorAll('[data-flow-navigation]')) {
      nav.setAttribute('aria-label', korean ? 'LQC 서비스' : 'LQC services');
      nav.replaceChildren(...destinations.map(([id, path, ko, en]) => {
        const link = document.createElement('a');
        link.href = target(path);
        link.textContent = korean ? ko : en;
        link.dataset.flowDestination = id;
        if (current === id) link.setAttribute('aria-current', 'page');
        return link;
      }));
    }
  }

  render();
  window.addEventListener('lqc:localechange', render);
  window.addEventListener('lqc:projectchange', event => {
    project = event.detail;
    render();
  });

  document.addEventListener('DOMContentLoaded', () => {
    const footer = document.createElement('footer');
    footer.className = 'flow-footer';
    const links = document.createElement('nav');
    links.className = 'flow-footer-links';
    links.dataset.flowNavigation = '';
    footer.append(links);
    document.body.append(footer);

    if (screen === 'router') {
      const locale = window.LQCI18N;
      language.value = locale.getLocale();
      language.addEventListener('change', () => {
        for (const node of document.querySelectorAll('main code[data-i18n], #status[data-i18n]')) {
          if (node.textContent !== locale.t(node.dataset.i18n)) delete node.dataset.i18n;
        }
        locale.setLocale(language.value);
      });
    }
    render();
  });

  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    try {
      const saved = localStorage.getItem('lqc-flow-locale');
      if ((saved === 'en' || saved === 'ko') && language.value !== saved) {
        language.value = saved;
        language.dispatchEvent(new Event('change'));
      }
    } catch {
      // The current selection remains visible when storage is unavailable.
    }
  });
})();
