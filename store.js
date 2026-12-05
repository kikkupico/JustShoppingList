// localStorage-backed store (see data-loss.md for why not IndexedDB).
// Receipt images are never stored; only the extracted lines.
import { itemKey } from './ml/text.js';

const K = {
  receipts: 'sl_receipts',
  list: 'sl_list',
  labels: 'sl_labels',     // item name key → category the user chose
  aliases: 'sl_aliases',   // receipt key → canonical key the user merged into
  settings: 'sl_settings',
  migrated: 'sl_migrated_v1',
};

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch (e) {
    console.error('Storage write failed', e);
    window.dispatchEvent(new CustomEvent('sl-toast', { detail: 'Could not save: device storage may be full.' }));
    return false;
  }
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

// ── Receipts ────────────────────────────────────────────────────────────────
export const getReceipts = () => read(K.receipts, []);
export function saveReceipt(r) {
  const all = getReceipts();
  const clean = {
    ...r,
    id: r.id || uid(),
    items: (r.items || []).filter(it => it.name && it.name.trim()).map(it => ({
      ...it, name: it.name.trim(), key: itemKey(it.name),
      qty: Number(it.qty) > 0 ? Number(it.qty) : 1,
      price: it.price === '' || it.price == null || isNaN(Number(it.price)) ? null : Number(it.price),
    })),
    createdAt: r.createdAt || new Date().toISOString(),
  };
  const i = all.findIndex(x => x.id === clean.id);
  if (i >= 0) all[i] = clean; else all.push(clean);
  all.sort((a, b) => a.date < b.date ? -1 : 1);
  write(K.receipts, all);
  return clean;
}
export const deleteReceipt = (id) => write(K.receipts, getReceipts().filter(r => r.id !== id));
export const setReceipts = (rs) => write(K.receipts, rs);

// ── Shopping list ───────────────────────────────────────────────────────────
// item: { id, text, checked, cat, source: 'manual'|'forecast'|'agent'|'basket', note, addedAt, checkedAt }
export const getList = () => read(K.list, []);
export const setList = (items) => write(K.list, items);

// One-time import of the old checklist app's lists, read-only: old keys are never deleted.
export function migrateOld() {
  if (localStorage.getItem(K.migrated)) return 0;
  localStorage.setItem(K.migrated, '1');
  const notes = read('jsl_notes', []);
  if (!Array.isArray(notes) || !notes.length) return 0;
  const list = getList();
  const have = new Set(list.map(i => itemKey(i.text)));
  let n = 0;
  for (const note of notes) {
    for (const it of note.items || []) {
      const text = (it.text || '').trim();
      if (!text || it.checked || have.has(itemKey(text))) continue;
      have.add(itemKey(text));
      list.push({ id: uid(), text, checked: false, cat: it.cat || null, source: 'manual', addedAt: Date.now() });
      n++;
    }
  }
  setList(list);
  return n;
}

// ── Learning signals ───────────────────────────────────────────────────────
export const getLabels = () => read(K.labels, {});
export function setLabel(name, cat) { const l = getLabels(); l[itemKey(name) || name] = cat; write(K.labels, l); }
export const getAliases = () => read(K.aliases, {});
export function setAlias(from, to) { const a = getAliases(); a[from] = to; write(K.aliases, a); }

// ── Settings ────────────────────────────────────────────────────────────────
const DEFAULT_SETTINGS = { helperUrl: 'http://127.0.0.1:8787', helperToken: '', agentCli: '', currency: '$', horizon: 0 };
export const getSettings = () => ({ ...DEFAULT_SETTINGS, ...read(K.settings, {}) });
export const saveSettings = (s) => write(K.settings, { ...getSettings(), ...s });

// ── Backup ──────────────────────────────────────────────────────────────────
export function exportAll() {
  const { helperToken, ...settings } = getSettings(); // never export the pairing token
  return { app: 'justshoppinglist', version: 2, exportedAt: new Date().toISOString(),
    receipts: getReceipts(), list: getList(), labels: getLabels(), aliases: getAliases(), settings };
}
export function importAll(data) {
  if (!data || data.app !== 'justshoppinglist' || !Array.isArray(data.receipts)) throw new Error('Not a JustShoppingList backup');
  write(K.receipts, data.receipts);
  write(K.list, data.list || []);
  write(K.labels, data.labels || {});
  write(K.aliases, data.aliases || {});
  if (data.settings) saveSettings(data.settings);
}
export function clearAll() {
  for (const k of [K.receipts, K.list, K.labels, K.aliases]) localStorage.removeItem(k);
}
