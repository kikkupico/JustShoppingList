// Data access for the CLI agents. Runs over the snapshot the browser sends with
// each request (receipts, on-device forecasts, list): the helper keeps no data.

const r2 = (x) => Math.round(x * 100) / 100;
const norm = (s) => String(s || '').toLowerCase();

// receipts arrive compact: items are [name, qty, price, category]
export function lines(snapshot) {
  const out = [];
  for (const r of snapshot.receipts || []) {
    for (const [name, qty, price, category] of r.items || []) {
      out.push({ date: r.date, store: r.store, name, qty, price, category });
    }
  }
  return out;
}

const inRange = (d, from, to) => (!from || d >= from) && (!to || d <= to);

export function searchPurchases(snapshot, { query, category, store, from, to, limit = 50 }) {
  const terms = norm(query).split(/\s+/).filter(Boolean);
  const hits = lines(snapshot).filter(l =>
    inRange(l.date, from, to) &&
    (!category || norm(l.category) === norm(category)) &&
    (!store || norm(l.store).includes(norm(store))) &&
    terms.every(t => norm(l.name).includes(t)));
  const spend = hits.reduce((a, l) => a + (l.price || 0), 0);
  return { matches: hits.length, total_spend: r2(spend), lines: hits.slice(-limit) };
}

export function spendSummary(snapshot, { group_by, from, to, limit = 25 }) {
  const m = new Map();
  if (group_by === 'store' || group_by === 'month') {
    for (const r of snapshot.receipts || []) {
      if (!inRange(r.date, from, to)) continue;
      const k = group_by === 'store' ? (r.store || 'Unknown') : r.date.slice(0, 7);
      const e = m.get(k) || { key: k, total: 0, trips: 0 };
      e.total += r.total || 0; e.trips++;
      m.set(k, e);
    }
  } else {
    for (const l of lines(snapshot)) {
      if (!inRange(l.date, from, to)) continue;
      const k = group_by === 'category' ? (l.category || 'other') : l.name;
      const e = m.get(k) || { key: k, total: 0, count: 0 };
      e.total += l.price || 0; e.count++;
      m.set(k, e);
    }
  }
  let rows = [...m.values()].map(e => ({ ...e, total: r2(e.total) }));
  rows = group_by === 'month' ? rows.sort((a, b) => a.key.localeCompare(b.key)) : rows.sort((a, b) => b.total - a.total);
  return { group_by, from: from || null, to: to || null, rows: rows.slice(0, limit), grand_total: r2(rows.reduce((a, e) => a + e.total, 0)) };
}

export function itemHistory(snapshot, { name }) {
  const terms = norm(name).split(/\s+/).filter(Boolean);
  const hits = lines(snapshot).filter(l => terms.every(t => norm(l.name).includes(t)));
  const byName = new Map();
  for (const l of hits) {
    if (!byName.has(l.name)) byName.set(l.name, []);
    byName.get(l.name).push({ date: l.date, store: l.store, qty: l.qty, unit_price: l.price != null && l.qty ? r2(l.price / l.qty) : null });
  }
  const forecast = (snapshot.predictions || []).filter(p => terms.every(t => norm(p.name).includes(t)));
  return { products: [...byName].slice(0, 8).map(([n, purchases]) => ({ name: n, purchases: purchases.slice(-30) })), forecast };
}

// Everything a CLI agent gets to read for a chat: pre-aggregated so plain file
// reading is enough, with query.mjs for anything finer.
export function workspaceData(snapshot) {
  return {
    'receipts.json': snapshot.receipts || [],
    'forecast.json': { model_accuracy: snapshot.model, predictions: snapshot.predictions || [] },
    'insights.json': {
      today: snapshot.today,
      summary: snapshot.summary,
      monthly_spend: snapshot.monthly,
      month_forecast: snapshot.month_forecast,
      spend_by_category_last_90_days: spendSummary(snapshot, { group_by: 'category', from: daysBefore(snapshot.today, 90) }).rows,
      spend_by_store: spendSummary(snapshot, { group_by: 'store' }).rows,
      top_items_by_spend: spendSummary(snapshot, { group_by: 'item', limit: 30 }).rows,
      price_alerts: snapshot.price_alerts,
      cheaper_elsewhere: snapshot.cheaper_elsewhere,
      bought_together: snapshot.together,
    },
    'list.json': snapshot.list || [],
  };
}

function daysBefore(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

// `node query.mjs <command> '<json args>'`, run by the agent inside its workspace.
export function runQuery(snapshot, command, args = {}) {
  switch (command) {
    case 'search': return searchPurchases(snapshot, args);
    case 'spend': return spendSummary(snapshot, { group_by: 'month', ...args });
    case 'item': return itemHistory(snapshot, args);
    default: throw new Error(`Unknown command "${command}". Use: search, spend, item`);
  }
}
