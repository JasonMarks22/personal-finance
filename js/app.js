/* Personal Finance Hub: budget maker & tracker, statement import, net worth. */
/* global Store, Importers, Cat */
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
  if (!s || typeof s !== 'object') return d;
  return Object.assign(d, s, { settings: Object.assign(d.settings, s.settings || {}) });
}

let state = migrate(Store.load());
const ui = { view: 'dashboard', month: thisMonth(), filter: { q: '', cat: '', month: '' }, pending: null, queue: [], suggestion: null, justImported: 0, lastAccount: '' };

function save() { Store.save(state); render(); }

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
  const st = Store.status();
  if (st === 'needs-permission') {
    return `<div class="banner"><span>Your data file <b>${esc(Store.fileName())}</b> is linked. Your browser needs permission again to keep saving to it.</span>
      <button class="btn primary" data-action="reconnect">Reconnect data file</button></div>`;
  }
  if (st === 'error') {
    return `<div class="banner warn"><span>Saving to your data file failed. Your data is still saved in this browser.</span>
      <button class="btn" data-action="go-data">Fix storage</button></div>`;
  }
  const hasData = state.transactions.length || state.accounts.length;
  if (hasData && st !== 'linked' && daysSince(state.lastExport) > 14) {
    return `<div class="banner"><span>Your data is saved in this browser only. Clearing browser data would erase it.${state.lastExport ? '' : ' You have no backup yet.'}</span>
      <span class="banner-actions">${Store.status() === 'none' ? '<button class="btn primary" data-action="link-file">Auto-save to a file</button>' : ''}
      <button class="btn" data-action="export">Download backup</button></span></div>`;
  }
  return '';
}

// ---------- views ----------
function welcome() {
  return `<section class="hero card">
    <h1>Your money, in one place</h1>
    <p>Import a bank statement and the app sorts your transactions, builds a budget from what you actually spend, and tracks your net worth.</p>
    <div class="steps">
      <div><b>1</b><span>Download a CSV or OFX statement from your bank</span></div>
      <div><b>2</b><span>Import it here. Transactions are categorized automatically</span></div>
      <div><b>3</b><span>Build your budget from your real spending in one click</span></div>
    </div>
    <div class="actions">
      <a class="btn primary" href="#import">Import a statement</a>
      <a class="btn" href="#networth">Add accounts for net worth</a>
    </div>
    <p class="muted small">Everything stays on this computer. Nothing is uploaded anywhere.</p>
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
  <div class="kpis">
    <div class="kpi card"><span>Income</span><strong class="pos">${money(t.income, true)}</strong></div>
    <div class="kpi card"><span>Spending</span><strong>${money(t.spending, true)}</strong></div>
    <div class="kpi card"><span>Saved & invested</span><strong>${money(t.saving, true)}</strong></div>
    <div class="kpi card"><span>Left over</span><strong class="${net < 0 ? 'neg' : 'pos'}">${money(net, true)}</strong><small>${rate == null ? '' : `Savings rate ${rate}%`}</small></div>
    <a class="kpi card link" href="#networth"><span>Net worth</span><strong>${money(nw.net, true)}</strong><small>${state.accounts.length ? `${state.accounts.length} accounts` : 'Add your accounts'}</small></a>
  </div>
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
    ${recent.length ? `<table class="tx"><tbody>${recent.map(r => `<tr><td class="date">${r.date}</td><td>${esc(r.desc)}</td><td class="muted">${esc(r.category)}</td><td class="num ${r.amount < 0 ? '' : 'pos'}">${money(r.amount)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No transactions yet.</p>'}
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
  const W = 560, H = 200, px = 8, top = 16, bottom = 170;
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
    <thead><tr><th>Date</th><th>Description</th><th>Category</th><th class="num">Amount</th><th><span class="sr">Delete</span></th></tr></thead>
    <tbody>${shown.map(t => `<tr>
      <td class="date">${t.date}</td>
      <td>${esc(t.desc)}${t.account ? `<small class="muted block">${esc(t.account)}</small>` : ''}</td>
      <td><select data-tx-cat="${t.id}" aria-label="Category for ${esc(t.desc)}">${catOptions(t.category)}</select></td>
      <td class="num ${t.amount < 0 ? '' : 'pos'}">${money(t.amount)}</td>
      <td><button class="icon-btn subtle" data-action="del-tx" data-id="${t.id}" aria-label="Delete transaction" title="Delete transaction">✕</button></td>
    </tr>`).join('')}</tbody>
  </table>
  <p class="muted small table-foot">Showing ${shown.length} of ${list.length} · Net ${money(sum)}</p>`;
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
  <p class="muted small">Tip: change a category and every other transaction from the same merchant is updated, and future imports remember it.</p>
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
      <strong>Choose statement files</strong><span class="muted">or drop them here · CSV, OFX, QFX</span>
    </label>
    <p class="muted small">PDF statements can't be read. Almost every bank offers a CSV download next to the PDF.</p>
  </section>
  ${state.imports.length ? `<section class="card"><h2>Past imports</h2><table class="tx"><tbody>${state.imports.slice().reverse().slice(0, 20).map(i => `<tr><td class="date">${i.date}</td><td>${esc(i.file)}<small class="muted block">${esc(i.account)}</small></td><td class="muted">${i.from} → ${i.to}</td><td class="num">${i.count} added</td></tr>`).join('')}</tbody></table></section>` : ''}`;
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

  return `<header class="view-head"><h1>Check the import</h1><span class="muted">${esc(p.fileName)}${ui.queue.length ? ` · ${ui.queue.length} more file(s) after this` : ''}</span></header>
  <section class="card">
    <div class="row-form">
      <label class="grow">Account name<input data-pending="account" value="${esc(p.account)}"></label>
      ${p.kind === 'csv' ? `<label>Date format<select data-pending="dmy"><option value="0" ${!p.dmy ? 'selected' : ''}>Month/Day/Year</option><option value="1" ${p.dmy ? 'selected' : ''}>Day/Month/Year</option></select></label>` : ''}
      <label class="check"><input type="checkbox" data-pending="flip" ${p.flip ? 'checked' : ''}> Flip signs</label>
    </div>
    ${p.kind === 'csv' ? `<details ${p.map.date < 0 || (p.map.amount < 0 && p.map.debit < 0 && p.map.credit < 0) ? 'open' : ''}><summary>Columns (detected automatically)</summary>
      <div class="row-form">${colSelect('date', 'Date')}${colSelect('desc', 'Description')}${colSelect('amount', 'Amount')}${colSelect('debit', 'Money out')}${colSelect('credit', 'Money in')}</div>
      <p class="muted small">Use Amount for a single +/- column, or Money out and Money in when your bank splits them.</p></details>` : ''}
    <p class="summary-line"><b>${fresh.length}</b> new · ${rows.length - fresh.length} already imported${skipped ? ` · ${skipped} rows skipped (no date or amount)` : ''} · money in <span class="pos">${money(inSum)}</span> · money out ${money(outSum)}</p>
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
      <table class="tx"><thead><tr><th>Category</th><th class="num">Avg spent</th><th class="num">Current</th><th class="num">Suggested</th></tr></thead>
      <tbody>${s.rows.map(r => `<tr><td>${esc(r.name)}</td><td class="num muted">${money(r.avg, true)}</td><td class="num muted">${money(r.current, true)}</td><td class="num"><b>${money(r.suggested, true)}</b></td></tr>`).join('')}</tbody></table>
      <div class="actions"><button class="btn primary" data-action="apply-suggestion">Use this budget</button><button class="btn" data-action="dismiss-suggestion">Dismiss</button></div>
    </section>` : '';

  return `<header class="view-head"><h1>Budget</h1>${monthNav()}</header>
  ${suggestion}
  <div class="kpis">
    <div class="kpi card"><span>Expected income</span><input class="kpi-input" type="number" min="0" step="10" data-setting="expectedIncome" value="${expInc || ''}" placeholder="0" aria-label="Expected monthly income"><small>Received ${money(t.income, true)}</small></div>
    <div class="kpi card"><span>Budgeted</span><strong>${money(budgeted, true)}</strong><small>Spent ${money(spentTotal, true)}</small></div>
    <div class="kpi card"><span>${left >= 0 ? 'Left to assign' : 'Over-assigned'}</span><strong class="${left < 0 ? 'neg' : 'pos'}">${money(Math.abs(left), true)}</strong></div>
    <div class="kpi card action"><span>From your history</span><button class="btn primary" data-action="auto-budget" ${state.transactions.length ? '' : 'disabled'}>Auto-build budget</button></div>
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
          <td>${esc(c.name)}${c.type === 'savings' ? ' <small class="tag">savings</small>' : ''}</td>
          <td class="num"><input type="number" min="0" step="5" data-budget="${esc(c.name)}" value="${b || ''}" placeholder="0" aria-label="Budget for ${esc(c.name)}"></td>
          <td class="num">${money(spent, true)}</td>
          <td class="num ${rem < 0 ? 'neg' : ''}">${b || spent ? money(rem, true) : '<span class="muted">–</span>'}</td>
          <td class="progress-col">${b || spent ? bar(pct, b ? spent > b : spent > 0) : ''}</td>
          <td>${Cat.PROTECTED.includes(c.name) ? '' : `<button class="icon-btn subtle" data-action="del-cat" data-name="${esc(c.name)}" aria-label="Delete category ${esc(c.name)}" title="Delete category">✕</button>`}</td>
        </tr>`;
      }).join('')}</tbody>
    </table>
  </section>
  <section class="card">
    <h2>Add a category</h2>
    <form id="add-cat" class="row-form">
      <label class="grow">Name<input name="name" required placeholder="e.g. Hobbies"></label>
      <label>Type<select name="type"><option value="expense">Spending</option><option value="savings">Savings</option><option value="income">Income</option><option value="transfer">Transfer (ignored)</option></select></label>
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
    return `<ul class="acct-list">${items.map(a => `<li>
      <div><b>${esc(a.name)}</b><small class="muted block">${esc(a.group)}${a.updated ? ` · updated ${a.updated}` : ''}</small></div>
      <input type="number" step="0.01" data-balance="${a.id}" value="${a.balance}" aria-label="Balance for ${esc(a.name)}">
      <button class="icon-btn subtle" data-action="del-acct" data-id="${a.id}" aria-label="Delete ${esc(a.name)}" title="Delete account">✕</button>
    </li>`).join('')}</ul>`;
  };
  return `<header class="view-head"><h1>Net worth</h1></header>
  <div class="kpis">
    <div class="kpi card big"><span>Net worth</span><strong class="${nw.net < 0 ? 'neg' : ''}">${money(nw.net, true)}</strong></div>
    <div class="kpi card"><span>Assets</span><strong class="pos">${money(nw.assets, true)}</strong></div>
    <div class="kpi card"><span>Debts</span><strong>${money(nw.liabilities, true)}</strong></div>
  </div>
  <section class="card"><h2>Over time</h2>${lineChart(state.snapshots)}</section>
  <div class="grid-2">
    <section class="card"><h2>Assets · what you own</h2>${list('asset')}</section>
    <section class="card"><h2>Debts · what you owe</h2>${list('liability')}</section>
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
  const st = Store.status();
  const statusText = {
    linked: `Auto-saving to <b>${esc(Store.fileName())}</b>${Store.lastWrite() ? ` · last saved ${Store.lastWrite().toLocaleTimeString()}` : ''}`,
    'needs-permission': `Linked to <b>${esc(Store.fileName())}</b>. Reconnect to keep saving to it.`,
    error: 'Saving to the linked file failed. Link it again below.',
    none: 'Saved in this browser only.',
    unsupported: 'Saved in this browser only. Your browser can\'t auto-save to a file. Use Chrome or Edge for that, or download backups.',
  }[st];
  return `<header class="view-head"><h1>Data & backup</h1></header>
  <section class="card">
    <h2>Where your data lives</h2>
    <p class="status-line"><i class="dot ${st === 'linked' ? 'ok' : 'warn'}"></i>${statusText}</p>
    <p>Your data is always saved in this browser right away. For safety, also keep it in a file. Save the file inside your <b>OneDrive</b>, <b>Google Drive</b> or <b>Dropbox</b> folder and you get a free cloud backup that syncs to your other computers.</p>
    <div class="actions">
      ${st === 'needs-permission' ? '<button class="btn primary" data-action="reconnect">Reconnect data file</button>' : ''}
      ${st !== 'unsupported' ? `<button class="btn ${st === 'linked' ? '' : 'primary'}" data-action="link-file">${st === 'linked' ? 'Save to a different file' : 'Auto-save to a file'}</button>
      <button class="btn" data-action="open-file">Open an existing data file</button>` : ''}
      ${st === 'linked' || st === 'needs-permission' || st === 'error' ? '<button class="btn" data-action="unlink-file">Stop using this file</button>' : ''}
    </div>
  </section>
  <section class="card">
    <h2>Backups</h2>
    <p>Download a copy of everything as one file. ${state.lastExport ? `Last backup: ${new Date(state.lastExport).toLocaleDateString()}.` : 'No backups yet.'}</p>
    <div class="actions">
      <button class="btn primary" data-action="export">Download backup</button>
      <label class="btn">Restore from backup<input type="file" id="restore-file" accept=".json" hidden></label>
    </div>
  </section>
  <section class="card">
    <h2>Settings</h2>
    <div class="row-form">
      <label>Currency<select data-setting="currency">${['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'NZD', 'INR', 'JPY', 'MXN'].map(c => `<option ${c === state.settings.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    </div>
  </section>
  <section class="card">
    <h2>Learned category rules</h2>
    ${state.rules.length ? `<table class="tx"><thead><tr><th>When description contains</th><th>Category</th><th><span class="sr">Delete</span></th></tr></thead><tbody>${state.rules.map((r, i) => `<tr><td>${esc(r.match)}</td><td>${esc(r.category)}</td><td><button class="icon-btn subtle" data-action="del-rule" data-i="${i}" aria-label="Delete rule ${esc(r.match)}" title="Delete rule">✕</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted">None yet. When you change a transaction\'s category, a rule is saved here so future imports get it right.</p>'}
  </section>
  <section class="card danger">
    <h2>Erase everything</h2>
    <p>Deletes all transactions, budgets and accounts from this browser. A linked data file is not touched.</p>
    <button class="btn danger" data-action="erase">Erase all data</button>
  </section>`;
}

const VIEWS = { dashboard, transactions: transactionsView, import: importView, budget: budgetView, networth: networthView, data: dataView };

function renderStatus() {
  const st = Store.status();
  $('#save-status').innerHTML = st === 'linked'
    ? `<i class="dot ok"></i>Auto-saving to file`
    : st === 'needs-permission' ? '<i class="dot warn"></i>File needs reconnecting'
      : '<i class="dot warn"></i>Saved in browser';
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
  Store.save(state);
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
  Store.save(state);
  if (n) {
    toast(`Also moved ${n} other "${key}" transaction${n === 1 ? '' : 's'} to ${category}.`);
    $('#tx-table').innerHTML = txTable();
  }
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
      Store.save(state);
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
    case 'go-data': location.hash = 'data'; break;
    case 'export': {
      state.lastExport = new Date().toISOString();
      download(`finance-backup-${localDate()}.json`, JSON.stringify(state, null, 2));
      save();
      break;
    }
    case 'link-file': guard(async () => { await Store.createFile(state); render(); toast('Now auto-saving to your data file.'); }); break;
    case 'open-file': guard(async () => {
      const hasData = state.transactions.length || state.accounts.length;
      if (hasData && !confirm('Opening a data file replaces what is in this browser with the file\'s contents. Continue?')) return;
      const data = await Store.openFile();
      if (data) adopt(data); else { Store.save(state); render(); }
      toast('Data file opened. Changes now save to it.');
    }); break;
    case 'reconnect': guard(async () => {
      const data = await Store.reconnect();
      if (data && data.savedAt && (!state.savedAt || data.savedAt > state.savedAt)) adopt(data); else { Store.save(state); render(); }
    }); break;
    case 'unlink-file': guard(async () => { await Store.unlink(); render(); }); break;
    case 'erase': {
      if (!confirm('Erase all transactions, budgets and accounts from this browser? This cannot be undone.')) return;
      Store.erase();
      state = defaultState();
      ui.suggestion = null; ui.pending = null;
      save();
      toast('All data erased from this browser.');
      break;
    }
  }
});

document.addEventListener('change', e => {
  const el = e.target;
  const d = el.dataset;
  if (d.txCat) setCategory(d.txCat, el.value);
  else if (d.filter) { ui.filter[d.filter] = el.value; $('#tx-table').innerHTML = txTable(); }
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
  const v = location.hash.slice(1);
  ui.view = VIEWS[v] ? v : 'dashboard';
  if (ui.view !== 'import') ui.justImported = 0;
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
document.addEventListener('store-status', renderStatus);

(async function start() {
  route();
  const fileData = await Store.init();
  if (fileData && fileData.savedAt && (!state.savedAt || fileData.savedAt > state.savedAt)) adopt(fileData);
  else if (Store.status() === 'linked') Store.save(state);
  render();
})();
