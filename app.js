import { h, render } from 'preact';
import { useState, useEffect, useMemo, useRef, useCallback } from 'preact/hooks';
import htm from 'htm';
import * as S from './store.js';
import { buildInsights, categorize, suggestCompanions, agentSnapshot, CATEGORIES } from './ml/engine.js';
import { itemKey, fromDay, todayDay } from './ml/text.js';
import { sampleReceipts } from './ml/sample.js';
import { extractReceiptMeta } from './receipt-meta.js';
import * as helper from './helper.js';

const html = htm.bind(h);

// parser.js (compromise NLP) gives OCR line parsing and the keyword seeds for
// the category model. Loaded lazily, from vendor/, so it's offline too.
let parserMod = null;
const loadParser = () => parserMod ? Promise.resolve(parserMod) : import('./parser.js').then(m => (parserMod = m));

const money = (x, cur = '$') => x == null || isNaN(x) ? '—' : `${x < 0 ? '-' : ''}${cur}${Math.abs(x).toFixed(2)}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const CAT_EMOJI = { produce: '🥬', bakery: '🥖', meat: '🥩', seafood: '🐟', dairy: '🥛', frozen: '🧊', snacks: '🍿', drinks: '🥤', household: '🧻', other: '🛒' };

function toast(msg) { window.dispatchEvent(new CustomEvent('sl-toast', { detail: msg })); }

// ─── App ─────────────────────────────────────────────────────────────────────

function App() {
  const [tab, setTab] = useState(() => location.hash.slice(1) || 'list');
  const [receipts, setReceipts] = useState(S.getReceipts);
  const [list, setListState] = useState(S.getList);
  const [labels, setLabels] = useState(S.getLabels);
  const [aliases] = useState(S.getAliases);
  const [settings, setSettingsState] = useState(S.getSettings);
  const [seeds, setSeeds] = useState(null);
  const [helperStatus, setHelperStatus] = useState({ state: 'unknown' });
  const [toastMsg, setToastMsg] = useState(null);
  const [chatSeed, setChatSeed] = useState(null);

  useEffect(() => {
    const n = S.migrateOld();
    if (n) { setListState(S.getList()); toast(`Imported ${n} items from your old lists`); }
    loadParser().then(m => setSeeds(m.CATEGORY_KEYWORDS)).catch(() => setSeeds({}));
    const onToast = (e) => { setToastMsg(e.detail); setTimeout(() => setToastMsg(null), 3500); };
    window.addEventListener('sl-toast', onToast);
    return () => window.removeEventListener('sl-toast', onToast);
  }, []);

  useEffect(() => { location.hash = tab; }, [tab]);

  const insights = useMemo(() => seeds ? buildInsights({ receipts, labels, aliases, seeds, horizon: settings.horizon }) : null,
    [receipts, labels, aliases, seeds, settings.horizon]);

  const setList = useCallback((fn) => setListState(prev => { const next = typeof fn === 'function' ? fn(prev) : fn; S.setList(next); return next; }), []);
  const setSettings = (s) => { S.saveSettings(s); setSettingsState(S.getSettings()); };
  const refreshReceipts = () => setReceipts(S.getReceipts());
  const learnLabel = (name, cat) => { S.setLabel(name, cat); setLabels(S.getLabels()); };

  const checkHelper = useCallback(async (s = settings) => {
    if (!s.helperToken) { setHelperStatus({ state: 'unpaired' }); return; }
    try {
      const r = await helper.health(s);
      if (!r.clis?.length) { setHelperStatus({ state: 'down', error: 'Helper running, but no agent CLI found on this computer' }); return; }
      const chosen = r.clis.some(c => c.id === s.agentCli) ? s.agentCli : r.default;
      setHelperStatus({ state: 'ok', ...r, default: chosen });
    }
    catch (e) { setHelperStatus({ state: 'down', error: e.message }); }
  }, [settings]);
  useEffect(() => { checkHelper(); }, [settings.helperUrl, settings.helperToken, settings.agentCli]);

  const addToList = useCallback((entries) => {
    setList(prev => {
      const have = new Set(prev.filter(i => !i.checked).map(i => itemKey(i.text)));
      const next = [...prev];
      let added = 0;
      for (const e of entries) {
        const text = e.text.trim();
        const k = itemKey(text);
        if (!text || have.has(k)) continue;
        have.add(k);
        // Re-adding a checked item un-checks it instead of duplicating.
        const done = next.findIndex(i => i.checked && itemKey(i.text) === k);
        const item = { id: S.uid(), text, checked: false, cat: e.cat || categorize(insights, labels, text), source: e.source || 'manual', note: e.note || '', addedAt: Date.now() };
        if (done >= 0) next[done] = { ...next[done], checked: false, source: item.source, note: item.note };
        else next.push(item);
        added++;
      }
      if (added) toast(`Added ${added} item${added === 1 ? '' : 's'} to your list`);
      return next;
    });
  }, [insights, labels]);

  const askAgent = (prompt) => { setChatSeed({ prompt, at: Date.now() }); setTab('assistant'); };

  const tabs = [['list', 'List', '📝'], ['receipts', 'Receipts', '🧾'], ['predict', 'Predict', '🔮'], ['insights', 'Insights', '📊'], ['assistant', 'Assistant', '✨'], ['settings', 'Settings', '⚙️']];
  const ctx = { receipts, list, setList, labels, learnLabel, settings, setSettings, insights, helperStatus, checkHelper, addToList, refreshReceipts, askAgent, chatSeed };

  return html`
    <div class="shell">
      <header class="top">
        <div class="brand">🛒 JustShoppingList</div>
        <${HelperBadge} status=${helperStatus} onClick=${() => setTab('settings')} />
      </header>
      <nav class="tabs" role="tablist">
        ${tabs.map(([id, label, icon]) => html`
          <button role="tab" aria-selected=${tab === id} class=${tab === id ? 'on' : ''} onClick=${() => setTab(id)}>
            <span class="ti">${icon}</span><span class="tl">${label}</span>
          </button>`)}
      </nav>
      <main>
        ${tab === 'list' && html`<${ListTab} ...${ctx} />`}
        ${tab === 'receipts' && html`<${ReceiptsTab} ...${ctx} />`}
        ${tab === 'predict' && html`<${PredictTab} ...${ctx} />`}
        ${tab === 'insights' && html`<${InsightsTab} ...${ctx} />`}
        ${tab === 'assistant' && html`<${AssistantTab} ...${ctx} />`}
        ${tab === 'settings' && html`<${SettingsTab} ...${ctx} />`}
      </main>
      ${toastMsg && html`<div class="toast" role="status">${toastMsg}</div>`}
    </div>`;
}

function agentLabel(status, settings) {
  const id = settings.agentCli || status.default;
  return status.clis?.find(c => c.id === id)?.label || 'Agent';
}

function HelperBadge({ status, onClick }) {
  const map = { ok: ['ok', `Agent: ${status.clis?.find(c => c.id === status.default)?.label || 'online'}`], down: ['off', 'Agent offline'], unpaired: ['off', 'On-device only'], unknown: ['off', '…'] };
  const [cls, label] = map[status.state] || map.unknown;
  return html`<button class=${`badge ${cls}`} onClick=${onClick} title="Local agent helper (runs agent CLIs on your computer)"><span class="dot"></span>${label}</button>`;
}

// ─── List ────────────────────────────────────────────────────────────────────

function ListTab({ list, setList, insights, learnLabel, addToList, settings, askAgent, helperStatus }) {
  const [text, setText] = useState('');
  const [editingCat, setEditingCat] = useState(null);
  const open = list.filter(i => !i.checked);
  const done = list.filter(i => i.checked);
  const onList = new Set(open.map(i => insights?.history.canon.get(itemKey(i.text)) || itemKey(i.text)));

  const due = (insights?.predictions || []).filter(p => p.prob >= 0.5 && !onList.has(p.key)).slice(0, 8);
  const comp = suggestCompanions(insights, open.map(i => i.text)).filter(c => !onList.has(c.key)).slice(0, 4);

  const submit = (e) => {
    e.preventDefault();
    const parts = text.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
    addToList(parts.map(t => ({ text: t })));
    setText('');
  };
  const toggle = (id) => setList(l => l.map(i => i.id === id ? { ...i, checked: !i.checked, checkedAt: Date.now() } : i));
  const remove = (id) => setList(l => l.filter(i => i.id !== id));
  const setCat = (item, cat) => { learnLabel(item.text, cat); setList(l => l.map(i => i.id === item.id ? { ...i, cat } : i)); setEditingCat(null); };

  const groups = CATEGORIES.map(c => [c, open.filter(i => (i.cat || 'other') === c)]).filter(([, is]) => is.length);
  const est = open.reduce((a, i) => {
    const k = insights?.history.canon.get(itemKey(i.text)) || itemKey(i.text);
    const hh = insights?.history.items.get(k);
    return a + (hh?.typicalUnit ? hh.typicalUnit * hh.typicalQty : 0);
  }, 0);

  return html`
    <section>
      <form class="add" onSubmit=${submit}>
        <input value=${text} onInput=${e => setText(e.target.value)} placeholder="Add items: milk, eggs, bread…" aria-label="Add items" />
        <button class="primary">Add</button>
      </form>

      ${(due.length > 0 || comp.length > 0) && html`
        <div class="card suggest">
          <div class="card-h">
            <h3>Suggested for this trip</h3>
            <div class="row">
              ${due.length > 0 && html`<button class="ghost" onClick=${() => addToList(due.map(p => ({ text: p.name, cat: p.category, source: 'forecast', note: p.reason })))}>Add all due</button>`}
              ${helperStatus.state === 'ok' && html`<button class="ghost" onClick=${() => askAgent('Plan my next shopping trip. Start from the forecast, check what is already on my list, and propose what to add with a short reason for each.')}>✨ Plan with agent</button>`}
            </div>
          </div>
          <div class="chips">
            ${due.map(p => html`<button class="chip" title=${p.reason} onClick=${() => addToList([{ text: p.name, cat: p.category, source: 'forecast', note: p.reason }])}>
              + ${p.name} <span class="muted">${pct(p.prob)}</span></button>`)}
            ${comp.map(c => html`<button class="chip alt" title=${`Bought with ${c.fromName} ${pct(c.confidence)} of the time`} onClick=${() => addToList([{ text: c.name, source: 'basket', note: `often bought with ${c.fromName}` }])}>
              + ${c.name} <span class="muted">with ${c.fromName}</span></button>`)}
          </div>
        </div>`}

      ${open.length === 0 && html`<p class="empty">Your list is empty. Add items above, or open <b>Predict</b> to build a list from your receipts.</p>`}

      ${groups.map(([cat, items]) => html`
        <div class="group">
          <h4>${CAT_EMOJI[cat]} ${cat}</h4>
          <ul class="items">
            ${items.map(i => html`
              <li key=${i.id}>
                <button class="check" aria-label=${`Check off ${i.text}`} onClick=${() => toggle(i.id)}></button>
                <span class="txt">${i.text}${i.note && html`<small class="muted"> · ${i.note}</small>`}</span>
                ${i.source !== 'manual' && html`<span class=${`src ${i.source}`} title=${`Added by ${i.source}`}>${i.source === 'agent' ? '✨' : i.source === 'basket' ? '🔗' : '🔮'}</span>`}
                ${editingCat === i.id
                  ? html`<select autofocus value=${i.cat || 'other'} onChange=${e => setCat(i, e.target.value)} onBlur=${() => setEditingCat(null)}>
                      ${CATEGORIES.map(c => html`<option value=${c}>${c}</option>`)}</select>`
                  : html`<button class="cat" title="Change category (the model learns from this)" onClick=${() => setEditingCat(i.id)}>${CAT_EMOJI[i.cat || 'other']}</button>`}
                <button class="x" aria-label=${`Remove ${i.text}`} onClick=${() => remove(i.id)}>×</button>
              </li>`)}
          </ul>
        </div>`)}

      ${open.length > 0 && est > 0 && html`<p class="muted right">Estimated total from your past prices: <b>${money(est, settings.currency)}</b></p>`}

      ${done.length > 0 && html`
        <details class="done">
          <summary>${done.length} checked off</summary>
          <ul class="items">
            ${done.map(i => html`<li key=${i.id} class="checked">
              <button class="check on" aria-label=${`Uncheck ${i.text}`} onClick=${() => toggle(i.id)}>✓</button>
              <span class="txt">${i.text}</span>
              <button class="x" aria-label=${`Remove ${i.text}`} onClick=${() => remove(i.id)}>×</button></li>`)}
          </ul>
          <button class="ghost" onClick=${() => setList(l => l.filter(i => !i.checked))}>Clear checked</button>
        </details>`}

      <div class="row gap">
        <button class="ghost" onClick=${() => navigator.clipboard?.writeText(open.map(i => i.text).join('\n')).then(() => toast('List copied'))}>Copy list</button>
        ${navigator.share && html`<button class="ghost" onClick=${() => navigator.share({ text: open.map(i => `• ${i.text}`).join('\n') }).catch(() => {})}>Share</button>`}
      </div>
    </section>`;
}

// ─── Receipts ────────────────────────────────────────────────────────────────

function ReceiptsTab({ receipts, refreshReceipts, settings, helperStatus, insights, labels, learnLabel, setList }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(null);
  const [engine, setEngine] = useState(helperStatus.state === 'ok' ? 'agent' : 'device');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState('');
  const fileRef = useRef();

  useEffect(() => { if (helperStatus.state !== 'ok' && engine === 'agent') setEngine('device'); }, [helperStatus.state]);

  const fromText = async (text, lines) => {
    const parser = await loadParser();
    const { items } = parser.extractItemsFromText(text, lines);
    const meta = extractReceiptMeta(text);
    return {
      date: meta.date || fromDay(todayDay()), store: meta.store, total: meta.total, source: 'ocr',
      items: items.map(it => ({ name: it.name, qty: it.qty, price: it.price ?? null, category: categorize(insights, labels, it.name), catSource: 'model' })),
    };
  };

  const onFiles = async (files) => {
    const file = files[0];
    if (!file) return;
    try {
      if (engine === 'agent') {
        setBusy(`${agentLabel(helperStatus, settings)} is reading the receipt… (this can take a minute)`);
        const r = await helper.extractReceipt(settings, file);
        setDraft({ ...r, date: r.date || fromDay(todayDay()), source: 'agent',
          items: r.items.map(it => ({ ...it, catSource: it.category ? 'agent' : 'model', category: it.category || categorize(insights, labels, it.name) })) });
      } else {
        setBusy('Loading on-device OCR…');
        const { recogniseReceipt } = await import('./ocr.js');
        const { text, lines } = await recogniseReceipt(file, (m) => {
          if (m.status === 'recognizing text') setBusy(`Reading receipt… ${Math.round(m.progress * 100)}%`);
        });
        setDraft(await fromText(text, lines));
      }
    } catch (e) {
      console.error(e);
      toast(`Couldn't read that receipt: ${e.message}`);
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const save = (r) => {
    const saved = S.saveReceipt(r);
    for (const it of saved.items) if (it.catSource === 'user') learnLabel(it.name, it.category);
    // Things you just bought come off the list.
    const bought = new Set(saved.items.map(it => insights?.history.canon.get(it.key) || it.key));
    setList(l => l.map(i => !i.checked && (bought.has(itemKey(i.text)) || bought.has(insights?.history.canon.get(itemKey(i.text)))) ? { ...i, checked: true, checkedAt: Date.now() } : i));
    refreshReceipts();
    setDraft(null);
    toast(`Saved receipt: ${saved.items.length} items`);
  };

  if (draft) return html`<${ReceiptEditor} draft=${draft} onSave=${save} onCancel=${() => setDraft(null)} settings=${settings}
    onDelete=${draft.id ? () => { S.deleteReceipt(draft.id); refreshReceipts(); setDraft(null); } : null} />`;

  return html`
    <section>
      <div class="card">
        <h3>Add a receipt</h3>
        <div class="seg" role="radiogroup" aria-label="How to read receipts">
          <button role="radio" aria-checked=${engine === 'device'} class=${engine === 'device' ? 'on' : ''} onClick=${() => setEngine('device')}>On-device OCR <small>offline</small></button>
          <button role="radio" aria-checked=${engine === 'agent'} class=${engine === 'agent' ? 'on' : ''} disabled=${helperStatus.state !== 'ok'} onClick=${() => setEngine('agent')}
            title=${helperStatus.state === 'ok' ? '' : 'Start the local agent helper (see Settings)'}>✨ ${helperStatus.state === 'ok' ? agentLabel(helperStatus, settings) : 'Agent'} <small>more accurate</small></button>
        </div>
        <div class="row gap">
          <label class="button primary">📷 Photo or file
            <input ref=${fileRef} type="file" accept=${engine === 'agent' ? 'image/*,application/pdf' : 'image/*'} hidden onChange=${e => onFiles(e.target.files)} disabled=${!!busy} />
          </label>
          <button class="ghost" onClick=${() => setPasteOpen(!pasteOpen)}>Paste text</button>
          <button class="ghost" onClick=${() => setDraft({ date: fromDay(todayDay()), store: '', total: null, source: 'manual', items: [{ name: '', qty: 1, price: null, category: 'other' }] })}>Enter by hand</button>
        </div>
        ${busy && html`<p class="busy"><span class="spinner"></span>${busy}</p>`}
        ${pasteOpen && html`
          <div class="paste">
            <textarea rows="8" placeholder="Paste receipt text, e.g. from an e-receipt email" value=${pasted} onInput=${e => setPasted(e.target.value)}></textarea>
            <button class="primary" disabled=${!pasted.trim()} onClick=${async () => { setDraft(await fromText(pasted)); setPasted(''); setPasteOpen(false); }}>Extract items</button>
          </div>`}
      </div>

      <h3>${receipts.length} receipt${receipts.length === 1 ? '' : 's'}</h3>
      ${receipts.length === 0 && html`<p class="empty">No receipts yet. Add one above, or load sample data in <b>Settings</b> to try out predictions and insights.</p>`}
      <ul class="receipts">
        ${[...receipts].reverse().map(r => html`
          <li key=${r.id} onClick=${() => setDraft(r)} tabindex="0" onKeyDown=${e => e.key === 'Enter' && setDraft(r)}>
            <div><b>${r.store || 'Unknown store'}</b><div class="muted">${r.date} · ${r.items.length} items ${r.source === 'agent' ? '· ✨' : ''}</div></div>
            <div class="amt">${money(r.total ?? r.items.reduce((a, i) => a + (i.price || 0), 0), settings.currency)}</div>
          </li>`)}
      </ul>
    </section>`;
}

function ReceiptEditor({ draft, onSave, onCancel, onDelete, settings }) {
  const [r, setR] = useState(() => ({ ...draft, items: draft.items.map(i => ({ ...i })) }));
  const setItem = (idx, patch) => setR(x => ({ ...x, items: x.items.map((it, i) => i === idx ? { ...it, ...patch } : it) }));
  const lineSum = r.items.reduce((a, i) => a + (Number(i.price) || 0), 0);
  const diff = r.total ? Number(r.total) - lineSum : 0;

  return html`
    <section>
      <div class="card">
        <div class="card-h"><h3>${draft.id ? 'Edit receipt' : 'Check the receipt'}</h3><button class="ghost" onClick=${onCancel}>Cancel</button></div>
        <div class="grid3">
          <label>Store<input value=${r.store || ''} onInput=${e => setR({ ...r, store: e.target.value })} /></label>
          <label>Date<input type="date" value=${r.date} onInput=${e => setR({ ...r, date: e.target.value })} /></label>
          <label>Total<input type="number" step="0.01" value=${r.total ?? ''} onInput=${e => setR({ ...r, total: e.target.value === '' ? null : Number(e.target.value) })} /></label>
        </div>
        <table class="edit">
          <thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Category</th><th></th></tr></thead>
          <tbody>
            ${r.items.map((it, idx) => html`
              <tr key=${idx}>
                <td><input aria-label="Item name" value=${it.name} onInput=${e => setItem(idx, { name: e.target.value })} /></td>
                <td><input aria-label="Quantity" class="num" type="number" min="0" step="any" value=${it.qty} onInput=${e => setItem(idx, { qty: e.target.value })} /></td>
                <td><input aria-label="Line price" class="num" type="number" step="0.01" value=${it.price ?? ''} onInput=${e => setItem(idx, { price: e.target.value })} /></td>
                <td><select aria-label="Category" value=${it.category || 'other'} onChange=${e => setItem(idx, { category: e.target.value, catSource: 'user' })}>
                  ${CATEGORIES.map(c => html`<option value=${c}>${CAT_EMOJI[c]} ${c}</option>`)}</select></td>
                <td><button class="x" aria-label="Delete row" onClick=${() => setR(x => ({ ...x, items: x.items.filter((_, i) => i !== idx) }))}>×</button></td>
              </tr>`)}
          </tbody>
        </table>
        <button class="ghost" onClick=${() => setR(x => ({ ...x, items: [...x.items, { name: '', qty: 1, price: null, category: 'other', catSource: 'user' }] }))}>+ Add row</button>
        <p class="muted">Items add up to <b>${money(lineSum, settings.currency)}</b>${r.total && Math.abs(diff) > 0.05 ? html` · <span class="warn">⚠ ${money(Math.abs(diff), settings.currency)} ${diff > 0 ? 'missing (tax or unread lines?)' : 'more than the total'}</span>` : ''}</p>
        <p class="muted small">Changing a category teaches the on-device classifier.</p>
        <div class="row gap">
          <button class="primary" onClick=${() => onSave(r)} disabled=${!r.date || !r.items.some(i => i.name.trim())}>Save receipt</button>
          ${onDelete && html`<button class="danger" onClick=${onDelete}>Delete</button>`}
        </div>
      </div>
    </section>`;
}

// ─── Predict ─────────────────────────────────────────────────────────────────

function PredictTab({ insights, list, addToList, settings, setSettings, helperStatus, askAgent }) {
  const [sel, setSel] = useState(null);
  const [showAll, setShowAll] = useState(false);
  if (!insights) return html`<p class="busy"><span class="spinner"></span>Training models…</p>`;
  if (!insights.history.trips.length) return html`<p class="empty">Predictions need receipts. Add a few, or load sample data in <b>Settings</b>.</p>`;

  const onList = new Set(list.filter(i => !i.checked).map(i => insights.history.canon.get(itemKey(i.text)) || itemKey(i.text)));
  const preds = insights.predictions.filter(p => p.count >= 2 || showAll);
  const selected = sel ?? new Set(preds.filter(p => p.prob >= 0.5 && !onList.has(p.key)).map(p => p.key));
  const toggle = (k) => { const s = new Set(selected); s.has(k) ? s.delete(k) : s.add(k); setSel(s); };
  const chosen = preds.filter(p => selected.has(p.key));
  const est = chosen.reduce((a, p) => a + (p.unitPrice ? p.unitPrice * p.qty : 0), 0);
  const bt = insights.backtest;

  return html`
    <section>
      <div class="card">
        <div class="card-h">
          <h3>Predicted list</h3>
          <label class="inline">Shopping within
            <select value=${settings.horizon} onChange=${e => { setSel(null); setSettings({ horizon: Number(e.target.value) }); }}>
              <option value="0">your usual gap</option>
              ${[3, 7, 14, 30].map(d => html`<option value=${d}>${d} days</option>`)}
            </select></label>
        </div>
        <table class="pred">
          <thead><tr><th></th><th>Item</th><th>Chance</th><th class="hide-s">Why</th><th class="num">Est.</th></tr></thead>
          <tbody>
            ${preds.slice(0, showAll ? 200 : 40).map(p => html`
              <tr key=${p.key} class=${onList.has(p.key) ? 'dim' : ''} onClick=${() => toggle(p.key)}>
                <td><input type="checkbox" checked=${selected.has(p.key)} aria-label=${`Select ${p.name}`} onClick=${e => e.stopPropagation()} onChange=${() => toggle(p.key)} /></td>
                <td>${CAT_EMOJI[p.category || 'other']} ${p.name}${onList.has(p.key) ? html` <small class="muted">on list</small>` : ''}</td>
                <td><div class="bar" title=${`${pct(p.prob)} chance you need it`}><i style=${`width:${Math.round(p.prob * 100)}%`}></i></div><small>${pct(p.prob)}</small></td>
                <td class="hide-s muted">${p.reason}</td>
                <td class="num">${p.unitPrice ? money(p.unitPrice * p.qty, settings.currency) : '—'}</td>
              </tr>`)}
          </tbody>
        </table>
        <label class="inline small"><input type="checkbox" checked=${showAll} onChange=${e => setShowAll(e.target.checked)} /> Include items bought only once</label>
        <div class="row gap sticky">
          <button class="primary" disabled=${!chosen.length} onClick=${() => { addToList(chosen.map(p => ({ text: p.name, cat: p.category, source: 'forecast', note: p.reason }))); setSel(new Set()); }}>
            Add ${chosen.length} to list${est ? ` · ~${money(est, settings.currency)}` : ''}</button>
          ${helperStatus.state === 'ok' && html`<button class="ghost" onClick=${() => askAgent(`Review my predicted list for the next trip${settings.horizon ? ` (within ${settings.horizon} days)` : ''}. Point out anything the forecast is probably wrong about, suggest additions from my habits, and propose the final items to add.`)}>✨ Refine with agent</button>`}
        </div>
      </div>

      <div class="card model">
        <h3>How the model is doing</h3>
        <p class="muted small">Trained on your own ${insights.history.trips.length} shopping trips and ${insights.history.items.size} products, on this device, in ${insights.trainMs} ms.</p>
        ${bt ? html`
          <div class="tiles">
            <${Tile} label="Top-10 hit rate" value=${pct(bt.top10)} hint="Of the 10 items we'd suggest first, how many you actually bought (last ${bt.trips} trips held out)" />
            <${Tile} label="Precision" value=${pct(bt.precision)} hint="Suggested items that were bought" />
            <${Tile} label="Recall" value=${pct(bt.recall)} hint="Bought items that were suggested" />
          </div>`
          : html`<p class="muted">Add at least 10 trips to see an accuracy check.</p>`}
        ${insights.model
          ? html`<details><summary>What the model learned (${insights.model.samples} training examples)</summary>
              <ul class="weights">${insights.featureWeights.map(f => html`<li><span>${f.name}</span><div class="wbar"><i class=${f.w < 0 ? 'neg' : ''} style=${`width:${Math.min(100, Math.abs(f.w) * 30)}%`}></i></div><code>${f.w.toFixed(2)}</code></li>`)}</ul>
              <p class="muted small">Logistic regression over trip × product history. Positive weights push towards "you'll buy it". With little data it falls back to a per-item log-normal interval model.</p></details>`
          : html`<p class="muted small">Not enough history for the learned model yet, so predictions use the per-item interval model.</p>`}
      </div>
    </section>`;
}

function Tile({ label, value, hint, sub }) {
  return html`<div class="tile" title=${hint || ''}><div class="tv">${value}</div><div class="tlbl">${label}</div>${sub && html`<div class="muted small">${sub}</div>`}</div>`;
}

// ─── Insights ────────────────────────────────────────────────────────────────

function InsightsTab({ insights, settings, helperStatus, askAgent }) {
  const [trendKey, setTrendKey] = useState(null);
  if (!insights) return html`<p class="busy"><span class="spinner"></span>Crunching numbers…</p>`;
  const s = insights.summary;
  if (!s) return html`<p class="empty">Insights appear once you've added receipts.</p>`;
  const cur = settings.currency;
  const f = insights.monthForecast;
  const trend = insights.trends.find(t => t.key === trendKey) || insights.alerts[0] || insights.trends[0];

  return html`
    <section>
      <div class="tiles">
        <${Tile} label="Spent per week" value=${money(s.perWeek, cur)} sub=${`${s.first} → ${s.last}`} />
        <${Tile} label="Average basket" value=${money(s.avgBasket, cur)} sub=${`${s.receipts} receipts`} />
        <${Tile} label="Trips per week" value=${s.tripsPerWeek.toFixed(1)} />
        ${f && html`<${Tile} label=${insights.thisMonth && insights.months.at(-1)?.month === insights.thisMonth ? 'This month (forecast)' : 'Next month (forecast)'} value=${money(f.next, cur)} sub=${`likely ${money(f.low, cur)}–${money(f.high, cur)}`} hint="Holt's linear trend smoothing over your monthly spend, 80% interval" />`}
      </div>
      ${helperStatus.state === 'ok' && html`<button class="ghost" onClick=${() => askAgent('Analyse my shopping: where does my money go, what changed recently, and give me 3 specific, realistic ways to save based on my actual receipts.')}>✨ Ask the agent for an analysis</button>`}

      <div class="card"><h3>Monthly spend</h3><${MonthChart} months=${insights.months} forecast=${f} thisMonth=${insights.thisMonth} cur=${cur} /></div>

      <div class="two">
        <div class="card"><h3>By category <small class="muted">last 90 days</small></h3><${HBars} rows=${insights.categories.map(c => ({ label: `${CAT_EMOJI[c.key] || ''} ${c.key}`, value: c.total }))} cur=${cur} /></div>
        <div class="card"><h3>By store</h3>
          <table class="plain"><thead><tr><th>Store</th><th class="num">Trips</th><th class="num">Avg</th><th class="num">Total</th></tr></thead>
            <tbody>${insights.stores.map(st => html`<tr><td>${st.key}</td><td class="num">${st.trips}</td><td class="num">${money(st.avg, cur)}</td><td class="num">${money(st.total, cur)}</td></tr>`)}</tbody></table>
        </div>
      </div>

      <div class="two">
        <div class="card"><h3>Top items by spend</h3><${HBars} rows=${insights.topItems.map(t => ({ label: t.name, value: t.spend, note: `${t.count}×` }))} cur=${cur} /></div>
        <div class="card">
          <h3>Price watch</h3>
          ${insights.alerts.length === 0 && html`<p class="muted">No big price jumps lately.</p>`}
          <ul class="alerts">${insights.alerts.slice(0, 6).map(a => html`
            <li><button class="link" onClick=${() => setTrendKey(a.key)}><span class="status warn" aria-label="Price up">▲</span> ${a.name}</button>
              <span class="muted">${money(a.usual, cur)} → <b>${money(a.latest, cur)}</b> (+${Math.round(a.jumpPct)}%)</span></li>`)}</ul>
          ${insights.cheaper.length > 0 && html`<h4>Cheaper elsewhere</h4>
            <ul class="alerts">${insights.cheaper.slice(0, 5).map(c => html`<li><button class="link" onClick=${() => setTrendKey(c.key)}>${c.name}</button>
              <span class="muted">${c.stores[0].store} ${money(c.stores[0].unit, cur)} vs ${c.stores[c.stores.length - 1].store} ${money(c.stores[c.stores.length - 1].unit, cur)}</span></li>`)}</ul>`}
        </div>
      </div>

      ${trend && html`<div class="card">
        <div class="card-h"><h3>Unit price: ${trend.name}</h3>
          <select value=${trend.key} onChange=${e => setTrendKey(e.target.value)} aria-label="Pick an item">
            ${insights.trends.slice().sort((a, b) => a.name.localeCompare(b.name)).map(t => html`<option value=${t.key}>${t.name}</option>`)}</select></div>
        <${PriceChart} trend=${trend} cur=${cur} />
        <p class="muted small">Trend: ${trend.monthlyPct >= 0 ? '+' : ''}${trend.monthlyPct.toFixed(1)}% per month (Theil–Sen, robust to misread prices) · usual ${money(trend.usual, cur)}</p>
      </div>`}

      ${insights.rules.length > 0 && html`<div class="card"><h3>Bought together</h3>
        <ul class="alerts">${insights.rules.slice(0, 8).map(r => html`<li><span>${insights.history.items.get(r.from)?.name} → <b>${insights.history.items.get(r.to)?.name}</b></span>
          <span class="muted">${pct(r.confidence)} of the time · ${r.lift.toFixed(1)}× more likely</span></li>`)}</ul></div>`}
    </section>`;
}

// Charts: single-series, one hue, thin rounded bars, hover tooltips, table fallback.
function useTip() {
  const [tip, setTip] = useState(null);
  const show = (e, text) => {
    const box = e.currentTarget.ownerSVGElement?.parentNode.getBoundingClientRect() || e.currentTarget.parentNode.getBoundingClientRect();
    setTip({ x: e.clientX - box.left, y: e.clientY - box.top, text });
  };
  const el = tip && html`<div class="tip" style=${`left:${tip.x}px;top:${tip.y}px`}>${tip.text}</div>`;
  return [el, show, () => setTip(null)];
}

function MonthChart({ months, forecast, thisMonth, cur }) {
  const [tip, show, hide] = useTip();
  const data = months.slice(-12);
  if (!data.length) return null;
  const rows = [...data.map(m => ({ label: m.month, value: m.total, partial: m.month === thisMonth })), ...(forecast ? [{ label: forecast && data[data.length - 1]?.month === thisMonth ? 'month' : 'next', value: forecast.next, forecast: true, low: forecast.low, high: forecast.high }] : [])];
  const W = 640, H = 200, P = { l: 44, r: 8, t: 10, b: 24 };
  const max = Math.max(...rows.map(r => r.high || r.value), 1);
  const nice = Math.ceil(max / 50) * 50;
  const bw = (W - P.l - P.r) / rows.length;
  const y = (v) => P.t + (H - P.t - P.b) * (1 - v / nice);
  const ticks = [0, nice / 2, nice];
  return html`
    <div class="chart">
      <svg viewBox=${`0 0 ${W} ${H}`} role="img" aria-label="Monthly spend bar chart">
        ${ticks.map(t => html`<g><line class="grid" x1=${P.l} x2=${W - P.r} y1=${y(t)} y2=${y(t)} /><text class="axis" x=${P.l - 6} y=${y(t) + 4} text-anchor="end">${cur}${t}</text></g>`)}
        ${rows.map((r, i) => {
          const x = P.l + i * bw + bw * 0.2, w = Math.max(4, bw * 0.6), top = y(r.value), hgt = Math.max(0, y(0) - top);
          return html`<g>
            <path class=${r.forecast || r.partial ? 'mark fc' : 'mark'} d=${barPath(x, top, w, hgt)} />
            ${r.forecast && html`<line class="whisker" x1=${x + w / 2} x2=${x + w / 2} y1=${y(r.high)} y2=${y(r.low)} />`}
            <text class="axis" x=${x + w / 2} y=${H - 6} text-anchor="middle">${r.forecast ? 'forecast' : r.label.slice(5) + (r.partial ? ' so far' : '')}</text>
            <rect class="hit" x=${P.l + i * bw} y=${P.t} width=${bw} height=${H - P.t - P.b}
              onMouseMove=${e => show(e, r.forecast ? `Forecast for a full month: ${money(r.value, cur)} (${money(r.low, cur)}–${money(r.high, cur)})` : `${r.label}${r.partial ? ' (so far)' : ''}: ${money(r.value, cur)}`)} onMouseLeave=${hide} />
          </g>`;
        })}
      </svg>
      ${tip}
      <details class="small"><summary>Table</summary><table class="plain">${rows.map(r => html`<tr><td>${r.label}</td><td class="num">${money(r.value, cur)}</td></tr>`)}</table></details>
    </div>`;
}

// Bar with 4px rounded top corners, anchored square to the baseline.
function barPath(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function HBars({ rows, cur }) {
  if (!rows.length) return html`<p class="muted">No data.</p>`;
  const max = Math.max(...rows.map(r => r.value), 1);
  return html`<ul class="hbars">${rows.map(r => html`
    <li title=${`${r.label}: ${money(r.value, cur)}`}><span class="hl">${r.label}</span>
      <span class="hb"><i style=${`width:${(r.value / max) * 100}%`}></i></span>
      <span class="hv">${money(r.value, cur)}${r.note ? html` <small class="muted">${r.note}</small>` : ''}</span></li>`)}</ul>`;
}

function PriceChart({ trend, cur }) {
  const [tip, show, hide] = useTip();
  const pts = trend.points;
  const W = 640, H = 160, P = { l: 48, r: 12, t: 12, b: 22 };
  const xs = pts.map(p => new Date(p.date).getTime());
  const lo = Math.min(...pts.map(p => p.unit)) * 0.95, hi = Math.max(...pts.map(p => p.unit)) * 1.05;
  const x = (t) => P.l + (W - P.l - P.r) * ((t - xs[0]) / Math.max(1, xs[xs.length - 1] - xs[0]));
  const y = (v) => P.t + (H - P.t - P.b) * (1 - (v - lo) / Math.max(0.01, hi - lo));
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(xs[i]).toFixed(1)},${y(p.unit).toFixed(1)}`).join('');
  return html`<div class="chart">
    <svg viewBox=${`0 0 ${W} ${H}`} role="img" aria-label=${`Unit price history for ${trend.name}`}>
      ${[lo, (lo + hi) / 2, hi].map(t => html`<g><line class="grid" x1=${P.l} x2=${W - P.r} y1=${y(t)} y2=${y(t)} /><text class="axis" x=${P.l - 6} y=${y(t) + 4} text-anchor="end">${money(t, cur)}</text></g>`)}
      <path class="line" d=${d} />
      ${pts.map((p, i) => html`<circle class="dot" cx=${x(xs[i])} cy=${y(p.unit)} r="4" />`)}
      ${pts.map((p, i) => html`<circle class="hit" cx=${x(xs[i])} cy=${y(p.unit)} r="12" onMouseMove=${e => show(e, `${p.date} · ${p.store}: ${money(p.unit, cur)}`)} onMouseLeave=${hide} />`)}
      <text class="axis" x=${P.l} y=${H - 4}>${pts[0].date}</text><text class="axis" x=${W - P.r} y=${H - 4} text-anchor="end">${pts[pts.length - 1].date}</text>
    </svg>${tip}</div>`;
}

// ─── Assistant (agent CLI via local helper) ─────────────────────────────────────────

function AssistantTab({ helperStatus, settings, insights, receipts, list, addToList, chatSeed }) {
  const [msgs, setMsgs] = useState([]);   // { role, content, actions?, tools? }
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef();
  const seenSeed = useRef(null);

  const send = async (text) => {
    if (!text.trim() || busy || !insights) return;
    const next = [...msgs, { role: 'user', content: text.trim() }];
    setMsgs(next); setInput(''); setBusy(true);
    try {
      const snapshot = agentSnapshot(insights, receipts, list);
      const res = await helper.chat(settings, next.map(m => ({ role: m.role, content: m.content })), snapshot);
      setMsgs([...next, { role: 'assistant', content: res.reply, actions: res.actions || [], agent: helperStatus.clis?.find(c => c.id === res.agent)?.label || res.agent, secs: Math.round((res.ms || 0) / 1000) }]);
    } catch (e) {
      setMsgs([...next, { role: 'assistant', content: `⚠ ${e.message}`, error: true }]);
    } finally { setBusy(false); }
  };

  useEffect(() => {
    if (chatSeed && seenSeed.current !== chatSeed.at && helperStatus.state === 'ok' && insights) { seenSeed.current = chatSeed.at; send(chatSeed.prompt); }
  }, [chatSeed, helperStatus.state, insights]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs, busy]);

  if (helperStatus.state !== 'ok') return html`
    <section class="card">
      <h3>✨ Agent assistant</h3>
      <p>The assistant hands questions to an agent CLI on your computer (Claude Code, Codex, Gemini CLI or Antigravity), through a small helper. It uses whichever CLI you're already signed in to. Everything else in the app works without it.</p>
      <ol>
        <li>In the repo: <code>cd agent && npm install</code></li>
        <li>Make sure at least one agent CLI is installed and signed in, e.g. <code>claude</code>.</li>
        <li>Start it: <code>npm start</code>. It prints a pairing token.</li>
        <li>Paste the token in <b>Settings</b>.</li>
      </ol>
      <p class="muted small">Status: ${helperStatus.state}${helperStatus.error ? ` (${helperStatus.error})` : ''}</p>
    </section>`;

  const quick = ['What did I spend on snacks last month?', 'Which items got more expensive?', 'Build a list for a week of healthy dinners from what I usually buy', 'Where should I shop to save money?'];

  return html`
    <section class="chat">
      ${msgs.length === 0 && html`<div class="card">
        <h3>Ask about your shopping</h3>
        <p class="muted small">The agent reads your receipts, the on-device forecasts and your list from a temporary read-only folder. It can propose list items; you choose what to add.</p>
        <div class="chips">${quick.map(q => html`<button class="chip" onClick=${() => send(q)}>${q}</button>`)}</div></div>`}
      ${msgs.map((m, i) => html`
        <div key=${i} class=${`msg ${m.role} ${m.error ? 'err' : ''}`}>
          <div class="bubble">${renderText(m.content)}</div>
          ${m.agent && html`<div class="muted small">${m.agent} · ${m.secs}s</div>`}
          ${m.actions?.length > 0 && html`<div class="actions card">
            <div class="card-h"><b>Proposed for your list</b><button class="primary" onClick=${() => addToList(m.actions.map(a => ({ text: a.name, source: 'agent', note: a.reason })))}>Add all ${m.actions.length}</button></div>
            <ul>${m.actions.map(a => html`<li><button class="chip" onClick=${() => addToList([{ text: a.name, source: 'agent', note: a.reason }])}>+ ${a.name}${a.qty > 1 ? ` ×${a.qty}` : ''}</button> <span class="muted small">${a.reason}</span></li>`)}</ul></div>`}
        </div>`)}
      ${busy && html`<p class="busy"><span class="spinner"></span>${agentLabel(helperStatus, settings)} is thinking… (agents can take a minute)</p>`}
      <div ref=${endRef}></div>
      <form class="add sticky" onSubmit=${e => { e.preventDefault(); send(input); }}>
        <input value=${input} onInput=${e => setInput(e.target.value)} placeholder="Ask anything about your shopping…" aria-label="Message" disabled=${busy} />
        <button class="primary" disabled=${busy || !input.trim()}>Send</button>
        ${msgs.length > 0 && html`<button type="button" class="ghost" onClick=${() => setMsgs([])}>New chat</button>`}
      </form>
    </section>`;
}

// Minimal, safe markdown-ish rendering: paragraphs, bullets, **bold**.
function renderText(t) {
  return String(t || '').split(/\n{2,}/).map(block => {
    const lines = block.split('\n');
    if (lines.every(l => /^\s*([-*•]|\d+\.)\s+/.test(l))) return html`<ul>${lines.map(l => html`<li>${inline(l.replace(/^\s*([-*•]|\d+\.)\s+/, ''))}</li>`)}</ul>`;
    return html`<p>${lines.map((l, i) => html`${i ? html`<br />` : ''}${inline(l)}`)}</p>`;
  });
}
const inline = (s) => s.split(/(\*\*[^*]+\*\*)/).map(part => part.startsWith('**') && part.endsWith('**') ? html`<b>${part.slice(2, -2)}</b>` : part.replace(/^#+\s*/, ''));

// ─── Settings ────────────────────────────────────────────────────────────────

function SettingsTab({ settings, setSettings, helperStatus, checkHelper, refreshReceipts, receipts }) {
  const [url, setUrl] = useState(settings.helperUrl);
  const [token, setToken] = useState(settings.helperToken);
  const importRef = useRef();
  const [ocrState, setOcrState] = useState(null);
  const prepareOcr = async () => {
    setOcrState('Downloading OCR engine (~15 MB)…');
    try { const { prepareOCR } = await import('./ocr.js'); await prepareOCR(); setOcrState('✓ Ready: photo scanning works offline on this device.'); }
    catch (e) { setOcrState(`Couldn't prepare OCR: ${e.message}`); }
  };

  const pair = () => { setSettings({ helperUrl: url.trim(), helperToken: token.trim() }); checkHelper({ helperUrl: url.trim(), helperToken: token.trim() }); };
  const download = () => {
    const blob = new Blob([JSON.stringify(S.exportAll(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `justshoppinglist-${fromDay(todayDay())}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const doImport = async (file) => {
    try { S.importAll(JSON.parse(await file.text())); location.reload(); }
    catch (e) { toast(e.message); }
  };

  return html`
    <section>
      <div class="card">
        <h3>✨ Agent helper</h3>
        <p class="muted small">Optional. A small program you run on your computer (<code>agent/</code> in the repo) that hands receipt reading and questions to agent CLIs you already have (Claude Code, Codex, Gemini CLI, Antigravity). No API keys. It only listens on this machine and needs the pairing token it prints when it starts.</p>
        <div class="grid2">
          <label>Helper address<input value=${url} onInput=${e => setUrl(e.target.value)} /></label>
          <label>Pairing token<input value=${token} onInput=${e => setToken(e.target.value)} type="password" autocomplete="off" /></label>
        </div>
        <div class="row gap"><button class="primary" onClick=${pair}>Connect</button>
          <span class=${`muted ${helperStatus.state === 'ok' ? 'good' : ''}`}>${helperStatus.state === 'ok' ? '✓ Connected' : helperStatus.error || helperStatus.state}</span></div>
        ${helperStatus.state === 'ok' && html`<label class="inline" style="margin-top:10px">Agent to use
          <select value=${helperStatus.default} onChange=${e => setSettings({ agentCli: e.target.value })}>
            ${helperStatus.clis.map(c => html`<option value=${c.id}>${c.label}</option>`)}</select></label>`}
      </div>

      <div class="card">
        <h3>Offline</h3>
        <p class="muted small">The app itself works offline once loaded. Photo scanning needs its OCR engine downloaded once, which happens on your first scan, or now:</p>
        <div class="row gap"><button class="ghost" onClick=${prepareOcr} disabled=${!!ocrState && !ocrState.startsWith('Couldn')}>Prepare offline OCR</button><span class="muted small">${ocrState || ''}</span></div>
      </div>

      <div class="card">
        <h3>Preferences</h3>
        <label class="inline">Currency symbol <input class="num" value=${settings.currency} maxlength="3" onInput=${e => setSettings({ currency: e.target.value })} /></label>
      </div>

      <div class="card">
        <h3>Your data</h3>
        <p class="muted small">Stored only in this browser. Export a backup now and then.</p>
        <div class="row gap wrap">
          <button class="ghost" onClick=${download}>Export backup</button>
          <button class="ghost" onClick=${() => importRef.current.click()}>Import backup</button>
          <input ref=${importRef} type="file" accept="application/json" hidden onChange=${e => e.target.files[0] && doImport(e.target.files[0])} />
          <button class="ghost" onClick=${() => { for (const r of sampleReceipts()) S.saveReceipt(r); refreshReceipts(); toast('Loaded 6 months of sample receipts'); }}>Load sample data</button>
          ${receipts.some(r => r.source === 'sample') && html`<button class="ghost" onClick=${() => { S.setReceipts(S.getReceipts().filter(r => r.source !== 'sample')); refreshReceipts(); }}>Remove sample data</button>`}
          <button class="danger" onClick=${() => { if (confirm('Delete all receipts, your list and what the models learned? This cannot be undone.')) { S.clearAll(); location.reload(); } }}>Delete everything</button>
        </div>
      </div>
      <p class="muted small center">Open source · works offline · receipts and models stay on your device unless you use the agent helper.</p>
    </section>`;
}

render(html`<${App} />`, document.getElementById('root'));
