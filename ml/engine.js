// Puts the ML pieces together into one "insights" object for the UI and the
// agent. Everything here runs on-device.
import { buildHistory } from './history.js';
import { trainClassifier } from './classifier.js';
import { trainModel, predict, backtest, FEATURE_NAMES } from './forecast.js';
import { mineRules, companions } from './basket.js';
import * as A from './analytics.js';
import { todayDay, fromDay, itemKey } from './text.js';

export const CATEGORIES = ['produce', 'bakery', 'meat', 'seafood', 'dairy', 'frozen', 'snacks', 'drinks', 'household', 'other'];

export function buildInsights({ receipts, labels = {}, aliases = {}, seeds = {}, horizon = 0, today = todayDay() }) {
  const t0 = performance.now();
  const classifier = trainClassifier({ categories: CATEGORIES, seeds, receipts, labels });
  const history = buildHistory(receipts, { aliases });
  // Fill in missing categories with the classifier.
  for (const h of history.items.values()) {
    const label = labels[h.key];
    if (label) h.category = label;
    else if (!h.category) h.category = classifier.predict(h.name).cat;
  }
  const model = trainModel(history);
  const predictions = predict(history, { today, horizon: horizon || undefined, model });
  const rules = mineRules(history);
  const months = A.spendByMonth(receipts);
  // The current month is partial: show it, but don't let it drag the forecast down.
  const thisMonth = fromDay(today).slice(0, 7);
  const complete = months.filter(m => m.month < thisMonth);
  const trends = A.priceTrends(history);
  const insights = {
    today, classifier, history, model, predictions, rules,
    backtest: backtest(history),
    featureWeights: model ? FEATURE_NAMES.map((n, i) => ({ name: n, w: model.w[i] })) : [],
    summary: A.summary(receipts),
    months,
    monthForecast: A.forecastMonthly(complete),
    thisMonth,
    categories: A.spendByCategory(receipts, { since: fromDay(today - 90) }),
    stores: A.spendByStore(receipts),
    topItems: A.topItems(history),
    trends,
    alerts: A.priceAlerts(trends),
    cheaper: A.storeComparison(history),
    trainMs: 0,
  };
  insights.trainMs = Math.round(performance.now() - t0);
  return insights;
}

export function categorize(insights, labels, name) {
  const k = itemKey(name);
  if (labels[k]) return labels[k];
  const h = insights?.history.items.get(insights.history.canon.get(k) || k);
  if (h?.category) return h.category;
  return insights ? insights.classifier.predict(name).cat : 'other';
}

export function suggestCompanions(insights, listTexts) {
  if (!insights) return [];
  const keys = listTexts.map(t => { const k = itemKey(t); return insights.history.canon.get(k) || k; });
  return companions(insights.rules, keys).map(c => ({ ...c, name: insights.history.items.get(c.key)?.name || c.key, fromName: insights.history.items.get(c.because)?.name || c.because }));
}

// Compact, JSON-safe snapshot sent to the local agent helper with each request.
export function agentSnapshot(insights, receipts, list) {
  const r2 = (x) => x == null ? null : Math.round(x * 100) / 100;
  return {
    today: fromDay(insights.today),
    summary: insights.summary,
    receipts: receipts.map(r => ({
      date: r.date, store: r.store || '', total: r2(A.receiptTotal(r)),
      items: r.items.map(it => [it.name, it.qty ?? 1, r2(it.price), it.category || null]),
    })),
    predictions: insights.predictions.slice(0, 60).map(p => ({
      name: p.name, category: p.category, prob: r2(p.prob), interval_days: p.interval ? Math.round(p.interval) : null,
      days_since: p.since, last: fromDay(p.lastDay), times_bought: p.count, qty: p.qty, unit_price: r2(p.unitPrice), reason: p.reason,
    })),
    model: insights.backtest ? { ...insights.backtest, samples: insights.model?.samples ?? 0 } : null,
    monthly: insights.months,
    month_forecast: insights.monthForecast,
    price_alerts: insights.alerts.slice(0, 15).map(a => ({ name: a.name, usual: a.usual, latest: a.latest, jump_pct: Math.round(a.jumpPct) })),
    cheaper_elsewhere: insights.cheaper.slice(0, 15).map(c => ({ name: c.name, stores: c.stores })),
    together: insights.rules.slice(0, 25).map(r => ({ from: insights.history.items.get(r.from)?.name, to: insights.history.items.get(r.to)?.name, confidence: r2(r.confidence), lift: r2(r.lift) })),
    list: list.map(i => ({ text: i.text, checked: !!i.checked, category: i.cat || null })),
  };
}
