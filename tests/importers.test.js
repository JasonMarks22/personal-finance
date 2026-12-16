// Run: node tests/importers.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const I = require('../js/importers.js');
const C = require('../js/categorize.js');
const read = f => fs.readFileSync(path.join(__dirname, '..', 'samples', f), 'utf8');

// amounts & dates
assert.strictEqual(I.parseAmount('$1,234.56'), 1234.56);
assert.strictEqual(I.parseAmount('(45.00)'), -45);
assert.strictEqual(I.parseAmount('-$12.30'), -12.3);
assert.strictEqual(I.parseAmount('12.00 DR'), -12);
assert.strictEqual(I.parseAmount('1.234,56'), 1234.56);
assert.ok(isNaN(I.parseAmount('')));
assert.strictEqual(I.parseDate('10/02/2026'), '2026-10-02');
assert.strictEqual(I.parseDate('02/10/2026', true), '2026-10-02');
assert.strictEqual(I.parseDate('2026-10-02'), '2026-10-02');
assert.strictEqual(I.parseDate('3/7/26'), '2026-03-07');
assert.strictEqual(I.parseDate('Oct 2, 2026'), '2026-10-02');

// checking CSV (signed amounts, extra columns)
let plan = I.prepare(read('sample-checking.csv'), 'sample-checking.csv');
assert.deepStrictEqual([plan.map.date, plan.map.desc, plan.map.amount], [1, 2, 3]);
assert.strictEqual(plan.flip, false);
let { txs } = I.build(plan);
assert.strictEqual(txs.length, 24);
assert.deepStrictEqual(txs[1], { date: '2026-10-02', desc: 'OAKWOOD APARTMENTS RENT', amount: -1450 });

// credit card CSV: purchases positive -> flip guessed
plan = I.prepare(read('sample-credit-card.csv'), 'cc.csv');
assert.strictEqual(plan.flip, true);
txs = I.build(plan).txs;
assert.strictEqual(txs[0].amount, -63.21);
assert.strictEqual(txs[4].amount, 640);

// split debit / credit columns
plan = I.prepare('Date,Description,Debit,Credit\n01/05/2026,Coffee,4.50,\n01/06/2026,Paycheck,,1000\n', 'x.csv');
txs = I.build(plan).txs;
assert.deepStrictEqual(txs.map(t => t.amount), [-4.5, 1000]);

// headerless CSV (Wells Fargo style)
plan = I.prepare('"01/05/2026","-4.50","*","","STARBUCKS 123"\n"01/06/2026","1000.00","*","","PAYROLL"\n', 'wf.csv');
txs = I.build(plan).txs;
assert.deepStrictEqual(txs.map(t => [t.amount, t.desc]), [[-4.5, 'STARBUCKS 123'], [1000, 'PAYROLL']]);

// OFX
plan = I.prepare(read('sample-statement.ofx'), 's.ofx');
txs = I.build(plan).txs;
assert.strictEqual(txs.length, 3);
assert.deepStrictEqual(txs[0], { date: '2026-12-01', desc: 'SPOTIFY', amount: -9.99 });
assert.strictEqual(txs[2].desc, 'PUBLIX SUPER MARKETS & CO');

// categorization
const cat = (d, a) => C.categorize(d, a, []);
const expect = {
  'ACME CORP PAYROLL PPD ID: 1234567|2850': 'Income',
  'OAKWOOD APARTMENTS RENT|-1450': 'Housing',
  'KROGER #0423 COLUMBUS OH|-86': 'Groceries',
  'UBER EATS 8005928996|-31': 'Dining Out',
  'UBER TRIP HELP.UBER.COM|-18': 'Transportation',
  'SHELL OIL 57444|-44': 'Transportation',
  'NETFLIX.COM|-15': 'Subscriptions',
  'AMZN Mktp US*2K4LS1|-54': 'Shopping',
  'VANGUARD BUY INVESTMENT|-300': 'Savings & Investing',
  'CHASE CREDIT CRD AUTOPAY|-640': 'Transfers',
  "TRADER JOE'S #552|-74": 'Groceries',
  'CVS/PHARMACY #0912|-24': 'Health',
  'LOCAL HARDWARE STORE|-23': 'Uncategorized',
  'DOORDASH*THAI PALACE|-27': 'Dining Out',
  'AT&T WIRELESS|-80': 'Utilities',
};
for (const [k, want] of Object.entries(expect)) {
  const [d, a] = k.split('|');
  assert.strictEqual(cat(d, +a), want, `${d} -> ${cat(d, +a)}, expected ${want}`);
}
assert.strictEqual(C.merchantKey('KROGER #0423 COLUMBUS OH'), 'kroger columbus');
assert.strictEqual(C.categorize('LOCAL HARDWARE STORE #2', -5, [{ match: 'local hardware', category: 'Shopping' }]), 'Shopping');

console.log('All importer and categorizer tests passed.');
