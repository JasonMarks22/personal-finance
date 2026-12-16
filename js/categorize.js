/* Categories, keyword rules and auto-categorization. Works in the browser (window.Cat) and in Node (module.exports). */
(function (root) {
  'use strict';

  // [name, type]  type: income | expense | savings | transfer
  const DEFAULT_CATEGORIES = [
    ['Income', 'income'],
    ['Housing', 'expense'],
    ['Utilities', 'expense'],
    ['Groceries', 'expense'],
    ['Dining Out', 'expense'],
    ['Transportation', 'expense'],
    ['Shopping', 'expense'],
    ['Subscriptions', 'expense'],
    ['Health', 'expense'],
    ['Insurance', 'expense'],
    ['Entertainment', 'expense'],
    ['Travel', 'expense'],
    ['Personal Care', 'expense'],
    ['Education', 'expense'],
    ['Kids & Pets', 'expense'],
    ['Gifts & Donations', 'expense'],
    ['Fees & Interest', 'expense'],
    ['Debt Payments', 'expense'],
    ['Savings & Investing', 'savings'],
    ['Transfers', 'transfer'],
    ['Uncategorized', 'expense'],
  ];

  const PROTECTED = ['Income', 'Uncategorized', 'Transfers'];

  // Keywords are matched against the normalized description at the start of a word.
  // Longer keywords win, so "uber eats" beats "uber".
  const KEYWORDS = {
    'Income': ['payroll', 'direct dep', 'direct deposit', 'salary', 'paycheck', 'dividend', 'interest paid', 'interest earned', 'tax refund', 'irs treas'],
    'Housing': ['rent', 'mortgage', 'hoa', 'property mgmt', 'property management', 'apartments', 'landlord'],
    'Utilities': ['electric', 'energy', 'water', 'sewer', 'gas co', 'comcast', 'xfinity', 'spectrum', 'verizon', 'at t', 't mobile', 'tmobile', 'internet', 'utility', 'utilities', 'pg e', 'duke energy'],
    'Groceries': ['grocery', 'groceries', 'kroger', 'safeway', 'whole foods', 'trader joe', 'aldi', 'publix', 'costco', 'heb', 'wegmans', 'food lion', 'sprouts', 'albertsons', 'instacart', 'market basket', 'giant eagle', 'meijer', 'supermarket'],
    'Dining Out': ['restaurant', 'mcdonald', 'starbucks', 'chipotle', 'doordash', 'uber eats', 'grubhub', 'postmates', 'cafe', 'coffee', 'pizza', 'taco', 'burger', 'wendy', 'subway', 'chick fil', 'dunkin', 'panera', 'kfc', 'sushi', 'grill', 'diner', 'bakery'],
    'Transportation': ['uber', 'lyft', 'shell', 'chevron', 'exxon', 'mobil', 'bp', 'sunoco', 'valero', 'speedway', 'circle k', 'wawa', 'gas station', 'fuel', 'parking', 'toll', 'ezpass', 'e zpass', 'transit', 'dmv', 'jiffy lube', 'autozone'],
    'Shopping': ['amazon', 'amzn', 'target', 'walmart', 'best buy', 'ebay', 'etsy', 'ikea', 'home depot', 'lowes', 'macys', 'tj maxx', 'marshalls', 'old navy', 'nike', 'apple store', 'wayfair', 'kohls'],
    'Subscriptions': ['netflix', 'spotify', 'hulu', 'disney plus', 'apple com', 'youtube', 'prime video', 'amazon prime', 'hbo', 'paramount', 'peacock', 'audible', 'patreon', 'icloud', 'google storage', 'adobe', 'microsoft'],
    'Health': ['pharmacy', 'cvs', 'walgreens', 'rite aid', 'doctor', 'dental', 'dentist', 'medical', 'clinic', 'hospital', 'optometr', 'gym', 'fitness', 'planet fitness'],
    'Insurance': ['geico', 'progressive', 'state farm', 'allstate', 'insurance', 'liberty mutual'],
    'Entertainment': ['steam', 'playstation', 'xbox', 'nintendo', 'cinema', 'amc', 'regal', 'ticketmaster', 'stubhub', 'concert', 'bowling'],
    'Travel': ['airline', 'airlines', 'delta air', 'united air', 'southwest', 'american air', 'jetblue', 'hotel', 'airbnb', 'marriott', 'hilton', 'hyatt', 'expedia', 'booking com'],
    'Personal Care': ['salon', 'barber', 'sephora', 'ulta', 'nail salon'],
    'Education': ['tuition', 'university', 'college', 'udemy', 'coursera'],
    'Kids & Pets': ['petco', 'petsmart', 'chewy', 'veterinary', 'vet clinic', 'daycare', 'childcare'],
    'Gifts & Donations': ['donation', 'charity', 'gofundme', 'church'],
    'Fees & Interest': ['service fee', 'monthly fee', 'late fee', 'atm fee', 'foreign transaction fee', 'interest charge', 'finance charge', 'overdraft'],
    'Debt Payments': ['loan pmt', 'loan payment', 'student loan', 'navient', 'nelnet', 'sallie mae', 'auto loan', 'car payment'],
    'Savings & Investing': ['vanguard', 'fidelity', 'schwab', 'robinhood', 'betterment', 'wealthfront', 'acorns', 'brokerage', 'to savings', 'ira contrib'],
    'Transfers': ['transfer', 'zelle', 'venmo', 'cash app', 'payment thank you', 'autopay', 'credit card payment', 'card payment', 'online payment', 'epay', 'mobile payment'],
  };

  // Words that banks add to descriptions but that say nothing about the merchant.
  const NOISE = new Set(['pos', 'debit', 'card', 'purchase', 'checkcard', 'visa', 'mastercard', 'authorized', 'on', 'recurring', 'ach', 'web', 'id', 'ppd', 'sq', 'tst', 'pp', 'dda', 'withdrawal', 'preauthorized', 'des', 'indn', 'co', 'inc', 'llc', 'the', 'www', 'com', 'ca', 'ny', 'tx', 'fl']);

  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/&/g, ' ')
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter(w => w && !/\d/.test(w))
      .join(' ');
  }

  // A short, stable key for "the same merchant": first two meaningful words.
  function merchantKey(desc) {
    const words = norm(desc).split(' ').filter(w => w.length > 1 && !NOISE.has(w));
    return words.slice(0, 2).join(' ');
  }

  const DEFAULT_RULES = Object.entries(KEYWORDS)
    .flatMap(([cat, kws]) => kws.map(k => ({ match: norm(k), category: cat })))
    .sort((a, b) => b.match.length - a.match.length);

  function matches(padded, kw) {
    return kw && padded.includes(' ' + kw);
  }

  // userRules: [{ match, category }], learned when the user re-categorizes a transaction.
  function categorize(desc, amount, userRules) {
    const padded = ' ' + norm(desc) + ' ';
    const user = (userRules || []).slice().sort((a, b) => b.match.length - a.match.length);
    for (const r of user) if (matches(padded, r.match)) return r.category;
    for (const r of DEFAULT_RULES) {
      if (!matches(padded, r.match)) continue;
      if (r.category === 'Income' && amount < 0) continue;
      return r.category;
    }
    return amount > 0 ? 'Income' : 'Uncategorized';
  }

  function defaultCategories() {
    return DEFAULT_CATEGORIES.map(([name, type]) => ({ name, type, budget: 0 }));
  }

  const api = { defaultCategories, categorize, merchantKey, norm, PROTECTED };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Cat = api;
})(typeof window !== 'undefined' ? window : globalThis);
