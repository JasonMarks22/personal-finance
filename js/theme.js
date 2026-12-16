/* Light / dark / automatic colour choice, remembered on this device.
   Loaded in <head> so the page never flashes the wrong colours. */
'use strict';
window.Theme = (() => {
  const KEY = 'pf-theme';
  const get = () => { try { const t = localStorage.getItem(KEY); return t === 'light' || t === 'dark' ? t : 'auto'; } catch (e) { return 'auto'; } };
  function apply(t) {
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
    else delete document.documentElement.dataset.theme;
    document.querySelectorAll('[data-theme-choice]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === t)));
  }
  function set(t) {
    try { if (t === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch (e) { /* private mode: still applies for this visit */ }
    apply(t);
  }
  const switchHtml = () => `<div class="theme-switch" role="group" aria-label="Colours">
    ${[['light', 'Light'], ['dark', 'Dark'], ['auto', 'Automatic']].map(([v, l]) => `<button type="button" data-theme-choice="${v}" aria-pressed="${get() === v}" ${v === 'auto' ? 'title="Match this device\'s setting"' : ''}>${l}</button>`).join('')}
  </div>`;
  apply(get());
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-theme-choice]');
    if (b) set(b.dataset.themeChoice);
  });
  document.addEventListener('DOMContentLoaded', () => apply(get()));
  return { get, set, switchHtml };
})();
