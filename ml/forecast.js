// Repurchase forecasting, trained on your own receipts.
//
// Two layers:
//  1. Per-item interval model: purchase gaps are fitted with a recency-weighted
//     log-normal. Given days since the last purchase, it gives the probability
//     the item runs out before your next trip (a conditional hazard).
//  2. A logistic-regression "will I buy it on the next trip?" model trained on
//     every past trip × product pair (features: how overdue it is, interval
//     regularity, how often it's bought, the hazard from layer 1...). It learns
//     how *you* shop, e.g. whether you buy ahead or wait until you run out.
//
// When there isn't enough history to train layer 2, layer 1 is used alone.
import { median } from './text.js';

const SQRT2 = Math.SQRT2;

// Abramowitz–Stegun erf approximation (|err| < 1.5e-7)
function erf(x) {
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
const lognormCdf = (x, mu, sigma) => x <= 0 ? 0 : 0.5 * (1 + erf((Math.log(x) - mu) / (sigma * SQRT2)));

// Recency-weighted log-normal fit of gaps (newer gaps matter more).
export function fitIntervals(intervals, decay = 0.85) {
  const xs = intervals.filter(x => x > 0);
  if (!xs.length) return null;
  let w = 1, sw = 0, s = 0;
  const ws = [];
  for (let i = xs.length - 1; i >= 0; i--) { ws[i] = w; sw += w; s += w * Math.log(xs[i]); w *= decay; }
  const mu = s / sw;
  let v = 0;
  for (let i = 0; i < xs.length; i++) v += ws[i] * (Math.log(xs[i]) - mu) ** 2;
  // Floor sigma: with 1–2 gaps we don't actually know the spread.
  const sigma = Math.max(0.25, Math.sqrt(v / sw), xs.length < 3 ? 0.5 : 0);
  return { mu, sigma, mean: Math.exp(mu), n: xs.length };
}

// P(next purchase happens within `ahead` days | not bought for `since` days)
export function hazard(fit, since, ahead) {
  if (!fit) return 0;
  const F0 = lognormCdf(since, fit.mu, fit.sigma);
  const F1 = lognormCdf(since + ahead, fit.mu, fit.sigma);
  if (F0 >= 0.9999) return 0.98;
  return Math.min(0.99, Math.max(0, (F1 - F0) / (1 - F0)));
}

// Feature vector for one product as of day `asOf`, history strictly before it.
function featuresAt(days, asOf, horizon, tripCountBefore) {
  const past = [];
  for (const d of days) { if (d < asOf) past.push(d); else break; }
  if (past.length < 2) return null;
  const intervals = past.slice(1).map((d, i) => d - past[i]);
  const fit = fitIntervals(intervals);
  if (!fit) return null;
  const since = asOf - past[past.length - 1];
  const med = median(intervals);
  const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  const sd = Math.sqrt(intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / intervals.length);
  const h = hazard(fit, since, horizon);
  return {
    x: [
      Math.log((since + 1) / (med + 1)), // overdue ratio (log)
      Math.log1p(past.length),           // how established the habit is
      Math.min(2, sd / (mean || 1)),     // irregularity
      h,                                 // layer-1 probability
      Math.min(1, past.length / Math.max(1, tripCountBefore)), // share of trips
      Math.log1p(since),
    ],
    fit, since, hazard: h,
  };
}

class Logistic {
  constructor(d) { this.w = new Array(d).fill(0); this.b = 0; this.mean = null; this.std = null; }
  _norm(x) { return x.map((v, i) => (v - this.mean[i]) / this.std[i]); }
  fit(X, y, { epochs = 300, lr = 0.3, l2 = 0.01 } = {}) {
    const d = X[0].length, n = X.length;
    this.mean = Array.from({ length: d }, (_, j) => X.reduce((a, r) => a + r[j], 0) / n);
    this.std = Array.from({ length: d }, (_, j) => Math.sqrt(X.reduce((a, r) => a + (r[j] - this.mean[j]) ** 2, 0) / n) || 1);
    const Z = X.map(r => this._norm(r));
    // Class balance: purchases are rarer than non-purchases.
    const pos = y.reduce((a, b) => a + b, 0);
    const wPos = n / (2 * Math.max(1, pos)), wNeg = n / (2 * Math.max(1, n - pos));
    for (let e = 0; e < epochs; e++) {
      const g = new Array(d).fill(0); let gb = 0;
      for (let i = 0; i < n; i++) {
        const p = this._sig(Z[i]);
        const err = (p - y[i]) * (y[i] ? wPos : wNeg);
        for (let j = 0; j < d; j++) g[j] += err * Z[i][j];
        gb += err;
      }
      for (let j = 0; j < d; j++) this.w[j] -= lr * (g[j] / n + l2 * this.w[j]);
      this.b -= lr * gb / n;
    }
    return this;
  }
  _sig(z) { let s = this.b; for (let j = 0; j < z.length; j++) s += this.w[j] * z[j]; return 1 / (1 + Math.exp(-s)); }
  predict(x) { return this._sig(this._norm(x)); }
}

const MAX_TRAIN_TRIPS = 60;

export const FEATURE_NAMES = ['overdue', 'habit', 'irregularity', 'hazard', 'trip share', 'days since'];

// Build training rows from history: for each past trip, every product with
// enough earlier history is a row; label = bought on that trip.
function trainingRows(history, upToTrip = Infinity) {
  const { trips, items } = history;
  const X = [], y = [];
  const end = Math.min(trips.length, upToTrip);
  // Recent trips only: keeps training fast on years of history and tracks
  // habits as they change.
  for (let t = Math.max(3, end - MAX_TRAIN_TRIPS); t < end; t++) {
    const day = trips[t];
    const gap = trips[t] - trips[t - 1];
    for (const h of items.values()) {
      const f = featuresAt(h.days, day, Math.max(1, gap), t);
      if (!f) continue;
      X.push(f.x);
      y.push(h.days.includes(day) ? 1 : 0);
    }
  }
  return { X, y };
}

export function trainModel(history, opts = {}) {
  const { X, y } = trainingRows(history, opts.upToTrip);
  const pos = y.reduce((a, b) => a + b, 0);
  if (X.length < 40 || pos < 5 || pos === X.length) return null;
  const m = new Logistic(X[0].length).fit(X, y);
  m.samples = X.length;
  return m;
}

function typicalTripGap(trips) {
  if (trips.length < 2) return 7;
  const gaps = trips.slice(1).map((d, i) => d - trips[i]).slice(-12);
  return Math.max(1, Math.round(median(gaps)));
}

// Predictions for the next trip. Returns products sorted by probability.
export function predict(history, { today, horizon, model } = {}) {
  const { trips, items } = history;
  const H = horizon || typicalTripGap(trips);
  const out = [];
  for (const h of items.values()) {
    const past = h.days.filter(d => d <= today);
    if (!past.length) continue;
    const last = past[past.length - 1];
    const since = today - last;
    let prob, fit = null, dueDay = null, reason;
    const f = featuresAt(h.days, today + 1, H, trips.length);
    if (f) {
      fit = f.fit;
      prob = model ? model.predict(f.x) : f.hazard;
      // Blend toward the hazard when the model saw little data.
      if (model && model.samples < 200) prob = 0.5 * prob + 0.5 * f.hazard;
      dueDay = last + Math.round(fit.mean);
      const overdue = today - dueDay;
      reason = overdue > 0
        ? `usually every ${Math.round(fit.mean)} days, ${overdue} day${overdue === 1 ? '' : 's'} overdue`
        : `usually every ${Math.round(fit.mean)} days, due in ${-overdue} day${overdue === -1 ? '' : 's'}`;
    } else {
      // Bought once: weak prior that decays with time.
      prob = 0.08 * Math.exp(-since / 60);
      reason = 'bought once';
    }
    out.push({
      key: h.key, name: h.name, category: h.category,
      prob, lastDay: last, since, dueDay,
      interval: fit ? fit.mean : null,
      count: past.length,
      qty: h.typicalQty,
      unitPrice: h.typicalUnit,
      reason,
    });
  }
  return out.sort((a, b) => b.prob - a.prob);
}

// Honest offline evaluation: train on all but the last `k` trips, predict
// each held-out trip, and score the list we would have suggested.
export function backtest(history, { k = 4, threshold = 0.5 } = {}) {
  const { trips, items } = history;
  if (trips.length < 10) return null;
  let tp = 0, fp = 0, fn = 0, hits = 0, tried = 0;
  // One model trained before all held-out trips (cheaper than refitting per trip).
  const model = trainModel(history, { upToTrip: trips.length - k });
  for (let t = trips.length - k; t < trips.length; t++) {
    const day = trips[t];
    const gap = trips[t] - trips[t - 1];
    const sub = { trips: trips.slice(0, t), items };
    const preds = predict(sub, { today: day - 1, horizon: gap, model })
      .filter(p => p.lastDay < day);
    const actual = new Set();
    for (const h of items.values()) if (h.days.includes(day) && h.days[0] < day) actual.add(h.key);
    const suggested = new Set(preds.filter(p => p.prob >= threshold).map(p => p.key));
    for (const key of suggested) actual.has(key) ? tp++ : fp++;
    for (const key of actual) if (!suggested.has(key)) fn++;
    // top-10 hit rate
    const top = preds.slice(0, 10);
    hits += top.filter(p => actual.has(p.key)).length;
    tried += Math.min(10, top.length);
  }
  const precision = tp / Math.max(1, tp + fp);
  const recall = tp / Math.max(1, tp + fn);
  return {
    precision, recall,
    f1: precision + recall ? 2 * precision * recall / (precision + recall) : 0,
    top10: hits / Math.max(1, tried),
    trips: k,
  };
}
