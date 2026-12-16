/* Bank statement parsing: CSV (any bank's export) and OFX/QFX. Browser: window.Importers. Node: module.exports. */
(function (root) {
  'use strict';

  function parseCSV(text) {
    text = String(text).replace(/^﻿/, '');
    const sample = text.split(/\r?\n/).slice(0, 15).join('\n');
    let delim = ',';
    let best = 0;
    for (const d of [',', ';', '\t', '|']) {
      const n = sample.split(d).length;
      if (n > best) { best = n; delim = d; }
    }
    const rows = [];
    let row = [];
    let field = '';
    let inQ = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
        } else field += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === delim) { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.map(r => r.map(c => c.trim())).filter(r => r.some(c => c !== ''));
  }

  function parseAmount(v) {
    let s = String(v == null ? '' : v).trim();
    if (!s) return NaN;
    // Words mean it's not an amount ("STARBUCKS 123"); allow currency codes and CR/DR suffixes.
    if (/[a-z]/i.test(s.replace(/\b(usd|eur|gbp|cad|aud|nzd|inr|jpy|mxn)\b/ig, '').replace(/\s*(cr|dr)$/i, ''))) return NaN;
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    if (/cr$/i.test(s)) s = s.slice(0, -2);
    else if (/dr$/i.test(s)) { neg = !neg; s = s.slice(0, -2); }
    s = s.replace(/[^\d.,+-]/g, '');
    if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
    else if (s.endsWith('-')) { neg = !neg; s = s.slice(0, -1); }
    s = s.replace(/^\+/, '');
    if (/,\d{1,2}$/.test(s) && !/\.\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); // 1.234,56
    else s = s.replace(/,/g, '');
    if (!/^\d*\.?\d+$|^\d+\.$/.test(s)) return NaN;
    const n = parseFloat(s);
    return neg ? -n : n;
  }

  const pad = n => String(n).padStart(2, '0');
  function ymd(y, m, d) {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y > 1900 && y < 2200)) return null;
    return `${y}-${pad(m)}-${pad(d)}`;
  }

  // dmy: true when the file writes day before month (31/01/2026).
  function parseDate(v, dmy) {
    const s = String(v || '').trim();
    let m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return ymd(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{4})(\d{2})(\d{2})/))) return ymd(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/))) {
      let y = +m[3];
      if (y < 100) y += 2000;
      return dmy ? ymd(y, +m[2], +m[1]) : ymd(y, +m[1], +m[2]);
    }
    if (/[a-z]/i.test(s)) {
      const t = Date.parse(s);
      if (!isNaN(t)) { const d = new Date(t); return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
    }
    return null;
  }

  function looksDMY(values) {
    for (const v of values) {
      const m = String(v || '').trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/);
      if (m && +m[1] > 12) return true;
      if (m && +m[2] > 12) return false;
    }
    return false;
  }

  function detectColumns(rows) {
    const map = { date: -1, desc: -1, amount: -1, debit: -1, credit: -1 };
    let headerIndex = -1;
    for (let i = 0; i < Math.min(rows.length, 20); i++) {
      const r = rows[i].map(c => c.toLowerCase());
      if (r.some(c => /date/.test(c)) && r.some(c => /amount|debit|credit|withdraw|deposit|money/.test(c))) { headerIndex = i; break; }
    }
    if (headerIndex >= 0) {
      const h = rows[headerIndex].map(c => c.toLowerCase());
      const used = new Set();
      const find = res => {
        for (const re of res) {
          const i = h.findIndex((c, idx) => !used.has(idx) && re.test(c));
          if (i >= 0) { used.add(i); return i; }
        }
        return -1;
      };
      map.date = find([/^(transaction|trans\.?|txn) ?date/, /^date$/, /post(ed|ing)? ?date/, /date/]);
      map.debit = find([/debit|withdraw|money out|paid out|outflow/]);
      map.credit = find([/credit|deposit|money in|paid in|inflow/]);
      map.amount = find([/^amount$/, /amount/]);
      map.desc = find([/description/, /payee/, /merchant/, /^name$/, /details|narrative|memo|transaction|reference/]);
      if (map.amount >= 0 && map.debit < 0 && map.credit >= 0) { used.delete(map.credit); map.credit = -1; }
    } else {
      const width = Math.max(...rows.slice(0, 30).map(r => r.length));
      const sample = rows.slice(0, 30);
      const stats = [];
      for (let c = 0; c < width; c++) {
        const vals = sample.map(r => r[c] || '');
        stats.push({
          c,
          dates: vals.filter(v => parseDate(v, looksDMY(vals))).length,
          nums: vals.filter(v => !isNaN(parseAmount(v))).length,
          len: vals.reduce((s, v) => s + v.length, 0) / vals.length,
        });
      }
      const byDates = stats.slice().sort((a, b) => b.dates - a.dates)[0];
      if (byDates && byDates.dates) map.date = byDates.c;
      const numCols = stats.filter(s => s.c !== map.date).sort((a, b) => b.nums - a.nums);
      if (numCols[0] && numCols[0].nums) map.amount = numCols[0].c;
      const text = stats.filter(s => s.c !== map.date && s.c !== map.amount && s.nums < sample.length / 2).sort((a, b) => b.len - a.len);
      if (text[0]) map.desc = text[0].c;
    }
    return { headerIndex, map };
  }

  function rowsToTransactions(rows, headerIndex, map, opts) {
    const out = [];
    let skipped = 0;
    for (let i = headerIndex + 1; i < rows.length; i++) {
      const r = rows[i];
      const date = parseDate(r[map.date], opts.dmy);
      let amount;
      if (map.amount >= 0) amount = parseAmount(r[map.amount]);
      else {
        const d = map.debit >= 0 ? parseAmount(r[map.debit]) : NaN;
        const c = map.credit >= 0 ? parseAmount(r[map.credit]) : NaN;
        amount = isNaN(d) && isNaN(c) ? NaN : (isNaN(c) ? 0 : Math.abs(c)) - (isNaN(d) ? 0 : Math.abs(d));
      }
      if (!date || isNaN(amount)) { skipped++; continue; }
      if (opts.flip) amount = -amount;
      const desc = (map.desc >= 0 ? r[map.desc] : '') || '(no description)';
      out.push({ date, desc: desc.replace(/\s+/g, ' ').trim(), amount: Math.round(amount * 100) / 100 });
    }
    return { txs: out, skipped };
  }

  function decodeEntities(s) {
    return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'");
  }

  function parseOFX(text) {
    const out = [];
    let skipped = 0;
    for (const block of String(text).split(/<STMTTRN>/i).slice(1)) {
      const body = block.split(/<\/STMTTRN>/i)[0];
      const get = tag => {
        const m = body.match(new RegExp('<' + tag + '>([^<\\r\\n]*)', 'i'));
        return m ? decodeEntities(m[1].trim()) : '';
      };
      const date = parseDate(get('DTPOSTED').slice(0, 8));
      const amount = parseAmount(get('TRNAMT'));
      if (!date || isNaN(amount)) { skipped++; continue; }
      const name = get('NAME');
      const memo = get('MEMO');
      let desc = name || memo || '(no description)';
      if (name && memo && !name.toLowerCase().includes(memo.toLowerCase()) && !memo.toLowerCase().includes(name.toLowerCase())) desc += ' ' + memo;
      out.push({ date, desc, amount: Math.round(amount * 100) / 100 });
    }
    return { txs: out, skipped };
  }

  // Inspect a file and return an editable import plan.
  function prepare(text, fileName) {
    const isOFX = /\.(ofx|qfx)$/i.test(fileName || '') || /<OFX>/i.test(String(text).slice(0, 4000));
    if (isOFX) {
      const res = parseOFX(text);
      if (!res.txs.length) throw new Error('no transactions found in this OFX/QFX file');
      return { kind: 'ofx', text, flip: false };
    }
    const rows = parseCSV(text);
    if (rows.length < 2) throw new Error('the file has no rows');
    const { headerIndex, map } = detectColumns(rows);
    if (map.date < 0) throw new Error('could not find a date column');
    const dmy = looksDMY(rows.slice(headerIndex + 1, headerIndex + 200).map(r => r[map.date]));
    const plan = { kind: 'csv', rows, headerIndex, map, dmy, flip: false };
    // Credit card exports often list purchases as positive numbers. If most rows are positive, guess that.
    if (map.amount >= 0) {
      const { txs } = rowsToTransactions(rows, headerIndex, map, plan);
      const pos = txs.filter(t => t.amount > 0).length;
      plan.flip = txs.length >= 3 && pos / txs.length >= 0.7;
    }
    return plan;
  }

  function build(plan) {
    if (plan.kind === 'ofx') {
      const res = parseOFX(plan.text);
      if (plan.flip) res.txs.forEach(t => { t.amount = -t.amount; });
      return res;
    }
    return rowsToTransactions(plan.rows, plan.headerIndex, plan.map, plan);
  }

  const api = { parseCSV, parseAmount, parseDate, detectColumns, parseOFX, prepare, build };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Importers = api;
})(typeof window !== 'undefined' ? window : globalThis);
