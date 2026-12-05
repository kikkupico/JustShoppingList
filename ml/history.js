// Turns raw receipts into a purchase history: shopping trips, and per-product
// timelines keyed by a canonical item key (OCR spelling variants merged).
import { itemKey, clusterKeys, toDay, titleCase, median } from './text.js';

// receipts: [{ id, date:'YYYY-MM-DD', store, items:[{ name, qty, price, category }] }]
export function buildHistory(receipts, { aliases = {} } = {}) {
  const valid = receipts.filter(r => r && r.date && Array.isArray(r.items));
  const keyCounts = new Map();
  for (const r of valid) {
    for (const it of r.items) {
      const k = it.key || itemKey(it.name);
      if (k) keyCounts.set(k, (keyCounts.get(k) || 0) + 1);
    }
  }
  const canon = clusterKeys(keyCounts, { aliases });

  const tripDays = new Set();
  const items = new Map(); // key → { key, names:Map, purchases:[{day, qty, price, unit, store, category}] }

  for (const r of valid) {
    const day = toDay(r.date);
    tripDays.add(day);
    for (const it of r.items) {
      const raw = it.key || itemKey(it.name);
      if (!raw) continue;
      const key = canon.get(raw) || raw;
      let h = items.get(key);
      if (!h) { h = { key, names: new Map(), purchases: [], cats: new Map() }; items.set(key, h); }
      h.names.set(it.name, (h.names.get(it.name) || 0) + 1);
      if (it.category) h.cats.set(it.category, (h.cats.get(it.category) || 0) + 1);
      const qty = Number(it.qty) > 0 ? Number(it.qty) : 1;
      const price = Number.isFinite(Number(it.price)) && it.price !== null && it.price !== '' ? Number(it.price) : null;
      h.purchases.push({ day, qty, price, unit: price != null ? price / qty : null, store: r.store || '', receiptId: r.id });
    }
  }

  for (const h of items.values()) {
    h.purchases.sort((a, b) => a.day - b.day);
    // Same product twice on one receipt/day is one purchase event.
    const byDay = [];
    for (const p of h.purchases) {
      const last = byDay[byDay.length - 1];
      if (last && last.day === p.day) {
        last.qty += p.qty;
        if (p.price != null) last.price = (last.price ?? 0) + p.price;
        last.unit = last.price != null ? last.price / last.qty : null;
      } else byDay.push({ ...p });
    }
    h.events = byDay;
    h.days = byDay.map(p => p.day);
    h.name = titleCase(pickMost(h.names) || h.key);
    h.category = pickMost(h.cats) || null;
    h.intervals = h.days.slice(1).map((d, i) => d - h.days[i]);
    h.typicalQty = Math.max(1, Math.round(median(byDay.map(p => p.qty))));
    const units = byDay.map(p => p.unit).filter(u => u != null && u > 0);
    h.typicalUnit = units.length ? median(units) : null;
  }

  const trips = [...tripDays].sort((a, b) => a - b);
  return { trips, items, canon };
}

function pickMost(m) {
  let best = null, n = -1;
  for (const [k, v] of m) if (v > n) { n = v; best = k; }
  return best;
}
