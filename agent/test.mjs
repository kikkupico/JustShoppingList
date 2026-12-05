// Offline tests for the helper: data tools over a real snapshot, the HTTP
// security layer (token, origin, preflight), and the full request path through
// a fake agent CLI. Runs no real agent.
// Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { buildInsights, agentSnapshot } from '../ml/engine.js';
import { sampleReceipts } from '../ml/sample.js';
import { searchPurchases, spendSummary, itemHistory, workspaceData, runQuery } from './tools.mjs';
import { extractJson } from './clis.mjs';

const receipts = sampleReceipts({ days: 120, seed: 5 }).map(r => ({ ...r, items: r.items.map(i => ({ ...i })) }));
const insights = buildInsights({ receipts, seeds: { dairy: ['milk'] } });
const snap = JSON.parse(JSON.stringify(agentSnapshot(insights, receipts, [{ text: 'Bananas', checked: false }])));

const milk = searchPurchases(snap, { query: 'milk' });
assert.ok(milk.matches > 5 && milk.total_spend > 0);
const byCat = spendSummary(snap, { group_by: 'category' });
assert.ok(byCat.rows[0].total >= byCat.rows[byCat.rows.length - 1].total);
const months = spendSummary(snap, { group_by: 'month' });
assert.ok(months.rows.length >= 4);
const hist = itemHistory(snap, { name: 'coffee' });
assert.equal(hist.products[0].name, 'Coffee Beans');
assert.ok(hist.forecast.length === 1);
const ws = workspaceData(snap);
assert.ok(ws['insights.json'].spend_by_category_last_90_days.length > 3);
assert.equal(runQuery(snap, 'item', { name: 'coffee' }).products[0].name, 'Coffee Beans');
assert.throws(() => runQuery(snap, 'rm', {}));
assert.deepEqual(extractJson('Here you go:\n```json\n{"a":1}\n```'), { a: 1 });
assert.deepEqual(extractJson('text {"a":2} more'), { a: 2 });
console.log('✓ tools');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const proc = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, JSL_PORT: String(PORT), JSL_TOKEN: 'test-token', }, stdio: 'pipe' });
await new Promise((ok, fail) => { proc.stdout.on('data', d => String(d).includes('Pairing token') && ok()); proc.on('exit', fail); setTimeout(fail, 5000); });
const base = `http://127.0.0.1:${PORT}`;
try {
  let r = await fetch(`${base}/health`);
  assert.equal(r.status, 401);
  r = await fetch(`${base}/health`, { headers: { 'X-Pair-Token': 'test-token' } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
  r = await fetch(`${base}/health`, { headers: { 'X-Pair-Token': 'test-token', Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  r = await fetch(`${base}/chat`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:8080', 'Access-Control-Request-Private-Network': 'true' } });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-private-network'), 'true');
  assert.equal(r.headers.get('access-control-allow-origin'), 'http://localhost:8080');
  r = await fetch(`${base}/chat`, { method: 'POST', headers: { 'X-Pair-Token': 'test-token', 'Content-Type': 'application/json' }, body: '{"messages":[]}' });
  assert.equal(r.status, 400);
  console.log('✓ http security');
} finally { proc.kill(); }

// ── Agent paths through a fake CLI (no real agent runs) ──
const P2 = PORT + 1;
const fake = new URL('./fake-cli.test-helper.mjs', import.meta.url).pathname;
const proc2 = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, JSL_PORT: String(P2), JSL_TOKEN: 't', JSL_CLI: 'custom', JSL_CLI_CMD: JSON.stringify([process.execPath, fake, '{prompt}']) }, stdio: 'pipe' });
proc2.stderr.on('data', d => process.stderr.write(d));
await new Promise((ok, fail) => { proc2.stdout.on('data', d => String(d).includes('Pairing token') && ok()); proc2.on('exit', fail); setTimeout(fail, 5000); });
try {
  const post = (path, body) => fetch(`http://127.0.0.1:${P2}${path}`, { method: 'POST', headers: { 'X-Pair-Token': 't', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const h = await (await fetch(`http://127.0.0.1:${P2}/health`, { headers: { 'X-Pair-Token': 't' } })).json();
  assert.equal(h.default, 'custom');
  let r = await post('/chat', { messages: [{ role: 'user', content: 'plan my trip' }], snapshot: snap });
  const out = await r.json();
  assert.equal(r.status, 200, JSON.stringify(out));
  assert.match(out.reply, /You bought milk \d+ times\. Prompt mentions schema: true/);
  assert.deepEqual(out.actions.map(a => a.name), ['Eggs']);
  assert.equal(out.agent, 'custom');
  r = await post('/extract-receipt', { data: Buffer.from('fake').toString('base64'), mediaType: 'image/png' });
  const rec = await r.json();
  assert.equal(r.status, 200, JSON.stringify(rec));
  assert.equal(rec.store, 'Fresh Mart');
  assert.equal(rec.items.length, 2);
  r = await post('/extract-receipt', { data: 'eA==', mediaType: 'text/html' });
  assert.equal(r.status, 415);
  console.log('✓ agent paths (fake CLI)');
} finally { proc2.kill(); }
console.log('all passed');
