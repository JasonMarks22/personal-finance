/* Light / dark / automatic colour choice, remembered on this device.
   Loaded in <head> so the page never flashes the wrong colours. */
'use strict';
window.Theme = (() => {
  const KEY = 'pf-theme';
  const ICONS = {
    light: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="currentColor"/><g stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3.05 3.05l1.13 1.13M11.82 11.82l1.13 1.13M3.05 12.95l1.13-1.13M11.82 4.18l1.13-1.13"/></g></svg>',
    dark: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.6 10.2A6 6 0 0 1 5.8 2.4a6 6 0 1 0 7.8 7.8z" fill="currentColor"/></svg>',
    auto: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/></svg>',
  };
  const CHOICES = [['light', 'Light'], ['dark', 'Dark'], ['auto', 'Auto']];
  const get = () => { try { const t = localStorage.getItem(KEY); return t === 'light' || t === 'dark' ? t : 'auto'; } catch (e) { return 'auto'; } };

  function apply(t) {
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
    else delete document.documentElement.dataset.theme;
    document.querySelectorAll('.theme-switch').forEach(s => { s.dataset.active = t; });
    document.querySelectorAll('[data-theme-choice]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === t)));
  }
  function set(t) {
    try { if (t === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch (e) { /* private browsing: still applies for this visit */ }
    apply(t);
  }
  const switchHtml = () => {
    const cur = get();
    return `<div class="theme-switch" role="group" aria-label="Colours" data-active="${cur}">
      <span class="theme-thumb" aria-hidden="true"></span>
      ${CHOICES.map(([v, l]) => `<button type="button" data-theme-choice="${v}" aria-pressed="${cur === v}" title="${v === 'auto' ? 'Match this device\'s setting' : `${l} colours`}">${ICONS[v]}<span>${l}</span></button>`).join('')}
    </div>`;
  };

  apply(get());
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-theme-choice]');
    if (b) set(b.dataset.themeChoice);
  });
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-theme-slot]').forEach(el => { el.outerHTML = switchHtml(); });
    apply(get());
  });
  return { get, set, switchHtml };
})();
