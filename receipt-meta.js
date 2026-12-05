// Receipt header/footer fields from OCR text: store, date, total.
// Rule-based so the on-device path works with no network.

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

function validDate(y, m, d) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function findDate(text) {
  let m = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/);
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3];
    // Ambiguous a/b: if the first part can't be a month it's day-first.
    return a > 12 ? validDate(y, b, a) : validDate(y, a, b);
  }
  m = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,4})[a-z]*\.?,?\s+(\d{2,4})\b/);
  if (m && MONTHS[m[2].toLowerCase()]) return validDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  m = text.match(/\b([A-Za-z]{3,4})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{2,4})\b/);
  if (m && MONTHS[m[1].toLowerCase()]) return validDate(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
  return null;
}

const MONEY = /[-]?[$£€₹]?\s?(\d{1,5}[.,]\d{2})\b/g;

export function findTotal(text) {
  const lines = text.split('\n');
  let best = null;
  for (const line of lines) {
    if (!/\b(total|amount\s+due|balance\s+due|grand\s+total)\b/i.test(line)) continue;
    if (/\b(sub-?\s?total|tax|savings|items?)\b/i.test(line) && !/grand/i.test(line)) continue;
    const vals = [...line.matchAll(MONEY)].map(x => Number(x[1].replace(',', '.')));
    if (vals.length) best = Math.max(best ?? 0, vals[vals.length - 1]);
  }
  return best;
}

export function findStore(text) {
  for (const raw of text.split('\n').slice(0, 6)) {
    const line = raw.trim();
    const letters = (line.match(/[A-Za-z]/g) || []).length;
    if (letters < 3 || letters / line.length < 0.6) continue;
    if (/\b(receipt|welcome|tel|phone|www|http|street|st\.|ave|road|rd\.)\b/i.test(line)) continue;
    return line.replace(/\s{2,}/g, ' ').replace(/\b\w+/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase());
  }
  return '';
}

export function extractReceiptMeta(text) {
  return { store: findStore(text), date: findDate(text), total: findTotal(text) };
}
