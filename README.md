# Personal Finance

An all-in-one personal finance app: budget maker & tracker, bank statement import and net worth calculator. No account is needed to use it; create one when you want your data saved and available on any device.

**Open the app:** https://jasonmarks22.github.io/personal-finance/

## Features

- **Import bank statements.** CSV, OFX or QFX from any bank or credit card. Columns, date format and sign conventions are detected automatically. Re-importing the same file skips duplicates.
- **Auto-categorize.** Hundreds of merchant keywords cover groceries, dining, rent, utilities, subscriptions and more. Change one transaction's category and every other transaction from that merchant follows. Future imports remember it too.
- **Auto-build a budget.** One click averages your last 3 complete months of spending into a monthly budget per category, plus expected income.
- **Track the budget.** See budget vs. spent vs. remaining for any month, with over-budget categories flagged.
- **Net worth calculator.** List assets and debts, update balances, and watch your net worth trend over time.
- **Dashboard.** Shows income, spending, savings rate, spending by category and the last 6 months at a glance.
- **Edit anything.** Change any transaction's date, description, account, amount or category right in the table; rename or retype categories; rename accounts; edit learned rules; remove a whole import in one step.
- **Backups.** Download everything as one file at any time, and restore from it.

## First-time setup

You can use everything straight away without an account. Until you sign in, your data is kept only in that browser (localStorage) and the app says so in the sidebar.

1. To save it, open **Account & data** and choose **Create account**. Anything you entered without an account moves into the new account.
2. Use any address in email format (email confirmation is off) and a password of at least 10 characters. You're signed straight in.
3. Up to **10** accounts can exist; after that the database refuses new sign-ups. Each person sees only their own data.

## Security

| Protection | How |
| --- | --- |
| Only you can read your data | Postgres row-level security: every query is limited to the signed-in user's own row. Anonymous visitors get "permission denied". |
| No one else can sign up | A database trigger refuses new accounts once 10 exist. |
| No secrets in this repo | The app only contains Supabase's *publishable* key, which is designed to be public. RLS does the protecting. Never add a `service_role` / secret key. |
| Script injection (XSS) blocked | Everything displayed is HTML-escaped, and a strict Content-Security-Policy only allows scripts that ship with the app. No inline scripts and no third-party CDNs; `supabase-js` is vendored in `vendor/`, verified against the npm registry checksum. |
| Unattended screens | Automatic sign-out after 30 minutes of inactivity. Signing out clears your data from the page. |
| Two devices editing at once | Every save carries a version number. A stale tab can't overwrite newer data; it asks you to reload instead. |
| Data hygiene | `.gitignore` blocks statements (`*.csv`, `*.ofx`, `*.qfx`) and data files (`*.json`) from being committed. Search engines are asked not to index the app. |

Supabase's security advisor reports no issues for this project.

## How it's built

- **Hosting:** GitHub Pages serves the static files from `main`.
- **Login + database:** Supabase (free tier). Your data is one JSON document in `public.finance_data`. The setup SQL is in `supabase/migrations/`.
- **Keep-alive:** free Supabase projects pause after 7 days without use. `.github/workflows/keepalive.yml` pings a harmless function every 3 days. GitHub turns off scheduled workflows after 60 days with no commits; if that happens, re-enable it in the **Actions** tab.

### Querying your data with SQL

In the Supabase dashboard's SQL editor, or pgAdmin connected with the database connection string:

```sql
select date, description, amount, category
from public.my_transactions
order by date desc;
```

## Bank statements

Log in to your bank, open the account, and look for **Download transactions** or **Export**. Choose **CSV**, or **OFX / QFX / Quicken**. PDF statements aren't supported.

Import checking and credit card statements both. Card payments from checking are categorized as **Transfers** and ignored in spending totals, so purchases aren't counted twice.

## Development

No build step. Serve the folder with any static server (for example `npx serve .`) and open it.

```
node tests/importers.test.js     # parser and categorizer tests
```

```
index.html          app shell + Content-Security-Policy
css/styles.css      styles (light + dark mode)
js/config.js        Supabase URL + publishable key (public by design)
js/cloud.js         login, loading and saving with version checks
js/categorize.js    categories, merchant keywords, auto-categorization
js/importers.js     CSV / OFX parsing and column detection
js/app.js           views and interactions
vendor/             supabase-js 2.120.1 (MIT), Archivo typeface (SIL Open Font License)
supabase/           database migrations (RLS, 10-account sign-up limit)
samples/            fake statements for trying it out
```
