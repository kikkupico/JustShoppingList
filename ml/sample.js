// Deterministic synthetic shopping history, for trying the app and for tests.
import { fromDay, todayDay } from './text.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// [name, category, every N days, unit price]
const CATALOG = [
  ['Whole Milk 1 Gal', 'dairy', 6, 3.79],
  ['Free Range Eggs 12ct', 'dairy', 9, 4.49],
  ['Bananas', 'produce', 7, 1.69],
  ['Sourdough Bread', 'bakery', 8, 5.49],
  ['Greek Yogurt', 'dairy', 10, 5.99],
  ['Baby Spinach', 'produce', 11, 3.99],
  ['Chicken Breast', 'meat', 9, 9.99],
  ['Coffee Beans', 'drinks', 20, 12.99],
  ['Cheddar Cheese', 'dairy', 16, 4.99],
  ['Pasta', 'other', 18, 1.99],
  ['Tomato Sauce', 'other', 18, 2.79],
  ['Paper Towels', 'household', 30, 8.99],
  ['Dish Soap', 'household', 45, 3.49],
  ['Apples', 'produce', 10, 4.29],
  ['Orange Juice', 'drinks', 12, 4.79],
  ['Salmon Fillet', 'seafood', 21, 13.49],
  ['Frozen Peas', 'frozen', 25, 2.49],
  ['Tortilla Chips', 'snacks', 14, 3.99],
  ['Salsa', 'snacks', 14, 3.49],
  ['Butter', 'dairy', 21, 4.99],
];
// Bought together with the key item (gives basket analysis something to find).
const COMPANION = { 'Salsa': 'Tortilla Chips', 'Tomato Sauce': 'Pasta' };
const STORES = [['Green Grocer', 1.0], ['Value Mart', 0.9]];

export function sampleReceipts({ days = 180, seed = 7, end = todayDay() } = {}) {
  const rand = rng(seed);
  const start = end - days;
  const nextDue = CATALOG.map(([, , every]) => start + Math.floor(rand() * every));
  const receipts = [];
  let day = start;
  let n = 0;
  while (day < end) {
    // Shop roughly weekly, Saturday-ish, sometimes a mid-week top-up.
    day += rand() < 0.25 ? 3 + Math.floor(rand() * 2) : 6 + Math.floor(rand() * 3);
    if (day >= end) break;
    const [store, factor] = STORES[rand() < 0.7 ? 0 : 1];
    const inflation = 1 + (day - start) / days * 0.06; // ~6% drift over the period
    const items = [];
    const bought = new Set();
    CATALOG.forEach(([name, category, every, price], i) => {
      const lead = COMPANION[name];
      if (lead ? !(bought.has(lead) && rand() < 0.85) : day < nextDue[i]) return;
      bought.add(name);
      const qty = name === 'Bananas' || name === 'Apples' ? 1 + Math.floor(rand() * 2) : 1;
      const unit = Math.round(price * factor * inflation * (0.95 + rand() * 0.1) * 100) / 100;
      items.push({ name, category, qty, price: Math.round(unit * qty * 100) / 100, catSource: 'sample' });
      nextDue[i] = day + Math.round(every * (0.75 + rand() * 0.5));
    });
    if (!items.length) continue;
    const total = Math.round(items.reduce((a, it) => a + it.price, 0) * 100) / 100;
    receipts.push({ id: `sample-${n++}`, date: fromDay(day), store, currency: 'USD', total, items, source: 'sample' });
  }
  return receipts;
}
