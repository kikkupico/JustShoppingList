// Spending analytics over receipts + purchase history. Pure functions.
import { toDay, fromDay, median } from './text.js';

const round2 = (x) => Math.round(x * 100) / 100;

export function receiptTotal(r) {
  if (Number.isFinite(Number(r.total)) && Number(r.total) > 0) return Number(r.total);
  return round2((r.items || []).reduce((a, it) => a + (Number(it.price) || 0), 0));
}

export const monthOf = (date) => String(date).slice(0, 7);

export function spendByMonth(receipts) {
  const m = new Map();
  for (const r of receipts) m.set(monthOf(r.date), (m.get(monthOf(r.date)) || 0) + receiptTotal(r));
  const months = [...m.keys()].sort();
  if (!months.length) return [];
  // Fill gaps so charts and forecasts see zero months.
  const out = [];
  let [y, mo] = months[0].split('-').map(Number);
  const [ly, lm] = months[months.length - 1].split('-').map(Number);
  while (y < ly || (y === ly && mo <= lm)) {
    const key = `${y}-${String(mo).padStart(2, '0')}`;
    out.push({ month: key, total: round2(m.get(key) || 0) });
    if (++mo > 12) { mo = 1; y++; }
  }
  return out;
}

function groupSum(receipts, keyFn, { since } = {}) {
  const m = new Map();
  for (const r of receipts) {
    if (since && r.date < since) continue;
    for (const it of r.items || []) {
      const k = keyFn(it, r);
      m.set(k, (m.get(k) || 0) + (Number(it.price) || 0));
    }
  }
  return [...m].map(([key, total]) => ({ key, total: round2(total) })).sort((a, b) => b.total - a.total);
}

export const spendByCategory = (receipts, opts) => groupSum(receipts, it => it.category || 'other', opts);

export function spendByStore(receipts, { since } = {}) {
  const m = new Map();
  for (const r of receipts) {
    if (since && r.date < since) continue;
    const k = r.store || 'Unknown';
    const e = m.get(k) || { key: k, total: 0, trips: 0 };
    e.total += receiptTotal(r); e.trips++;
    m.set(k, e);
  }
  return [...m.values()].map(e => ({ ...e, total: round2(e.total), avg: round2(e.total / e.trips) })).sort((a, b) => b.total - a.total);
}

export function topItems(history, { by = 'spend', limit = 10 } = {}) {
  const rows = [...history.items.values()].map(h => ({
    key: h.key, name: h.name, category: h.category,
    count: h.events.length,
    spend: round2(h.events.reduce((a, p) => a + (p.price || 0), 0)),
  }));
  rows.sort((a, b) => by === 'count' ? b.count - a.count : b.spend - a.spend);
  return rows.slice(0, limit);
}

// Theil–Sen slope: median of pairwise slopes, robust to OCR price glitches.
export function theilSen(points) {
  const slopes = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const dx = points[j].x - points[i].x;
      if (dx) slopes.push((points[j].y - points[i].y) / dx);
    }
  }
  return slopes.length ? median(slopes) : 0;
}

// Per-item unit-price trend in % per 30 days, plus latest-vs-usual change.
export function priceTrends(history, { minPoints = 3 } = {}) {
  const out = [];
  for (const h of history.items.values()) {
    const pts = h.events.filter(p => p.unit > 0).map(p => ({ x: p.day, y: p.unit, store: p.store }));
    if (pts.length < minPoints) continue;
    const base = median(pts.map(p => p.y));
    const slope = theilSen(pts);
    const latest = pts[pts.length - 1];
    const prior = median(pts.slice(0, -1).map(p => p.y));
    out.push({
      key: h.key, name: h.name, category: h.category,
      points: pts.map(p => ({ date: fromDay(p.x), unit: round2(p.y), store: p.store })),
      usual: round2(base),
      latest: round2(latest.y),
      monthlyPct: base ? (slope * 30 / base) * 100 : 0,
      jumpPct: prior ? ((latest.y - prior) / prior) * 100 : 0,
    });
  }
  return out;
}

export function priceAlerts(trends, { jump = 12 } = {}) {
  return trends.filter(t => t.jumpPct >= jump).sort((a, b) => b.jumpPct - a.jumpPct);
}

// Cheapest store per product (needs the product bought at 2+ stores).
export function storeComparison(history) {
  const out = [];
  for (const h of history.items.values()) {
    const by = new Map();
    for (const p of h.events) {
      if (!(p.unit > 0) || !p.store) continue;
      if (!by.has(p.store)) by.set(p.store, []);
      by.get(p.store).push(p.unit);
    }
    if (by.size < 2) continue;
    const stores = [...by].map(([store, us]) => ({ store, unit: round2(median(us)) })).sort((a, b) => a.unit - b.unit);
    const saving = stores[stores.length - 1].unit - stores[0].unit;
    if (saving > 0) out.push({ key: h.key, name: h.name, stores, saving: round2(saving), savingPct: saving / stores[stores.length - 1].unit * 100 });
  }
  return out.sort((a, b) => b.savingPct - a.savingPct);
}

// Holt's linear exponential smoothing for next month's spend, with a simple
// residual-based interval.
export function forecastMonthly(series, { alpha = 0.5, beta = 0.3 } = {}) {
  const ys = series.map(s => s.total);
  if (ys.length < 3) return null;
  let level = ys[0], trend = ys[1] - ys[0];
  const resid = [];
  for (let i = 1; i < ys.length; i++) {
    const pred = level + trend;
    resid.push(ys[i] - pred);
    const prevLevel = level;
    level = alpha * ys[i] + (1 - alpha) * (level + trend);
    trend = beta * (level - prevLevel) + (1 - beta) * trend;
  }
  const next = Math.max(0, level + trend);
  const rmse = Math.sqrt(resid.reduce((a, r) => a + r * r, 0) / resid.length);
  return { next: round2(next), low: round2(Math.max(0, next - 1.28 * rmse)), high: round2(next + 1.28 * rmse), trend: round2(trend) };
}

export function summary(receipts) {
  if (!receipts.length) return null;
  const totals = receipts.map(receiptTotal);
  const days = receipts.map(r => toDay(r.date));
  const span = Math.max(1, Math.max(...days) - Math.min(...days));
  const spend = totals.reduce((a, b) => a + b, 0);
  return {
    receipts: receipts.length,
    spend: round2(spend),
    avgBasket: round2(spend / receipts.length),
    perWeek: round2(spend / span * 7),
    tripsPerWeek: receipts.length / span * 7,
    first: fromDay(Math.min(...days)),
    last: fromDay(Math.max(...days)),
  };
}
