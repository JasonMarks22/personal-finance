/* Personal Finance Hub: budget maker & tracker, statement import, net worth. */
/* global Cloud, Importers, Cat */
'use strict';

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const pad = n => String(n).padStart(2, '0');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const thisMonth = () => localDate().slice(0, 7);
const round2 = n => Math.round(n * 100) / 100;
function addMonths(mk, n) {
  const [y, m] = mk.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
function monthLabel(mk, short) {
  const [y, m] = mk.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString(undefined, short ? { month: 'short' } : { month: 'long', year: 'numeric' });
}
function money(n, whole) {
  return new Intl.NumberFormat(undefined, {
    style: 'currency', currency: state.settings.currency || 'USD',
    minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
  }).format(n || 0);
}
function daysSince(iso) { return iso ? (Date.now() - new Date(iso).getTime()) / 86400000 : Infinity; }

const ASSET_GROUPS = ['Cash', 'Investments', 'Retirement', 'Property', 'Vehicle', 'Other'];
const LIAB_GROUPS = ['Credit card', 'Mortgage', 'Auto loan', 'Student loan', 'Personal loan', 'Other'];
const CAT_TYPES = [['expense', 'Spending'], ['savings', 'Savings'], ['income', 'Income'], ['transfer', 'Transfer (left out of totals)']];

// ---------- state ----------
function defaultState() {
  return {
    version: 1,
    settings: { currency: 'USD', expectedIncome: 0 },
    categories: Cat.defaultCategories(),
    rules: [],
    transactions: [],
    accounts: [],
    snapshots: [],
    imports: [],
    lastExport: null,
    savedAt: null,
  };
}
function migrate(s) {
  const d = defaultState();
  if (!s || typeof s !== 'object' || Array.isArray(s)) return d;
  const out = Object.assign(d, s, { settings: Object.assign(d.settings, typeof s.settings === 'object' && s.settings ? s.settings : {}) });
  // Defend against malformed or hand-edited backups.
  for (const k of ['categories', 'rules', 'transactions', 'accounts', 'snapshots', 'imports']) {
    if (!Array.isArray(out[k])) out[k] = defaultState()[k];
  }
  out.transactions = out.transactions.filter(t => t && typeof t.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date) && isFinite(t.amount))
    .map(t => ({ ...t, desc: String(t.desc || ''), category: String(t.category || 'Uncategorized'), amount: +t.amount }));
  out.categories = out.categories.filter(c => c && typeof c.name === 'string' && ['income', 'expense', 'savings', 'transfer'].includes(c.type));
  if (!out.categories.some(c => c.name === 'Uncategorized')) out.categories.push({ name: 'Uncategorized', type: 'expense', budget: 0 });
  out.accounts = out.accounts.filter(a => a && typeof a.name === 'string' && (a.kind === 'asset' || a.kind === 'liability'));
  out.rules = out.rules.filter(r => r && typeof r.match === 'string' && r.match && typeof r.category === 'string');
  if (!/^[A-Z]{3}$/.test(out.settings.currency)) out.settings.currency = 'USD';
  return out;
}

let state = defaultState();
let user = null; // signed-in Supabase user
let guest = false; // using the app without an account: data stays in this browser only
const GUEST_KEY = 'pf-guest-data';
const inApp = () => !!(user || guest);
const freshUi = () => ({ view: 'dashboard', month: thisMonth(), filter: { q: '', cat: '', month: '' }, pending: null, queue: [], suggestion: null, justImported: 0, lastAccount: '' });
let ui = freshUi();

const hasData = s => !!(s && ((Array.isArray(s.transactions) && s.transactions.length) || (Array.isArray(s.accounts) && s.accounts.length)));
function loadGuest() {
  try { return JSON.parse(localStorage.getItem(GUEST_KEY)); } catch (e) { return null; }
}
function clearGuest() {
  try { localStorage.removeItem(GUEST_KEY); } catch (e) { /* nothing stored */ }
}
// Signed in: save to the account. Without an account: keep a copy in this browser.
function persist() {
  if (user) { Cloud.save(state); return; }
  if (!guest) return;
  try {
    if (hasData(state) || state.rules.length) localStorage.setItem(GUEST_KEY, JSON.stringify(state));
    else clearGuest();
  } catch (e) {
    toast('This browser won\'t keep your data. Create an account to save it.');
  }
}
function save() { persist(); render(); }

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), 4000);
}

// ---------- calculations ----------
const catType = name => (state.categories.find(c => c.name === name) || { type: 'expense' }).type;
const monthsWithData = () => [...new Set(state.transactions.map(t => t.date.slice(0, 7)))].sort();

function totalsFor(mk) {
  let income = 0, spending = 0, saving = 0;
  const byCat = {};
  for (const t of state.transactions) {
    if (!t.date.startsWith(mk)) continue;
    const ty = catType(t.category);
    if (ty === 'transfer') continue;
    if (ty === 'income') { income += t.amount; continue; }
    byCat[t.category] = (byCat[t.category] || 0) - t.amount;
    if (ty === 'savings') saving -= t.amount; else spending -= t.amount;
  }
  return { income, spending, saving, byCat };
}

function netWorth() {
  let assets = 0, liabilities = 0;
  for (const a of state.accounts) {
    if (a.kind === 'asset') assets += +a.balance || 0; else liabilities += +a.balance || 0;
  }
  return { assets, liabilities, net: assets - liabilities };
}

function snapshotNetWorth() {
  const row = { date: localDate(), ...netWorth() };
  const s = state.snapshots.find(x => x.date === row.date);
  if (s) Object.assign(s, row); else state.snapshots.push(row);
  state.snapshots.sort((a, b) => a.date.localeCompare(b.date));
}

// Average the last (up to) 3 complete months of spending into a budget.
function suggestBudget() {
  let months = monthsWithData();
  if (months.length > 1 && months[months.length - 1] === thisMonth()) months.pop();
  months = months.slice(-3);
  if (!months.length) return null;
  const sums = {};
  let income = 0;
  for (const mk of months) {
    const t = totalsFor(mk);
    income += t.income;
    for (const [c, v] of Object.entries(t.byCat)) sums[c] = (sums[c] || 0) + v;
  }
  const rows = state.categories
    .filter(c => c.type === 'expense' || c.type === 'savings')
    .map(c => {
      const avg = Math.max(0, (sums[c.name] || 0) / months.length);
      return { name: c.name, current: +c.budget || 0, avg, suggested: avg > 0 ? Math.ceil(avg / 10) * 10 : 0 };
    })
    .filter(r => r.suggested || r.current);
  return { months, income: Math.round(income / months.length), rows };
}

function fingerprint(account, t) {
  return `${account}|${t.date}|${t.amount.toFixed(2)}|${Cat.norm(t.desc)}`;
}
// Adds an occurrence counter so two genuine identical purchases on the same day both import.
function withFingerprints(txs, account) {
  const seen = {};
  return txs.map(t => {
    const base = fingerprint(account, t);
    seen[base] = (seen[base] || 0) + 1;
    return { ...t, fp: `${base}#${seen[base]}` };
  });
}

// ---------- shared bits ----------
function catOptions(selected, { includeAll } = {}) {
  return (includeAll ? '<option value="">All categories</option>' : '') +
    state.categories.map(c => `<option ${c.name === selected ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
}
function monthNav() {
  return `<div class="month-nav">
    <button class="icon-btn" data-action="month-prev" aria-label="Previous month" title="Previous month">‹</button>
    <strong>${monthLabel(ui.month)}</strong>
    <button class="icon-btn" data-action="month-next" aria-label="Next month" title="Next month">›</button>
  </div>`;
}
function bar(pct, over) {
  return `<div class="bar ${over ? 'over' : ''}"><span style="width:${Math.min(100, Math.max(0, pct))}%"></span></div>`;
}

function banner() {
  if (guest) {
    return hasData(state) ? `<div class="banner"><span>You're using the app without an account, so your data is kept only in this browser. Create a free account to save it and open it on any device.</span>
      <span class="actions"><button class="btn primary" data-action="show-auth" data-mode="signup">Create account</button><button class="btn" data-action="show-auth" data-mode="signin">Sign in</button></span></div>` : '';
  }
  const st = Cloud.status();
  if (st === 'conflict') {
    return `<div class="banner warn" role="alert"><span>Your data was changed in another tab or on another device. Reload to get the latest version. Your most recent change here was not saved.</span>
      <button class="btn primary" data-action="reload">Reload</button></div>`;
  }
  if (st === 'error' || st === 'offline') {
    return `<div class="banner warn" role="alert"><span>${st === 'offline' ? 'You are offline.' : 'Saving failed.'} Your changes will save when the connection is back. Keep this tab open.</span></div>`;
  }
  if (hasData(state) && daysSince(state.lastExport) > 30) {
    return `<div class="banner"><span>Your data is safely saved to your account. Once a month it's worth also downloading a backup, for example into your Google Drive folder.</span>
      <button class="btn" data-action="export">Download backup</button></div>`;
  }
  return '';
}

// ---------- views ----------
function welcome() {
  return `<section class="welcome">
    <h1>Start with one bank statement</h1>
    <p>Import a statement and the app sorts your transactions into categories, builds a budget from what you actually spend, and keeps track of your net worth.</p>
    <ol class="steps">
      <li>Download a CSV or OFX file of your transactions from your bank's website.</li>
      <li>Import it here. Each transaction gets a category automatically, and you can change any of them.</li>
      <li>Build a budget from your real spending with one click, then adjust it.</li>
    </ol>
    <div class="actions">
      <a class="btn primary" href="#import">Import a statement</a>
      <a class="btn" href="#networth">Add accounts for net worth</a>
    </div>
    <p class="muted small">${guest ? 'No account needed. Try everything first; <button class="link-btn" data-action="show-auth" data-mode="signup">create an account</button> when you want to save your data.' : 'Your data is private to your account. Only you can see it.'}</p>
  </section>`;
}

function dashboard() {
  if (!state.transactions.length && !state.accounts.length) return welcome();
  const t = totalsFor(ui.month);
  const nw = netWorth();
  const net = t.income - t.spending - t.saving;
  const rate = t.income > 0 ? Math.round(((t.income - t.spending) / t.income) * 100) : null;
  const cats = Object.entries(t.byCat).filter(([, v]) => v > 0.005).sort((a, b) => b[1] - a[1]);
  const max = cats.length ? cats[0][1] : 1;
  const recent = state.transactions.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);

  return `<header class="view-head"><h1>Dashboard</h1>${monthNav()}</header>
  <div class="sum" aria-label="${monthLabel(ui.month)} summary">
    <div class="term"><span>Income</span><strong>${money(t.income, true)}</strong></div>
    <i class="op" aria-hidden="true">−</i>
    <div class="term"><span>Spending</span><strong>${money(t.spending, true)}</strong></div>
    <i class="op" aria-hidden="true">−</i>
    <div class="term"><span>Saved and invested</span><strong>${money(t.saving, true)}</strong></div>
    <i class="op" aria-hidden="true">=</i>
    <div class="term total"><span>Left over</span><strong class="${net < 0 ? 'neg' : ''}">${money(net, true)}</strong>${rate == null ? '' : `<small>You kept ${rate}% of your income</small>`}</div>
  </div>
  <p class="sum-note">${state.accounts.length ? `Net worth <a href="#networth">${money(nw.net, true)}</a> across ${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'}.` : 'Add your accounts on the <a href="#networth">Net worth</a> page to track what you own and owe.'}</p>
  <div class="grid-2">
    <section class="card">
      <h2>Spending by category</h2>
      ${cats.length ? `<ul class="cat-list">${cats.map(([name, v]) => {
        const b = +(state.categories.find(c => c.name === name) || {}).budget || 0;
        const pct = b ? (v / b) * 100 : (v / max) * 100;
        return `<li><div class="cat-row"><span>${esc(name)}</span><span>${money(v, true)}${b ? ` <small class="muted">of ${money(b, true)}</small>` : ''}</span></div>${bar(pct, b && v > b)}</li>`;
      }).join('')}</ul>` : `<p class="muted">No spending recorded in ${monthLabel(ui.month)}.</p>`}
    </section>
    <section class="card">
      <h2>Last 6 months</h2>
      ${barChart()}
      <div class="legend"><span><i class="sw inc"></i>Income</span><span><i class="sw out"></i>Spending + saving</span></div>
    </section>
  </div>
  <section class="card">
    <div class="card-head"><h2>Recent transactions</h2><a href="#transactions">See all</a></div>
    ${recent.length ? `<div class="scroll-x"><table class="tx recent"><tbody>${recent.map(r => `<tr><td class="date">${r.date}</td><td>${esc(r.desc)}</td><td class="muted">${esc(r.category)}</td><td class="num ${r.amount < 0 ? '' : 'pos'}">${money(r.amount)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No transactions yet.</p>'}
  </section>`;
}

function barChart() {
  const months = [...Array(6)].map((_, i) => addMonths(ui.month, i - 5));
  const data = months.map(m => { const t = totalsFor(m); return { m, inc: t.income, out: t.spending + t.saving }; });
  const max = Math.max(1, ...data.flatMap(d => [d.inc, d.out]));
  const W = 560, H = 210, base = 186, top = 14, gw = W / 6, bw = Math.min(30, gw / 3);
  const h = v => (Math.max(0, v) / max) * (base - top);
  const bars = data.map((d, i) => {
    const cx = i * gw + gw / 2;
    return `<rect class="inc" x="${cx - bw - 2}" y="${base - h(d.inc)}" width="${bw}" height="${h(d.inc)}" rx="3"><title>${monthLabel(d.m)} income: ${money(d.inc, true)}</title></rect>
      <rect class="out" x="${cx + 2}" y="${base - h(d.out)}" width="${bw}" height="${h(d.out)}" rx="3"><title>${monthLabel(d.m)} spending + saving: ${money(d.out, true)}</title></rect>
      <text x="${cx}" y="${H - 4}" text-anchor="middle">${monthLabel(d.m, true)}</text>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Income and spending for the last 6 months">
    <line x1="0" x2="${W}" y1="${base}" y2="${base}" class="axis"/>${bars}</svg>`;
}

function lineChart(points) {
  if (points.length < 2) return '<p class="muted">Your trend appears here once you update balances on two or more days. Each day you change a balance saves a snapshot.</p>';
  const W = 1000, H = 240, px = 8, top = 16, bottom = 206;
  const vals = points.map(p => p.net);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo === hi) { lo -= 1; hi += 1; }
  const t0 = new Date(points[0].date).getTime(), t1 = new Date(points[points.length - 1].date).getTime();
  const x = p => px + ((new Date(p.date).getTime() - t0) / (t1 - t0 || 1)) * (W - px * 2);
  const y = v => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)},${y(p.net).toFixed(1)}`).join(' ');
  const area = `${d} L${x(points[points.length - 1]).toFixed(1)},${bottom} L${x(points[0]).toFixed(1)},${bottom} Z`;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Net worth over time">
    <path d="${area}" class="area"/><path d="${d}" class="line"/>
    ${points.map(p => `<circle cx="${x(p).toFixed(1)}" cy="${y(p.net).toFixed(1)}" r="3" class="dot"><title>${p.date}: ${money(p.net, true)}</title></circle>`).join('')}
    <text x="${px}" y="${H - 6}">${points[0].date}</text><text x="${W - px}" y="${H - 6}" text-anchor="end">${points[points.length - 1].date}</text>
  </svg>`;
}

function filteredTx() {
  const q = ui.filter.q.trim().toLowerCase();
  return state.transactions
    .filter(t => (!ui.filter.month || t.date.startsWith(ui.filter.month)) &&
      (!ui.filter.cat || t.category === ui.filter.cat) &&
      (!q || t.desc.toLowerCase().includes(q) || (t.account || '').toLowerCase().includes(q)))
    .sort((a, b) => b.date.localeCompare(a.date));
}

function txTable() {
  const list = filteredTx();
  if (!state.transactions.length) return '<div class="empty"><p>No transactions yet.</p><a class="btn primary" href="#import">Import a statement</a></div>';
  if (!list.length) return '<div class="empty"><p>No transactions match these filters.</p><button class="btn" data-action="clear-filters">Clear filters</button></div>';
  const shown = list.slice(0, 500);
  const sum = list.reduce((s, t) => s + t.amount, 0);
  return `<table class="tx">
    <thead><tr><th>Date</th><th>Description and account</th><th>Category</th><th class="num">Amount</th><th><span class="sr">Delete</span></th></tr></thead>
    <tbody>${shown.map(t => `<tr>
      <td class="date"><input class="cell date" type="date" required data-tx="${t.id}" data-field="date" value="${t.date}" aria-label="Date"></td>
      <td><input class="cell" data-tx="${t.id}" data-field="desc" value="${esc(t.desc)}" aria-label="Description">
        <input class="cell sub" data-tx="${t.id}" data-field="account" value="${esc(t.account || '')}" placeholder="Account" aria-label="Account for ${esc(t.desc)}"></td>
      <td><select class="cell" data-tx-cat="${t.id}" aria-label="Category for ${esc(t.desc)}">${catOptions(t.category)}</select></td>
      <td class="num"><input class="cell num ${t.amount < 0 ? '' : 'pos'}" type="number" step="0.01" required data-tx="${t.id}" data-field="amount" value="${t.amount.toFixed(2)}" aria-label="Amount for ${esc(t.desc)}, negative for money out"></td>
      <td class="act"><button class="icon-btn subtle" data-action="del-tx" data-id="${t.id}" aria-label="Delete transaction ${esc(t.desc)}" title="Delete transaction">✕</button></td>
    </tr>`).join('')}</tbody>
  </table>
  <p class="muted small table-foot">Showing ${shown.length} of ${list.length}. Net total ${money(sum)}. Click any field to change it. Money out is negative.</p>`;
}

function transactionsView() {
  const months = monthsWithData().reverse();
  return `<header class="view-head"><h1>Transactions</h1><span class="muted">${state.transactions.length} total</span></header>
  <div class="card filters">
    <label>Search<input type="search" id="tx-q" value="${esc(ui.filter.q)}" placeholder="Merchant or account"></label>
    <label>Month<select data-filter="month"><option value="">All months</option>${months.map(m => `<option value="${m}" ${m === ui.filter.month ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}</select></label>
    <label>Category<select data-filter="cat">${catOptions(ui.filter.cat, { includeAll: true })}</select></label>
  </div>
  <details class="card">
    <summary>Add a transaction by hand</summary>
    <form id="add-tx" class="row-form">
      <label>Date<input type="date" name="date" value="${localDate()}" required></label>
      <label class="grow">Description<input name="desc" required placeholder="e.g. Farmers market"></label>
      <label>Amount<input name="amount" type="number" step="0.01" min="0" required placeholder="0.00"></label>
      <label>Type<select name="dir"><option value="out">Money out</option><option value="in">Money in</option></select></label>
      <label>Category<select name="category">${catOptions('Uncategorized')}</select></label>
      <button class="btn primary">Add transaction</button>
    </form>
  </details>
  <p class="muted small">Change a category and every other transaction from the same merchant moves with it. Future imports remember the choice.</p>
  <div class="card table-wrap" id="tx-table">${txTable()}</div>`;
}

function importView() {
  if (ui.pending) return importPreview();
  const done = ui.justImported ? `<div class="card success">
      <p><b>Imported ${ui.justImported} transactions.</b> Next, turn your history into a budget.</p>
      <div class="actions"><button class="btn primary" data-action="auto-budget-go">Build my budget</button><a class="btn" href="#transactions">Review categories</a></div>
    </div>` : '';
  return `<header class="view-head"><h1>Import bank statements</h1></header>
  ${done}
  <section class="card">
    <p>On your bank's website, look for <b>Download transactions</b> or <b>Export</b> and choose <b>CSV</b>, <b>OFX</b>, <b>QFX</b> or <b>Quicken</b>. Credit card statements work too. You can pick several files at once. Transactions you've already imported are skipped.</p>
    <label class="field">Account name (optional)<input id="imp-account" value="${esc(ui.lastAccount)}" placeholder="e.g. Chase Checking"></label>
    <label class="drop" id="drop">
      <input type="file" id="imp-file" accept=".csv,.ofx,.qfx,.qbo,.txt" multiple>
      <strong>Choose statement files</strong><span class="muted">or drop them here (CSV, OFX, QFX)</span>
    </label>
    <p class="muted small">PDF statements can't be read. Almost every bank offers a CSV download next to the PDF.</p>
  </section>
  ${state.imports.length ? `<section class="card"><h2>Past imports</h2><div class="scroll-x"><table class="tx"><tbody>${state.imports.slice().reverse().slice(0, 20).map(i => `<tr><td class="date">${i.date}</td><td>${esc(i.file)}<small class="muted block">${esc(i.account)}</small></td><td class="muted">${i.from ? `${i.from} to ${i.to}` : ''}</td><td class="num">${i.count} added</td><td class="act">${i.id ? `<button class="btn" data-action="del-import" data-id="${esc(i.id)}" aria-label="Remove the transactions from ${esc(i.file)}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table></div></section>` : ''}`;
}

function importPreview() {
  const p = ui.pending;
  const { txs, skipped } = Importers.build(p);
  const rows = withFingerprints(txs, p.account);
  const existing = new Set(state.transactions.map(t => t.fp));
  const fresh = rows.filter(r => !existing.has(r.fp));
  const header = p.kind === 'csv' ? (p.headerIndex >= 0 ? p.rows[p.headerIndex] : p.rows[0].map((_, i) => `Column ${i + 1}`)) : [];
  const colSelect = (key, label) => `<label>${label}<select data-map="${key}"><option value="-1">(none)</option>${header.map((h, i) => `<option value="${i}" ${p.map[key] === i ? 'selected' : ''}>${esc(h || `Column ${i + 1}`)}</option>`).join('')}</select></label>`;
  const inSum = fresh.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0);
  const outSum = fresh.filter(t => t.amount < 0).reduce((s, t) => s - t.amount, 0);

  return `<header class="view-head"><h1>Check the import</h1><span class="muted">${esc(p.fileName)}${ui.queue.length ? `, then ${ui.queue.length} more file${ui.queue.length === 1 ? '' : 's'}` : ''}</span></header>
  <section class="card">
    <div class="row-form">
      <label class="grow">Account name<input data-pending="account" value="${esc(p.account)}"></label>
      ${p.kind === 'csv' ? `<label>Date format<select data-pending="dmy"><option value="0" ${!p.dmy ? 'selected' : ''}>Month/Day/Year</option><option value="1" ${p.dmy ? 'selected' : ''}>Day/Month/Year</option></select></label>` : ''}
      <label class="check"><input type="checkbox" data-pending="flip" ${p.flip ? 'checked' : ''}> Flip signs</label>
    </div>
    ${p.kind === 'csv' ? `<details ${p.map.date < 0 || (p.map.amount < 0 && p.map.debit < 0 && p.map.credit < 0) ? 'open' : ''}><summary>Columns (detected automatically)</summary>
      <div class="row-form">${colSelect('date', 'Date')}${colSelect('desc', 'Description')}${colSelect('amount', 'Amount')}${colSelect('debit', 'Money out')}${colSelect('credit', 'Money in')}</div>
      <p class="muted small">Use Amount for a single +/- column, or Money out and Money in when your bank splits them.</p></details>` : ''}
    <p class="summary-line"><b>${fresh.length} new</b> transactions, ${rows.length - fresh.length} already imported${skipped ? `, ${skipped} rows skipped because they had no date or amount` : ''}. Money in <span class="pos">${money(inSum)}</span>, money out ${money(outSum)}.</p>
    <p class="muted small">Purchases should show as negative amounts. If they look positive, tick <b>Flip signs</b>.</p>
  </section>
  <section class="card table-wrap">
    <table class="tx"><thead><tr><th>Date</th><th>Description</th><th>Category (auto)</th><th class="num">Amount</th><th></th></tr></thead>
    <tbody>${rows.slice(0, 25).map(r => `<tr class="${existing.has(r.fp) ? 'dupe' : ''}"><td class="date">${r.date}</td><td>${esc(r.desc)}</td><td class="muted">${esc(Cat.categorize(r.desc, r.amount, state.rules))}</td><td class="num ${r.amount < 0 ? '' : 'pos'}">${money(r.amount)}</td><td class="muted small">${existing.has(r.fp) ? 'Already imported' : ''}</td></tr>`).join('')}</tbody></table>
    ${rows.length > 25 ? `<p class="muted small table-foot">First 25 of ${rows.length} rows</p>` : ''}
  </section>
  <div class="actions sticky">
    <button class="btn primary" data-action="do-import" ${fresh.length ? '' : 'disabled'}>Import ${fresh.length} transactions</button>
    <button class="btn" data-action="skip-import">${ui.queue.length ? 'Skip this file' : 'Cancel'}</button>
  </div>`;
}

function budgetView() {
  const t = totalsFor(ui.month);
  const cats = state.categories.filter(c => c.type === 'expense' || c.type === 'savings');
  const budgeted = cats.reduce((s, c) => s + (+c.budget || 0), 0);
  const expInc = +state.settings.expectedIncome || 0;
  const left = expInc - budgeted;
  const spentTotal = t.spending + t.saving;
  const s = ui.suggestion;

  const suggestion = s ? `<section class="card highlight">
      <div class="card-head"><h2>Suggested budget</h2><span class="muted small">Average of ${s.months.map(m => monthLabel(m, true)).join(', ')}</span></div>
      <p>Average monthly income: <b>${money(s.income, true)}</b>. Each amount is your average spending, rounded up to the next ${money(10, true)}.</p>
      <div class="scroll-x"><table class="tx"><thead><tr><th>Category</th><th class="num">Avg spent</th><th class="num">Current</th><th class="num">Suggested</th></tr></thead>
      <tbody>${s.rows.map(r => `<tr><td>${esc(r.name)}</td><td class="num muted">${money(r.avg, true)}</td><td class="num muted">${money(r.current, true)}</td><td class="num"><b>${money(r.suggested, true)}</b></td></tr>`).join('')}</tbody></table></div>
      <div class="actions"><button class="btn primary" data-action="apply-suggestion">Use this budget</button><button class="btn" data-action="dismiss-suggestion">Dismiss</button></div>
    </section>` : '';

  const others = state.categories.filter(c => c.type === 'income' || c.type === 'transfer');
  const nameCell = c => Cat.PROTECTED.includes(c.name)
    ? `<span title="Built-in category, used by automatic sorting">${esc(c.name)}</span>`
    : `<input class="cell" data-cat-name="${esc(c.name)}" value="${esc(c.name)}" required aria-label="Name of category ${esc(c.name)}">`;
  const typeCell = c => Cat.PROTECTED.includes(c.name) ? '' : `<select class="cell sub" data-cat-type="${esc(c.name)}" aria-label="Type of category ${esc(c.name)}">${CAT_TYPES.map(([v, l]) => `<option value="${v}" ${v === c.type ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const delCell = c => Cat.PROTECTED.includes(c.name) ? '' : `<button class="icon-btn subtle" data-action="del-cat" data-name="${esc(c.name)}" aria-label="Delete category ${esc(c.name)}" title="Delete category">✕</button>`;

  return `<header class="view-head"><h1>Budget</h1>${monthNav()}</header>
  ${suggestion}
  <div class="sum" aria-label="Budget for ${monthLabel(ui.month)}">
    <div class="term"><span>Expected income</span><input class="term-input" type="number" min="0" step="10" data-setting="expectedIncome" value="${expInc || ''}" placeholder="0" aria-label="Expected monthly income"><small>${money(t.income, true)} received so far</small></div>
    <i class="op" aria-hidden="true">−</i>
    <div class="term"><span>Budgeted</span><strong>${money(budgeted, true)}</strong><small>${money(spentTotal, true)} spent so far</small></div>
    <i class="op" aria-hidden="true">=</i>
    <div class="term total"><span>${left >= 0 ? 'Left to assign' : 'Budgeted more than income by'}</span><strong class="${left < 0 ? 'neg' : ''}">${money(Math.abs(left), true)}</strong></div>
  </div>
  <div class="actions">
    <button class="btn" data-action="auto-budget" ${state.transactions.length ? '' : 'disabled'}>Build budget from my spending</button>
    <span class="muted small">Uses the average of your last 3 full months. You can review it before anything changes.</span>
  </div>
  <section class="card table-wrap">
    <table class="tx budget">
      <thead><tr><th>Category</th><th class="num">Budget</th><th class="num">Spent</th><th class="num">Remaining</th><th class="progress-col">Progress</th><th><span class="sr">Delete</span></th></tr></thead>
      <tbody>${cats.map(c => {
        const spent = t.byCat[c.name] || 0;
        const b = +c.budget || 0;
        const rem = b - spent;
        const pct = b ? (spent / b) * 100 : (spent > 0 ? 100 : 0);
        return `<tr>
          <td><div class="cat-cell">${nameCell(c)}${typeCell(c)}</div></td>
          <td class="num"><input class="cell num" type="number" min="0" step="5" data-budget="${esc(c.name)}" value="${b || ''}" placeholder="0" aria-label="Budget for ${esc(c.name)}"></td>
          <td class="num">${money(spent, true)}</td>
          <td class="num ${rem < 0 ? 'neg' : ''}">${b || spent ? money(rem, true) : '<span class="muted">none</span>'}</td>
          <td class="progress-col">${b || spent ? bar(pct, b ? spent > b : spent > 0) : ''}</td>
          <td class="act">${delCell(c)}</td>
        </tr>`;
      }).join('')}</tbody>
    </table>
  </section>
  ${others.length ? `<section class="card">
    <h2>Income and transfer categories</h2>
    <p class="muted small">These aren't budgeted. Transfers, such as paying off a card from checking, are left out of all totals.</p>
    <table class="tx"><tbody>${others.map(c => `<tr><td><div class="cat-cell">${nameCell(c)}</div></td><td>${typeCell(c) || `<span class="muted small">${c.type === 'income' ? 'Income' : 'Transfer (left out of totals)'}</span>`}</td><td class="act">${delCell(c)}</td></tr>`).join('')}</tbody></table>
  </section>` : ''}
  <section class="card">
    <h2>Add a category</h2>
    <form id="add-cat" class="row-form">
      <label class="grow">Name<input name="name" required placeholder="e.g. Hobbies"></label>
      <label>Type<select name="type">${CAT_TYPES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <label>Monthly budget<input name="budget" type="number" min="0" step="5" placeholder="0"></label>
      <button class="btn primary">Add category</button>
    </form>
  </section>`;
}

function networthView() {
  const nw = netWorth();
  const list = kind => {
    const items = state.accounts.filter(a => a.kind === kind);
    if (!items.length) return `<p class="muted">${kind === 'asset' ? 'No assets yet. Add checking, savings, investments, retirement, home or car.' : 'No debts yet. Add credit cards, loans or a mortgage.'}</p>`;
    const groups = kind === 'asset' ? ASSET_GROUPS : LIAB_GROUPS;
    return `<ul class="acct-list">${items.map(a => `<li>
      <div>
        <input class="cell name" data-acct="${a.id}" data-field="name" value="${esc(a.name)}" required aria-label="Name of account ${esc(a.name)}">
        <div class="acct-meta">
          <select class="cell sub" data-acct="${a.id}" data-field="group" aria-label="Group for ${esc(a.name)}">${[...new Set([...groups, a.group])].map(g => `<option ${g === a.group ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
          ${a.updated ? `<span>updated ${a.updated}</span>` : ''}
        </div>
      </div>
      <input class="cell num" type="number" step="0.01" data-balance="${a.id}" value="${(+a.balance || 0).toFixed(2)}" aria-label="Balance for ${esc(a.name)}">
      <button class="icon-btn subtle" data-action="del-acct" data-id="${a.id}" aria-label="Delete ${esc(a.name)}" title="Delete account">✕</button>
    </li>`).join('')}</ul>`;
  };
  return `<header class="view-head"><h1>Net worth</h1></header>
  <div class="sum" aria-label="Net worth">
    <div class="term"><span>What you own</span><strong>${money(nw.assets, true)}</strong></div>
    <i class="op" aria-hidden="true">−</i>
    <div class="term"><span>What you owe</span><strong>${money(nw.liabilities, true)}</strong></div>
    <i class="op" aria-hidden="true">=</i>
    <div class="term total"><span>Net worth</span><strong class="${nw.net < 0 ? 'neg' : ''}">${money(nw.net, true)}</strong></div>
  </div>
  <section class="card"><h2>Net worth over time</h2>${lineChart(state.snapshots)}</section>
  <div class="grid-2">
    <section class="card"><h2>What you own</h2>${list('asset')}</section>
    <section class="card"><h2>What you owe</h2>${list('liability')}</section>
  </div>
  <section class="card">
    <h2>Add an account</h2>
    <form id="add-acct" class="row-form">
      <label class="grow">Name<input name="name" required placeholder="e.g. Roth IRA"></label>
      <label>Type<select name="kind" id="acct-kind"><option value="asset">Asset</option><option value="liability">Debt</option></select></label>
      <label>Group<select name="group" id="acct-group">${ASSET_GROUPS.map(g => `<option>${g}</option>`).join('')}</select></label>
      <label>Balance<input name="balance" type="number" step="0.01" min="0" required placeholder="0.00"></label>
      <button class="btn primary">Add account</button>
    </form>
    <p class="muted small">Enter debts as positive numbers (what you owe). Update balances once a month to see the trend.</p>
  </section>`;
}

function dataView() {
  const last = Cloud.lastSaved();
  const account = guest ? `<section class="card">
    <h2>Save your data</h2>
    <p class="status-line"><i class="dot warn"></i><span>You're not signed in. Your data is kept only in this browser on this device.</span></p>
    <p class="muted small">Create a free account to save everything to your private database and open it on any device. What you've entered so far moves into the new account. On a shared computer, erase your data when you're done, because anyone using this browser can see it.</p>
    <div class="actions"><button class="btn primary" data-action="show-auth" data-mode="signup">Create account</button><button class="btn" data-action="show-auth" data-mode="signin">Sign in</button></div>
  </section>` : `<section class="card">
    <h2>Your account</h2>
    <p class="status-line"><i class="dot ok"></i><span>Signed in as <b>${esc(user && user.email)}</b>.${last ? ` Last saved at ${last.toLocaleTimeString()}.` : ''}</span></p>
    <p class="muted small">Your data is stored in your private database and saved automatically after every change. Only your login can read it. You're signed out automatically after ${window.APP_CONFIG.idleMinutes} minutes of inactivity.</p>
    <div class="actions"><button class="btn" data-action="sign-out">Sign out</button></div>
  </section>
  <section class="card">
    <h2>Change password</h2>
    <form id="change-pw" class="row-form">
      <label class="grow">New password<input type="password" name="password" autocomplete="new-password" minlength="10" required></label>
      <label class="grow">Repeat new password<input type="password" name="confirm" autocomplete="new-password" minlength="10" required></label>
      <button class="btn primary">Change password</button>
    </form>
  </section>`;
  return `<header class="view-head"><h1>Account & data</h1></header>
  ${account}
  <section class="card">
    <h2>Backups</h2>
    <p>Download a copy of everything as one file. Saving it into your Google Drive folder gives you a second copy that doesn't depend on the database. ${state.lastExport ? `Last backup: ${new Date(state.lastExport).toLocaleDateString()}.` : 'No backups yet.'}</p>
    <div class="actions">
      <button class="btn primary" data-action="export">Download backup</button>
      <label class="btn">Restore from backup<input type="file" id="restore-file" accept=".json" hidden></label>
    </div>
  </section>
  <section class="card">
    <h2>Settings</h2>
    <div class="row-form">
      <div><span class="label">Colours</span>${Theme.switchHtml()}</div>
      <label>Currency<select data-setting="currency">${['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'NZD', 'INR', 'JPY', 'MXN'].map(c => `<option ${c === state.settings.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    </div>
  </section>
  <section class="card">
    <h2>Learned category rules</h2>
    ${state.rules.length ? `<div class="scroll-x"><table class="tx"><thead><tr><th>When the description contains</th><th>Put it in</th><th><span class="sr">Delete</span></th></tr></thead><tbody>${state.rules.map((r, i) => `<tr><td><input class="cell" data-rule="${i}" data-field="match" value="${esc(r.match)}" required aria-label="Text to match for rule ${i + 1}"></td><td><select class="cell" data-rule="${i}" data-field="category" aria-label="Category for rule ${i + 1}">${catOptions(r.category)}</select></td><td class="act"><button class="icon-btn subtle" data-action="del-rule" data-i="${i}" aria-label="Delete rule ${esc(r.match)}" title="Delete rule">✕</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None yet. When you change a transaction\'s category, a rule is saved here so future imports get it right.</p>'}
  </section>
  <section class="card danger">
    <h2>Erase everything</h2>
    <p>Permanently deletes all transactions, budgets and accounts${guest ? ' from this browser' : ' from your account'}. Download a backup first if you might want them back.</p>
    <button class="btn danger" data-action="erase">Erase all data</button>
  </section>`;
}

const VIEWS = { dashboard, transactions: transactionsView, import: importView, budget: budgetView, networth: networthView, data: dataView };

function renderStatus() {
  if (guest) {
    $('#save-status').innerHTML = '<i class="dot warn"></i>Saved in this browser only';
    return;
  }
  const st = Cloud.status();
  const text = { saved: 'All changes saved', saving: 'Saving…', error: 'Not saved, retrying', offline: 'Offline, not saved', conflict: 'Reload needed' }[st];
  $('#save-status').innerHTML = `<i class="dot ${st === 'saved' ? 'ok' : 'warn'}"></i>${text}`;
  const prev = render.lastStatus;
  render.lastStatus = st;
  // Show or clear the warning banner when the save status changes to or from a problem.
  if (user && (st === 'conflict' || st === 'error' || st === 'offline' || prev === 'conflict' || prev === 'error' || prev === 'offline') && st !== prev) {
    const b = $('#app > .banner');
    const html = banner();
    if (b) b.outerHTML = html || '';
    else if (html) $('#app').insertAdjacentHTML('afterbegin', html);
  }
}

function render() {
  document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('active', a.dataset.view === ui.view));
  $('#app').innerHTML = banner() + (VIEWS[ui.view] || dashboard)();
  renderStatus();
}

// ---------- actions ----------
async function handleFiles(files) {
  const input = $('#imp-account');
  if (input) ui.lastAccount = input.value.trim();
  ui.queue = [...files];
  ui.justImported = 0;
  await nextFile();
}

async function nextFile() {
  const f = ui.queue.shift();
  if (!f) { ui.pending = null; render(); return; }
  try {
    const text = await f.text();
    ui.pending = Importers.prepare(text, f.name);
    ui.pending.fileName = f.name;
    ui.pending.account = ui.lastAccount || f.name.replace(/\.[^.]+$/, '');
  } catch (e) {
    toast(`Couldn't read ${f.name}: ${e.message}. Check it's a CSV/OFX export.`);
    return nextFile();
  }
  render();
  window.scrollTo(0, 0);
}

function doImport() {
  const p = ui.pending;
  const { txs } = Importers.build(p);
  const existing = new Set(state.transactions.map(t => t.fp));
  const fresh = withFingerprints(txs, p.account).filter(r => !existing.has(r.fp));
  const importId = uid();
  for (const r of fresh) {
    state.transactions.push({
      id: uid(), date: r.date, desc: r.desc, amount: round2(r.amount),
      category: Cat.categorize(r.desc, r.amount, state.rules),
      account: p.account, fp: r.fp, importId,
    });
  }
  const dates = fresh.map(r => r.date).sort();
  state.imports.push({ id: importId, file: p.fileName, account: p.account, date: localDate(), count: fresh.length, from: dates[0], to: dates[dates.length - 1] });
  ui.justImported += fresh.length;
  ui.lastAccount = p.account;
  if (dates.length) ui.month = dates[dates.length - 1].slice(0, 7);
  persist();
  toast(`Imported ${fresh.length} transactions from ${p.fileName}.`);
  nextFile();
}

function setCategory(id, category) {
  const tx = state.transactions.find(t => t.id === id);
  if (!tx) return;
  tx.category = category;
  tx.manual = true;
  const key = Cat.merchantKey(tx.desc);
  let n = 0;
  if (key.length >= 3) {
    state.rules = state.rules.filter(r => r.match !== key);
    state.rules.push({ match: key, category });
    for (const t of state.transactions) {
      if (t !== tx && !t.manual && Cat.merchantKey(t.desc) === key && t.category !== category) { t.category = category; n++; }
    }
  }
  persist();
  if (n) {
    toast(`Also moved ${n} other "${key}" transaction${n === 1 ? '' : 's'} to ${category}.`);
    $('#tx-table').innerHTML = txTable();
  }
}

// Edits made straight in the transactions table. The table isn't redrawn, so tabbing
// from field to field keeps working; the import fingerprint is left alone, so
// importing the same statement again still skips edited rows.
function editTransaction(el, id, field) {
  const tx = state.transactions.find(t => t.id === id);
  if (!tx) return;
  const v = el.value.trim();
  const revert = msg => { el.value = field === 'amount' ? tx.amount.toFixed(2) : tx[field] || ''; el.setAttribute('aria-invalid', 'true'); toast(msg); };
  el.removeAttribute('aria-invalid');
  if (field === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return revert('Enter a full date.');
    tx.date = v;
  } else if (field === 'amount') {
    if (v === '' || !isFinite(+v)) return revert('Enter an amount. Use a minus sign for money out, like -25.00.');
    tx.amount = round2(+v);
    el.value = tx.amount.toFixed(2);
    el.classList.toggle('pos', tx.amount >= 0);
  } else if (field === 'desc') {
    if (!v) return revert('A transaction needs a description.');
    tx.desc = v;
  } else if (field === 'account') {
    tx.account = v;
  } else return;
  persist();
}

function renameCategory(el, oldName) {
  const c = state.categories.find(x => x.name === oldName);
  const name = el.value.trim();
  if (!c || name === oldName) return;
  if (!name) { el.value = oldName; toast('A category needs a name.'); return; }
  if (state.categories.some(x => x !== c && x.name.toLowerCase() === name.toLowerCase())) {
    el.value = oldName; toast(`There is already a category called "${name}".`); return;
  }
  if (Cat.PROTECTED.includes(oldName)) { el.value = oldName; return; }
  c.name = name;
  state.transactions.forEach(t => { if (t.category === oldName) t.category = name; });
  state.rules.forEach(r => { if (r.category === oldName) r.category = name; });
  if (ui.filter.cat === oldName) ui.filter.cat = name;
  save();
  toast(`Renamed "${oldName}" to "${name}".`);
}

function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function adopt(data) {
  state = migrate(data);
  save();
}

async function guard(fn) {
  try { await fn(); } catch (e) {
    if (e && e.name === 'AbortError') return; // user closed a file picker
    console.error(e);
    toast(`Something went wrong: ${e.message || e}`);
  }
}

document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const act = el.dataset.action;
  switch (act) {
    case 'month-prev': ui.month = addMonths(ui.month, -1); render(); break;
    case 'month-next': ui.month = addMonths(ui.month, 1); render(); break;
    case 'clear-filters': ui.filter = { q: '', cat: '', month: '' }; render(); break;
    case 'del-tx': {
      state.transactions = state.transactions.filter(t => t.id !== el.dataset.id);
      persist();
      $('#tx-table').innerHTML = txTable();
      break;
    }
    case 'do-import': doImport(); break;
    case 'skip-import': nextFile(); break;
    case 'auto-budget-go': ui.suggestion = suggestBudget(); location.hash = 'budget'; break;
    case 'auto-budget': ui.suggestion = suggestBudget(); if (!ui.suggestion) toast('Import some transactions first.'); render(); break;
    case 'apply-suggestion': {
      const s = ui.suggestion;
      for (const r of s.rows) { const c = state.categories.find(x => x.name === r.name); if (c) c.budget = r.suggested; }
      if (s.income) state.settings.expectedIncome = s.income;
      ui.suggestion = null;
      save();
      toast('Budget updated from your spending history.');
      break;
    }
    case 'dismiss-suggestion': ui.suggestion = null; render(); break;
    case 'del-cat': {
      const name = el.dataset.name;
      const n = state.transactions.filter(t => t.category === name).length;
      if (!confirm(`Delete the category "${name}"?${n ? ` Its ${n} transactions move to Uncategorized.` : ''}`)) return;
      state.categories = state.categories.filter(c => c.name !== name);
      state.transactions.forEach(t => { if (t.category === name) t.category = 'Uncategorized'; });
      state.rules = state.rules.filter(r => r.category !== name);
      save();
      break;
    }
    case 'del-acct': {
      const a = state.accounts.find(x => x.id === el.dataset.id);
      if (!a || !confirm(`Delete the account "${a.name}"?`)) return;
      state.accounts = state.accounts.filter(x => x !== a);
      snapshotNetWorth();
      save();
      break;
    }
    case 'del-rule': state.rules.splice(+el.dataset.i, 1); save(); break;
    case 'del-import': {
      const imp = state.imports.find(i => i.id === el.dataset.id);
      if (!imp) return;
      const n = state.transactions.filter(t => t.importId === imp.id).length;
      if (!confirm(`Remove the import of "${imp.file}"? This deletes the ${n} transaction${n === 1 ? '' : 's'} it added, including any edits you made to them.`)) return;
      state.transactions = state.transactions.filter(t => t.importId !== imp.id);
      state.imports = state.imports.filter(i => i !== imp);
      save();
      toast(`Removed ${n} transaction${n === 1 ? '' : 's'} from ${imp.file}.`);
      break;
    }
    case 'go-data': location.hash = 'data'; break;
    case 'export': {
      state.lastExport = new Date().toISOString();
      download(`finance-backup-${localDate()}.json`, JSON.stringify(state, null, 2));
      save();
      break;
    }
    case 'reload': location.reload(); break;
    case 'sign-out': guard(() => signOut()); break;
    case 'auth-mode': authUi.mode = el.dataset.mode; authUi.msg = ''; authUi.err = ''; renderAuth(); break;
    case 'show-auth': authUi.mode = el.dataset.mode || 'signin'; authUi.msg = ''; authUi.err = ''; showAuth(); break;
    case 'guest': backToGuest(); break;
    case 'erase': {
      if (prompt('This permanently deletes all your transactions, budgets and accounts. Type ERASE to confirm.') !== 'ERASE') return;
      state = defaultState();
      ui = freshUi();
      save();
      toast('All data erased.');
      break;
    }
  }
});

document.addEventListener('change', e => {
  const el = e.target;
  const d = el.dataset;
  if (d.txCat) setCategory(d.txCat, el.value);
  else if (d.tx) editTransaction(el, d.tx, d.field);
  else if (d.catName) renameCategory(el, d.catName);
  else if (d.catType) {
    const c = state.categories.find(x => x.name === d.catType);
    if (c && CAT_TYPES.some(([v]) => v === el.value)) { c.type = el.value; save(); }
  } else if (d.acct) {
    const a = state.accounts.find(x => x.id === d.acct);
    const v = el.value.trim();
    if (!a) return;
    if (!v) { el.value = a[d.field]; toast('An account needs a name.'); return; }
    if (d.field === 'name' || d.field === 'group') { a[d.field] = v; persist(); }
  } else if (d.rule) {
    const r = state.rules[+d.rule];
    if (!r) return;
    if (d.field === 'match') {
      const m = Cat.norm(el.value);
      if (!m) { el.value = r.match; toast('A rule needs some text to match.'); return; }
      r.match = m; el.value = m;
    } else if (d.field === 'category') r.category = el.value;
    persist();
  } else if (d.filter) { ui.filter[d.filter] = el.value; $('#tx-table').innerHTML = txTable(); }
  else if (d.budget) {
    const c = state.categories.find(x => x.name === d.budget);
    if (c) c.budget = Math.max(0, +el.value || 0);
    save();
  } else if (d.setting) {
    state.settings[d.setting] = d.setting === 'currency' ? el.value : Math.max(0, +el.value || 0);
    save();
  } else if (d.balance) {
    const a = state.accounts.find(x => x.id === d.balance);
    if (a) { a.balance = round2(+el.value || 0); a.updated = localDate(); snapshotNetWorth(); save(); }
  } else if (d.map) { ui.pending.map[d.map] = +el.value; render(); }
  else if (d.pending) {
    const p = ui.pending;
    if (d.pending === 'flip') p.flip = el.checked;
    else if (d.pending === 'dmy') p.dmy = el.value === '1';
    else if (d.pending === 'account') p.account = el.value.trim() || p.account;
    render();
  } else if (el.id === 'imp-file' && el.files.length) handleFiles(el.files);
  else if (el.id === 'acct-kind') {
    $('#acct-group').innerHTML = (el.value === 'asset' ? ASSET_GROUPS : LIAB_GROUPS).map(g => `<option>${g}</option>`).join('');
  } else if (el.id === 'restore-file' && el.files[0]) {
    guard(async () => {
      const data = JSON.parse(await el.files[0].text());
      if (!data || !Array.isArray(data.transactions)) throw new Error('that file is not a backup from this app');
      if (!confirm(`Restore this backup (${data.transactions.length} transactions, ${(data.accounts || []).length} accounts)? It replaces your current data.`)) return;
      adopt(data);
      toast('Backup restored.');
    });
  }
});

document.addEventListener('input', e => {
  if (e.target.id === 'tx-q') { ui.filter.q = e.target.value; $('#tx-table').innerHTML = txTable(); }
});

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target;
  const v = Object.fromEntries(new FormData(f));
  if (f.id === 'auth-form') { submitAuth(v); return; }
  if (f.id === 'change-pw') {
    if (v.password !== v.confirm) { toast('The two passwords don\'t match.'); return; }
    guard(async () => { await Cloud.updatePassword(v.password); f.reset(); toast('Password changed.'); });
    return;
  }
  if (!inApp()) return;
  if (f.id === 'add-tx') {
    const amount = round2(Math.abs(+v.amount) * (v.dir === 'in' ? 1 : -1));
    state.transactions.push({ id: uid(), date: v.date, desc: v.desc.trim(), amount, category: v.category, account: 'Manual', fp: `manual|${uid()}`, manual: true });
    save();
    toast('Transaction added.');
  } else if (f.id === 'add-cat') {
    const name = v.name.trim();
    if (state.categories.some(c => c.name.toLowerCase() === name.toLowerCase())) { toast(`There is already a category called "${name}".`); return; }
    const at = state.categories.findIndex(c => c.name === 'Uncategorized');
    state.categories.splice(at < 0 ? state.categories.length : at, 0, { name, type: v.type, budget: Math.max(0, +v.budget || 0) });
    save();
  } else if (f.id === 'add-acct') {
    state.accounts.push({ id: uid(), name: v.name.trim(), kind: v.kind, group: v.group, balance: round2(Math.abs(+v.balance)), updated: localDate() });
    snapshotNetWorth();
    save();
  }
});

// Drag & drop statements onto the import box (and stop the browser opening dropped files elsewhere).
document.addEventListener('dragover', e => {
  e.preventDefault();
  const drop = $('#drop');
  if (drop) drop.classList.toggle('over', !!e.target.closest('#drop'));
});
document.addEventListener('dragleave', e => { if (e.target.closest && e.target.closest('#drop')) $('#drop').classList.remove('over'); });
document.addEventListener('drop', e => {
  e.preventDefault();
  if (e.target.closest('#drop') && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
});

function route() {
  if (!inApp()) return;
  const v = location.hash.slice(1);
  ui.view = VIEWS[v] ? v : 'dashboard';
  if (ui.view !== 'import') ui.justImported = 0;
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
document.addEventListener('cloud-status', () => { if (user) renderStatus(); });

// ---------- login ----------
const authUi = { mode: 'signin', msg: '', err: '', busy: false, email: '' };

function friendlyAuthError(e) {
  const m = (e && e.message) || String(e);
  if (/invalid login credentials/i.test(m)) return 'That email and password don\'t match. Try again or reset your password.';
  if (/email not confirmed/i.test(m)) return 'Confirm your email first. Check your inbox for the link.';
  if (/database error saving new user|sign-ups are closed/i.test(m)) return 'Sign-ups are closed. This app already has its maximum of 10 accounts.';
  if (/rate limit|too many/i.test(m)) return 'Too many attempts. Wait a few minutes and try again.';
  if (/failed to fetch|network/i.test(m)) return 'Can\'t reach the server. Check your internet connection.';
  return m;
}

function renderAuth() {
  const m = authUi.mode;
  const title = { signin: 'Sign in', signup: 'Create your account', reset: 'Reset your password', newpass: 'Choose a new password' }[m];
  const emailField = `<label>Email<input type="email" name="email" autocomplete="username" value="${esc(authUi.email)}" required ${authUi.email ? '' : 'autofocus'}></label>`;
  const fields = {
    signin: `${emailField}
      <label>Password<input type="password" name="password" autocomplete="current-password" required></label>`,
    signup: `${emailField}
      <label>Password<input type="password" name="password" autocomplete="new-password" minlength="10" required><small class="muted">At least 10 characters</small></label>
      <label>Repeat password<input type="password" name="confirm" autocomplete="new-password" minlength="10" required></label>`,
    reset: emailField,
    newpass: `<label>New password<input type="password" name="password" autocomplete="new-password" minlength="10" required autofocus></label>
      <label>Repeat new password<input type="password" name="confirm" autocomplete="new-password" minlength="10" required></label>`,
  }[m];
  const submit = { signin: 'Sign in', signup: 'Create account', reset: 'Send reset link', newpass: 'Save new password' }[m];
  const links = {
    signin: `<button type="button" class="link-btn" data-action="auth-mode" data-mode="reset">Forgot password?</button>
      <button type="button" class="link-btn" data-action="auth-mode" data-mode="signup">First time here? Create your account</button>`,
    signup: '<button type="button" class="link-btn" data-action="auth-mode" data-mode="signin">Already have an account? Sign in</button>',
    reset: '<button type="button" class="link-btn" data-action="auth-mode" data-mode="signin">Back to sign in</button>',
    newpass: '',
  }[m];
  $('#auth').innerHTML = `<div class="auth-card card">
    <div class="brand"><span class="logo" aria-hidden="true"></span>Personal Finance</div>
    <h1>${title}</h1>
    ${m === 'signup' ? '<p class="muted small">Up to 10 people can have an account, and each person sees only their own data. Write down your email and password: password reset emails cannot reach a made-up address.</p>' : ''}
    ${authUi.err ? `<p class="form-error" role="alert">${esc(authUi.err)}</p>` : ''}
    ${authUi.msg ? `<p class="form-ok" role="status">${esc(authUi.msg)}</p>` : ''}
    <form id="auth-form" class="auth-form">${fields}
      <button class="btn primary" ${authUi.busy ? 'disabled' : ''}>${authUi.busy ? 'Please wait…' : submit}</button>
    </form>
    <div class="auth-links">${links}${m === 'newpass' ? '' : `<button type="button" class="link-btn" data-action="guest">${guest ? 'Back to the app without signing in' : 'Use the app without an account'}</button>`}</div>
    ${m === 'signup' && hasData(guest ? state : loadGuest()) ? '<p class="muted small">What you entered without an account moves into your new account.</p>' : ''}
    ${Theme.switchHtml()}
  </div>`;
}

async function submitAuth(v) {
  const m = authUi.mode;
  if ((m === 'signup' || m === 'newpass') && v.password !== v.confirm) {
    authUi.err = 'The two passwords don\'t match.'; renderAuth(); return;
  }
  if (v.email) authUi.email = v.email.trim();
  authUi.busy = true; authUi.err = ''; authUi.msg = ''; renderAuth();
  try {
    if (m === 'signin') await Cloud.signIn(v.email.trim(), v.password);
    else if (m === 'signup') {
      const s = await Cloud.signUp(v.email.trim(), v.password);
      if (!s) { authUi.mode = 'signin'; authUi.msg = 'Account created. Check your email and click the confirmation link, then sign in here.'; }
    } else if (m === 'reset') {
      await Cloud.resetPassword(v.email.trim());
      authUi.msg = 'If that email has an account, a reset link is on its way. Open it on this device.';
    } else if (m === 'newpass') {
      await Cloud.updatePassword(v.password);
      authUi.mode = 'signin';
      toast('Password updated.');
      await enterApp((await Cloud.session()).user, true);
    }
  } catch (e) {
    authUi.err = friendlyAuthError(e);
  }
  authUi.busy = false;
  if (!user) renderAuth();
}

function showAuth() {
  document.body.classList.add('signed-out');
  $('#app').innerHTML = '';
  renderAuth();
}

async function enterApp(u, afterNewPassword) {
  if (user && user.id === u.id) return;
  if (authUi.mode === 'newpass' && !afterNewPassword) return; // finish setting the new password first
  user = u;
  guest = false;
  document.body.classList.remove('signed-out');
  $('#auth').innerHTML = '';
  $('#app').innerHTML = '<p class="muted loading">Loading your data…</p>';
  let moved = false;
  try {
    let data = await Cloud.load(u.id);
    // Anything entered without an account moves into the account.
    const local = loadGuest();
    if (hasData(local)) {
      moved = !hasData(data) || confirm('You entered data on this device without an account, but your account already has data.\n\nOK: replace your account\'s data with what you entered on this device.\nCancel: keep your account\'s data and delete the copy on this device.');
      if (moved) data = local;
      else clearGuest();
    }
    state = migrate(data);
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<div class="banner warn" role="alert"><span>Couldn't load your data: ${esc(friendlyAuthError(e))}</span><button class="btn primary" data-action="reload">Try again</button></div>`;
    return;
  }
  ui = freshUi();
  route();
  if (moved) {
    Cloud.save(state);
    await Cloud.flush();
    // Only drop the browser copy once the account has it.
    if (Cloud.status() === 'saved') { clearGuest(); toast('Your data is now saved to your account.'); }
  }
}

// Use the app without an account. Data is kept in this browser until the person signs in.
function enterGuest() {
  user = null;
  guest = true;
  state = migrate(loadGuest());
  ui = freshUi();
  document.body.classList.remove('signed-out');
  $('#auth').innerHTML = '';
  route();
}
function backToGuest() {
  if (!guest) { enterGuest(); return; }
  document.body.classList.remove('signed-out');
  $('#auth').innerHTML = '';
  route();
}

async function signOut(reason) {
  await Cloud.signOut();
  user = null;
  guest = false;
  state = defaultState(); // drop the data from memory
  ui = freshUi();
  authUi.mode = 'signin';
  authUi.msg = reason || '';
  authUi.err = '';
  history.replaceState(null, '', location.pathname);
  showAuth();
}

// Sign out after a period of inactivity, so an unattended screen doesn't stay open.
let lastActivity = Date.now();
['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => document.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true }));
setInterval(() => {
  if (user && Date.now() - lastActivity > window.APP_CONFIG.idleMinutes * 60000) {
    signOut(`You were signed out after ${window.APP_CONFIG.idleMinutes} minutes of inactivity.`);
  }
}, 30000);

(async function start() {
  // Errors from email links arrive in the URL, e.g. an expired confirmation link.
  const params = new URLSearchParams(location.hash.slice(1) || location.search.slice(1));
  if (params.get('error_description')) {
    authUi.err = params.get('error_description').replace(/\+/g, ' ');
    history.replaceState(null, '', location.pathname);
  }
  Cloud.onAuth((event, s) => {
    if (event === 'PASSWORD_RECOVERY') {
      user = null; guest = false;
      authUi.mode = 'newpass'; authUi.err = ''; authUi.msg = '';
      showAuth();
      return;
    }
    if (event === 'SIGNED_OUT' && user) { signOut(); return; }
    if (s && s.user && authUi.mode !== 'newpass' && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) {
      // Defer: Supabase recommends not awaiting other calls inside this callback.
      setTimeout(() => enterApp(s.user), 0);
    }
  });
  const s = await Cloud.session();
  if (/access_token|type=/.test(location.hash)) history.replaceState(null, '', location.pathname);
  // No account needed: start straight in the app unless a sign-in link needs attention.
  if (!s && !user && authUi.mode !== 'newpass') { if (authUi.err) showAuth(); else enterGuest(); }
})();
