// Text helpers shared by the ML modules. Pure functions, no DOM, no deps.

const SIZE_RE = /\b\d+(?:[.,]\d+)?\s*(?:kg|g|gr|lb|lbs|oz|ml|l|ltr|ct|pk|pack|gal|dz)\b/gi;
const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'with', 'pack', 'pk', 'ct', 'each', 'ea']);

// Light singulariser: good enough for grocery nouns, no NLP dependency.
export function singular(w) {
  if (w.length <= 3) return w;
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(ches|shes|sses|xes|oes)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w) && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

export function tokens(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(SIZE_RE, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 1 && !STOP.has(w))
    .map(singular);
}

// Canonical item key: "Organic Bananas 2lb" → "organic banana"
export function itemKey(name) {
  return tokens(name).join(' ');
}

export function titleCase(s) {
  return String(s).replace(/\b\w/g, c => c.toUpperCase());
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

// Similarity in [0,1] mixing token overlap (Jaccard) and edit distance.
export function similarity(a, b) {
  if (a === b) return 1;
  const ta = new Set(a.split(' ')), tb = new Set(b.split(' '));
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const jac = inter / (ta.size + tb.size - inter || 1);
  const ed = 1 - levenshtein(a, b) / Math.max(a.length, b.length, 1);
  return Math.max(jac, ed);
}

// Groups receipt item keys that are probably the same product (OCR typos,
// "banana" vs "organic banana" is kept separate on purpose: different product).
// Returns Map rawKey → canonicalKey, canonical = most frequent spelling.
export function clusterKeys(keyCounts, { threshold = 0.86, aliases = {} } = {}) {
  const keys = [...keyCounts.keys()].sort((a, b) => keyCounts.get(b) - keyCounts.get(a));
  const canon = new Map();
  const heads = [];
  for (const k of keys) {
    if (aliases[k]) { canon.set(k, aliases[k]); continue; }
    let best = null, bestSim = 0;
    for (const h of heads) {
      if (Math.abs(h.length - k.length) > 4) continue;
      const s = similarity(k, h);
      if (s > bestSim) { bestSim = s; best = h; }
    }
    if (best && bestSim >= threshold && k.length >= 5) canon.set(k, best);
    else { canon.set(k, k); heads.push(k); }
  }
  return canon;
}

export const DAY = 86400000;
export const toDay = (d) => Math.floor(new Date(d + (String(d).length === 10 ? 'T00:00:00Z' : '')).getTime() / DAY);
export const fromDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
// Day number of the *local* calendar date (so "today" flips at local midnight).
export const todayDay = () => { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); };

export function median(xs) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
