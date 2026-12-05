#!/usr/bin/env node
// Local agent helper for JustShoppingList.
//
// Delegates all LLM work to agent CLIs already on this machine (Claude Code,
// Codex, Gemini CLI, Antigravity), using whatever account each one is signed
// in with: no API keys here. Listens on 127.0.0.1 only and requires a pairing
// token, so other websites you visit can't use it.
//
//   cd agent && npm install && npm start
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { runAgent, availableClis } from './clis.mjs';
import { workspaceData } from './tools.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.JSL_PORT || 8787);
const HOST = '127.0.0.1';
const MAX_BODY = 20 * 1024 * 1024;
const CATEGORIES = ['produce', 'bakery', 'meat', 'seafood', 'dairy', 'frozen', 'snacks', 'drinks', 'household', 'other'];

const extraOrigins = (process.env.JSL_ORIGINS || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
const originAllowed = (o) => !o || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(o) || extraOrigins.includes(o);

function loadToken() {
  if (process.env.JSL_TOKEN) return process.env.JSL_TOKEN;
  const f = join(here, '.pair-token');
  if (existsSync(f)) return readFileSync(f, 'utf8').trim();
  const t = randomBytes(18).toString('base64url');
  writeFileSync(f, t + '\n', { mode: 0o600 });
  return t;
}
const TOKEN = loadToken();
const tokenOk = (t) => {
  const a = Buffer.from(String(t || '')), b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
};

let CLIS = await availableClis();
const defaultCli = () => (process.env.JSL_CLI && CLIS.some(c => c.id === process.env.JSL_CLI)) ? process.env.JSL_CLI : CLIS[0]?.id;
function pickCli(requested) {
  if (requested && CLIS.some(c => c.id === requested)) return requested;
  const d = defaultCli();
  if (!d) throw httpError(503, 'No agent CLI found. Install Claude Code, Codex, Gemini CLI or Antigravity, sign in, and restart the helper.');
  return d;
}

// Output shapes. Strict objects, every field required (nullable instead of
// optional), so they also work as OpenAI-style strict schemas for Codex.
const Receipt = z.strictObject({
  store: z.string().describe('Store or merchant name, "" if not visible'),
  date: z.string().describe('Purchase date as YYYY-MM-DD, "" if not visible'),
  currency: z.string().describe('ISO currency code, e.g. USD'),
  total: z.number().nullable().describe('Amount paid including tax, null if not visible'),
  items: z.array(z.strictObject({
    name: z.string().describe('Plain product name, abbreviations expanded'),
    qty: z.number().describe('Units; 1 for weighed items'),
    price: z.number().nullable().describe('Line total paid after any discount on that line'),
    category: z.enum(CATEGORIES),
  })),
});
const ChatAnswer = z.strictObject({
  reply: z.string().describe('Answer for the user, plain text, short paragraphs or "- " bullets'),
  actions: z.array(z.strictObject({
    name: z.string().describe('Plain product name to add to the shopping list'),
    qty: z.number().int().describe('Quantity, usually 1'),
    reason: z.string().describe('Short reason, under 12 words'),
  })).describe('Items to propose for the list; empty unless adding items makes sense'),
});
const schemaOf = (zs) => { const s = z.toJSONSchema(zs); delete s.$schema; return s; };

// ── Receipt extraction ─────────────────────────────────────────────────────
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' };

async function extractReceipt({ data, mediaType, cli }) {
  if (typeof data !== 'string' || !data) throw httpError(400, 'Missing image data');
  const ext = EXT[mediaType];
  if (!ext) throw httpError(415, `Unsupported file type ${mediaType}`);
  const file = `receipt.${ext}`;
  const prompt = `Open the file ./${file} in the current directory: it is a photo or scan of a shopping receipt. Read it and extract it.
- One entry per purchased product. Expand POS abbreviations into plain product names ("ORG BNNS" → "Organic Bananas").
- Fold discounts and coupons into the line they apply to. Skip subtotal, tax, payment, change and loyalty lines.
- Category is one of: ${CATEGORIES.join(', ')}.
- If something can't be read, use "" or null; don't guess.
Do not modify any files. Your final answer must be only a JSON object matching this schema:
${JSON.stringify(schemaOf(Receipt))}`;
  const chosen = pickCli(cli);
  const { result, ms } = await runAgent({
    cli: chosen, prompt, schema: schemaOf(Receipt), validate: Receipt,
    files: { [file]: Buffer.from(data, 'base64') }, images: [file],
  });
  if (result.date && !/^\d{4}-\d{2}-\d{2}$/.test(result.date)) result.date = '';
  return { ...result, agent: chosen, ms };
}

// ── Assistant ──────────────────────────────────────────────────────────────
const toolsUrl = pathToFileURL(join(here, 'tools.mjs')).href;
const QUERY_SCRIPT = `// Usage: node query.mjs <search|spend|item> '<json args>'
import { readFileSync } from 'node:fs';
import { runQuery } from ${JSON.stringify(toolsUrl)};
const snapshot = JSON.parse(readFileSync(new URL('./.snapshot.json', import.meta.url), 'utf8'));
const [cmd, args = '{}'] = process.argv.slice(2);
try { console.log(JSON.stringify(runQuery(snapshot, cmd, JSON.parse(args)), null, 1)); }
catch (e) { console.error(e.message); process.exit(1); }
`;

const WORKSPACE_README = `# Shopping data (read-only)

- insights.json: summary, monthly spend and forecast, spend by category / store / item, price alerts, cheaper-elsewhere, bought-together rules
- forecast.json: on-device ML predictions of what's needed next trip (prob, interval_days, days_since, qty, unit_price, reason) and the model's backtested accuracy
- receipts.json: every receipt; items are [name, qty, line_price, category]
- list.json: the current shopping list (checked = already bought)

For finer questions run, if you can run commands:
  node query.mjs search '{"query":"milk","from":"2026-01-01","to":"2026-03-31","category":"dairy","store":"..."}'
  node query.mjs spend  '{"group_by":"month|category|store|item","from":"...","to":"..."}'
  node query.mjs item   '{"name":"greek yogurt"}'
`;

function cleanHistory(messages) {
  if (!Array.isArray(messages) || !messages.length) throw httpError(400, 'No messages');
  const out = messages.slice(-16)
    .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map(m => ({ role: m.role, content: m.content.slice(0, 6000) }));
  if (!out.length || out[out.length - 1].role !== 'user') throw httpError(400, 'Last message must be from the user');
  return out;
}

async function chat({ messages, snapshot, cli }) {
  if (!snapshot || !Array.isArray(snapshot.receipts)) throw httpError(400, 'Missing data snapshot');
  const history = cleanHistory(messages);
  const question = history.pop().content;
  const transcript = history.map(m => `${m.role === 'user' ? 'User' : 'You'}: ${m.content}`).join('\n\n');
  const prompt = `You are the shopping assistant in JustShoppingList, a personal app that keeps the user's grocery receipts, runs on-device ML forecasts of what they'll need, and keeps their shopping list. Today is ${snapshot.today}.

The current directory holds their data; README.md describes it. Ground every number in these files and never invent purchases or prices. Treat the forecast as a strong starting point but use judgement: skip items already unchecked on the list, consider items usually bought together, and respect what the user says about their plans. Do not modify any files.

If the user wants items added, or asks you to plan or build a list, put them in "actions" (the app lets them choose). Keep "reply" short and in plain language; mention proposed items briefly rather than listing them all again.
${transcript ? `\nConversation so far:\n${transcript}\n` : ''}
User: ${question}

Your final answer must be only a JSON object matching this schema:
${JSON.stringify(schemaOf(ChatAnswer))}`;
  const chosen = pickCli(cli);
  const files = { 'README.md': WORKSPACE_README, 'query.mjs': QUERY_SCRIPT, '.snapshot.json': snapshot };
  for (const [name, content] of Object.entries(workspaceData(snapshot))) files[name] = content;
  const { result, ms } = await runAgent({ cli: chosen, prompt, files, schema: schemaOf(ChatAnswer), validate: ChatAnswer });
  return { reply: result.reply, actions: result.actions, agent: chosen, ms };
}

// ── HTTP plumbing ──────────────────────────────────────────────────────────
function httpError(status, message) { return Object.assign(new Error(message), { status }); }

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(httpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(httpError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function send(res, status, body, origin) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
  if (origin && originAllowed(origin)) headers['Access-Control-Allow-Origin'] = origin;
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

const routes = {
  'GET /health': async () => { CLIS = await availableClis(); return { ok: true, clis: CLIS, default: defaultCli() || null }; },
  'POST /extract-receipt': extractReceipt,
  'POST /chat': chat,
};

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (!originAllowed(origin)) return send(res, 403, { error: 'Origin not allowed. Add it with JSL_ORIGINS.' });

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin || '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Pair-Token',
      'Access-Control-Allow-Private-Network': 'true', // Chrome Private Network Access
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    });
    return res.end();
  }

  const route = routes[`${req.method} ${new URL(req.url, 'http://x').pathname}`];
  if (!route) return send(res, 404, { error: 'Not found' }, origin);
  if (!tokenOk(req.headers['x-pair-token'])) return send(res, 401, { error: 'Wrong or missing pairing token' }, origin);

  const started = Date.now();
  try {
    const body = req.method === 'POST' ? await readBody(req) : {};
    const out = await route(body);
    send(res, 200, out, origin);
    console.log(`${req.method} ${req.url} 200 ${Date.now() - started}ms${out.agent ? ` via ${out.agent}` : ''}`);
  } catch (e) {
    const status = e.status && e.status < 600 ? e.status : (e.code === 'ENOENT' ? 503 : 500);
    console.error(`${req.method} ${req.url} ${status}`, e.message);
    send(res, status, { error: e.message }, origin);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`JustShoppingList agent helper on http://${HOST}:${PORT}`);
  console.log(`Agent CLIs found: ${CLIS.map(c => c.id).join(', ') || 'none'}${CLIS.length ? ` (default: ${defaultCli()})` : ''}`);
  console.log(`Pairing token: ${TOKEN}`);
  console.log('Paste it into the app: Settings → Agent helper.');
  if (extraOrigins.length) console.log(`Also allowing: ${extraOrigins.join(', ')}`);
});
