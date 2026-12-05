// Unit tests for the on-device ML modules. Run: node tests/ml.test.mjs
import assert from 'node:assert/strict';
import { itemKey, clusterKeys, similarity } from '../ml/text.js';
import { trainClassifier } from '../ml/classifier.js';
import { buildHistory } from '../ml/history.js';
import { fitIntervals, hazard, trainModel, predict, backtest } from '../ml/forecast.js';
import { spendByMonth, priceTrends, forecastMonthly, storeComparison, summary } from '../ml/analytics.js';
import { mineRules, companions } from '../ml/basket.js';
import { sampleReceipts } from '../ml/sample.js';

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('✓', name); };

test('itemKey normalises sizes, plurals, case', () => {
  assert.equal(itemKey('Organic Bananas 2lb'), 'organic banana');
  assert.equal(itemKey('Free Range EGGS 12ct'), 'free range egg');
  assert.equal(itemKey('Berries'), 'berry');
});

test('clusterKeys merges OCR typos but keeps distinct products', () => {
  const counts = new Map([['mozzarella', 5], ['mozarella', 1], ['banana', 4], ['organic banana', 3]]);
  const c = clusterKeys(counts);
  assert.equal(c.get('mozarella'), 'mozzarella');
  assert.equal(c.get('organic banana'), 'organic banana');
  assert.ok(similarity('milk', 'milk') === 1);
});

test('classifier learns from seeds and corrections', () => {
  const nb = trainClassifier({
    categories: ['produce', 'dairy', 'other'],
    seeds: { produce: ['apple', 'banana', 'kale'], dairy: ['milk', 'cheese', 'yogurt'] },
    labels: { 'Oat Drink': 'dairy' },
  });
  assert.equal(nb.predict('Granny Smith Apples').cat, 'produce');
  assert.equal(nb.predict('Skim Milk').cat, 'dairy');
  assert.equal(nb.predict('Oat Drink Barista').cat, 'dairy');
});

test('interval fit + hazard behave sensibly', () => {
  const fit = fitIntervals([7, 7, 8, 6, 7]);
  assert.ok(Math.abs(fit.mean - 7) < 0.6);
  assert.ok(hazard(fit, 6, 3) > 0.6, 'nearly due → high');
  assert.ok(hazard(fit, 0, 2) < 0.1, 'just bought → low');
});

const receipts = sampleReceipts({ days: 200, seed: 3, end: 20000 });
const history = buildHistory(receipts);

test('history builds trips and products', () => {
  assert.ok(history.trips.length > 20);
  assert.ok(history.items.has('whole milk'));
});

test('logistic model trains and beats chance in backtest', () => {
  const model = trainModel(history);
  assert.ok(model, 'model trained');
  const bt = backtest(history, { k: 5 });
  console.log('   backtest', JSON.stringify(Object.fromEntries(Object.entries(bt).map(([k, v]) => [k, +v.toFixed(2)]))));
  assert.ok(bt.top10 > 0.4, `top10 ${bt.top10}`);
  assert.ok(bt.f1 > 0.4, `f1 ${bt.f1}`);
});

test('predict ranks overdue staples high', () => {
  const model = trainModel(history);
  const preds = predict(history, { today: 20000, model });
  assert.ok(preds.length > 10);
  assert.ok(preds[0].prob >= preds[preds.length - 1].prob);
  const milk = preds.find(p => p.key === 'whole milk');
  assert.ok(milk.interval > 3 && milk.interval < 10, `milk interval ${milk.interval}`);
});

test('analytics: months, trends, forecast, stores', () => {
  const months = spendByMonth(receipts);
  assert.ok(months.length >= 6);
  const f = forecastMonthly(months);
  assert.ok(f.next > 0 && f.low <= f.next && f.high >= f.next);
  const trends = priceTrends(history);
  const coffee = trends.find(t => t.key === 'coffee bean');
  assert.ok(coffee, 'coffee trend');
  assert.ok(storeComparison(history).length > 0);
  assert.ok(summary(receipts).avgBasket > 0);
});

test('basket rules find chips → salsa', () => {
  const rules = mineRules(history);
  const r = rules.find(x => x.from === 'tortilla chip' && x.to === 'salsa');
  assert.ok(r, 'rule found');
  const c = companions(rules, ['tortilla chip']);
  assert.equal(c[0].key, 'salsa');
});

console.log(`\n${n} passed`);
