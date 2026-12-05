// Category classifier: multinomial naive Bayes over word tokens and character
// trigrams. Seeded from the keyword dictionary, then learns from your receipts
// and every category correction you make. Trains in milliseconds on-device.
import { tokens } from './text.js';

export function features(name) {
  const out = [];
  const toks = tokens(name);
  toks.forEach((t, i) => {
    out.push('w:' + t);
    // The last word is usually the product head ("chocolate MILK")
    if (i === toks.length - 1) out.push('h:' + t);
    const p = `^${t}$`;
    for (let j = 0; j + 3 <= p.length; j++) out.push('c:' + p.slice(j, j + 3));
  });
  return out;
}

export class NaiveBayes {
  constructor(categories, alpha = 0.5) {
    this.categories = categories;
    this.alpha = alpha;
    this.docCount = Object.fromEntries(categories.map(c => [c, 0]));
    this.featCount = Object.fromEntries(categories.map(c => [c, new Map()]));
    this.featTotal = Object.fromEntries(categories.map(c => [c, 0]));
    this.vocab = new Set();
    this.docs = 0;
  }

  learn(name, cat, weight = 1) {
    if (!this.featCount[cat]) return;
    const fs = features(name);
    if (!fs.length) return;
    this.docCount[cat] += weight;
    this.docs += weight;
    for (const f of fs) {
      const m = this.featCount[cat];
      m.set(f, (m.get(f) || 0) + weight);
      this.featTotal[cat] += weight;
      this.vocab.add(f);
    }
  }

  // → [{ cat, p }] sorted by probability
  scores(name) {
    const fs = features(name);
    const V = this.vocab.size || 1;
    const logs = this.categories.map(c => {
      let lp = Math.log((this.docCount[c] + 1) / (this.docs + this.categories.length));
      const m = this.featCount[c], tot = this.featTotal[c];
      for (const f of fs) {
        if (!this.vocab.has(f)) continue;
        lp += Math.log(((m.get(f) || 0) + this.alpha) / (tot + this.alpha * V));
      }
      return lp;
    });
    const mx = Math.max(...logs);
    const ex = logs.map(l => Math.exp(l - mx));
    const z = ex.reduce((a, b) => a + b, 0);
    return this.categories.map((c, i) => ({ cat: c, p: ex[i] / z })).sort((a, b) => b.p - a.p);
  }

  predict(name) {
    if (!features(name).length) return { cat: 'other', p: 0 };
    return this.scores(name)[0];
  }
}

// Build a model from: keyword seeds, receipt lines, explicit user labels.
export function trainClassifier({ categories, seeds = {}, receipts = [], labels = {} }) {
  const nb = new NaiveBayes(categories);
  for (const [cat, words] of Object.entries(seeds)) {
    for (const w of words) nb.learn(w, cat, 1);
  }
  for (const r of receipts) {
    for (const it of r.items || []) {
      // Receipt lines whose category came from a person or the agent count more.
      if (it.category && it.catSource && it.catSource !== 'model') nb.learn(it.name, it.category, 2);
    }
  }
  for (const [name, cat] of Object.entries(labels)) nb.learn(name, cat, 5);
  return nb;
}
