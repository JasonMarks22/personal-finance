# Personal Finance

An all-in-one personal finance tool that runs entirely in your browser. Nothing is uploaded anywhere.

- **Import bank statements.** CSV, OFX or QFX from any bank or credit card. Columns, date format and sign conventions are detected automatically. Re-importing the same file skips duplicates.
- **Auto-categorize.** Hundreds of merchant keywords cover groceries, dining, rent, utilities, subscriptions and more. Change one transaction's category and every other transaction from that merchant follows. Future imports remember it too.
- **Auto-build a budget.** One click averages your last 3 complete months of spending into a monthly budget per category, plus expected income.
- **Track the budget.** See budget vs. spent vs. remaining for any month, with over-budget categories flagged.
- **Net worth calculator.** List assets and debts, update balances, and watch your net worth trend over time.
- **Dashboard.** Shows income, spending, savings rate, spending by category and the last 6 months at a glance.

## Run it

No install and no build step. Pick one:

1. **Simplest:** double-click `index.html` to open it in Chrome or Edge.
2. **Local server:** `npx serve .` or `python -m http.server`, then open the URL it prints.

Try it with the files in `samples/`.

## Getting statements from your bank

Log in, open the account, and look for **Download transactions**, **Export** or **Download activity**. Choose **CSV**, or **OFX / QFX / Quicken** if CSV isn't offered. PDF statements aren't supported, but nearly every bank offers CSV next to the PDF.

Import checking and credit card statements both. Card payments from checking are categorized as **Transfers** and ignored in spending totals, so purchases aren't counted twice.

## Where your data is stored

| Layer | What it does |
| --- | --- |
| Browser storage | Always on. Every change saves instantly and survives closing the browser. Lost if you clear site data. |
| **Data file (recommended)** | *Data & backup → Auto-save to a file.* Every change is also written to a JSON file you choose (Chrome/Edge). Put it in your **OneDrive / Google Drive / Dropbox** folder for a free cloud backup that syncs between computers. |
| Backups | *Download backup* saves a dated copy. *Restore from backup* loads one back. |

> ⚠️ Never commit your real data file or bank statements to this repo. `.gitignore` already excludes `*.csv`, `*.ofx`, `*.qfx` and `*.json` outside `samples/`.

## Tests

```
node tests/importers.test.js
```

## Project layout

```
index.html          app shell
css/styles.css      styles (light + dark mode)
js/categorize.js    categories, merchant keywords, auto-categorization
js/importers.js     CSV / OFX parsing and column detection
js/storage.js       browser storage, linked data file, backups
js/app.js           views and interactions
samples/            fake statements for trying it out
tests/              parser and categorizer tests
```
