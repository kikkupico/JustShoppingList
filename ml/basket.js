// Market-basket analysis: which products you tend to buy together.
// Association rules A → B scored by confidence and lift, mined from receipts.

export function mineRules(history, { minSupport = 4, minLift = 1.3, minConfidence = 0.5 } = {}) {
  // One basket per trip day: set of product keys.
  const baskets = new Map();
  for (const h of history.items.values()) {
    for (const d of h.days) {
      if (!baskets.has(d)) baskets.set(d, new Set());
      baskets.get(d).add(h.key);
    }
  }
  const N = baskets.size;
  if (N < 5) return [];
  const single = new Map(), pair = new Map();
  for (const b of baskets.values()) {
    const arr = [...b];
    for (const a of arr) single.set(a, (single.get(a) || 0) + 1);
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const k = arr[i] < arr[j] ? `${arr[i]}\u0000${arr[j]}` : `${arr[j]}\u0000${arr[i]}`;
        pair.set(k, (pair.get(k) || 0) + 1);
      }
    }
  }
  const rules = [];
  for (const [k, n] of pair) {
    if (n < minSupport) continue;
    const [a, b] = k.split('\u0000');
    for (const [x, y] of [[a, b], [b, a]]) {
      const conf = n / single.get(x);
      const lift = conf / (single.get(y) / N);
      if (lift >= minLift && conf >= minConfidence) rules.push({ from: x, to: y, support: n, confidence: conf, lift });
    }
  }
  return rules.sort((p, q) => q.confidence * Math.log(q.lift) - p.confidence * Math.log(p.lift));
}

// Given what's already on the list, suggest companions.
export function companions(rules, listKeys, { limit = 6 } = {}) {
  const have = new Set(listKeys);
  const best = new Map();
  for (const r of rules) {
    if (!have.has(r.from) || have.has(r.to)) continue;
    const score = r.confidence * Math.log(r.lift);
    const cur = best.get(r.to);
    if (!cur || score > cur.score) best.set(r.to, { key: r.to, because: r.from, confidence: r.confidence, lift: r.lift, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
