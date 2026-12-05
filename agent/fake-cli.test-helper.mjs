#!/usr/bin/env node
// Stand-in agent CLI for tests: checks the workspace it was given and answers
// with JSON, like a real CLI's final message would.
import { readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const prompt = process.argv[2];
const files = readdirSync('.');
if (files.some(f => f.startsWith('receipt.'))) {
  console.log('Sure! ```json\n' + JSON.stringify({ store: 'Fresh Mart', date: '2026-11-14', currency: 'USD', total: 6.48,
    items: [{ name: 'Organic Bananas', qty: 1, price: 2.49, category: 'produce' }, { name: 'Whole Milk', qty: 1, price: 3.99, category: 'dairy' }] }) + '\n```');
} else {
  for (const f of ['README.md', 'insights.json', 'forecast.json', 'receipts.json', 'list.json', 'query.mjs']) if (!existsSync(f)) { console.error('missing ' + f); process.exit(3); }
  const q = JSON.parse(execFileSync(process.execPath, ['query.mjs', 'search', '{"query":"milk"}'], { encoding: 'utf8' }));
  console.log(JSON.stringify({ reply: `You bought milk ${q.matches} times. Prompt mentions schema: ${prompt.includes('"actions"')}`, actions: [{ name: 'Eggs', qty: 1, reason: 'due in 2 days' }] }));
}
