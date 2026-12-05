# JustShoppingList

A personal shopping app that reads your receipts, shows where your money goes, and predicts what you'll need on your next trip. It works offline: the core runs entirely in your browser, including OCR and the machine-learning models. An optional helper on your own computer hands harder work to agent CLIs you already use (Claude Code, Antigravity, Codex, Gemini CLI): more accurate receipt reading, and an assistant you can chat with.

Open source, built for personal use. No accounts and no server: your data lives in your browser's storage.

## What it does

| Tab | Features |
|---|---|
| **List** | Shopping list grouped by category. Suggests items that are due and items you usually buy together. Estimates the trip cost from your past prices. |
| **Receipts** | Add a photo (on-device OCR or an agent CLI), paste an e-receipt, or type one in. Every receipt is shown for you to check before saving. Saving checks those items off your list. |
| **Predict** | A predicted list for your next trip: probability, reason ("usually every 8 days, 2 days overdue") and estimated cost for each item. Includes a backtested accuracy card and the learned model weights. |
| **Insights** | Spend per week, average basket, trips per week, and a forecast of monthly spend. Monthly, category and store breakdowns, top items, price-jump alerts, cheaper-elsewhere comparisons, unit-price history, and items bought together. |
| **Assistant** | Chat with an agent CLI about your shopping. It reads your data and proposes list items that you approve. Needs the helper. |
| **Settings** | Pair the helper, export/import a backup, load sample data. |

## On-device machine learning (`ml/`)

Every model is small, written for this app, and trained on your own receipts in the browser, usually in milliseconds:

- **Repurchase forecaster** (`forecast.js`). Each product's purchase gaps are fitted with a recency-weighted log-normal, which gives the probability the product runs out before your next trip. On top of that, a logistic regression is trained on every past trip × product pair. Its features are how overdue the item is, habit strength, regularity, trip share and the hazard probability, so it learns how *you* shop. With too little history it falls back to the interval model alone. `backtest()` holds out your last trips to measure precision, recall and top-10 hit rate.
- **Category classifier** (`classifier.js`). Multinomial naive Bayes over words, product-head words and character trigrams. It starts from a keyword dictionary and learns from every category you correct.
- **Product matching** (`text.js`, `history.js`). Normalises receipt names and groups OCR spelling variants by edit distance and token overlap.
- **Basket analysis** (`basket.js`). Association rules ranked by confidence and lift ("Salsa → Tortilla Chips, 100% of the time").
- **Analytics** (`analytics.js`). Holt's linear smoothing for the monthly spend forecast (the partial current month is left out). Theil–Sen slopes for price trends, so a misread price doesn't skew them. Plus store comparisons and price-jump detection.

## Agent helper (`agent/`, optional)

A small Node server that hands all LLM work to **agent CLIs already on your computer**. It makes no API calls itself and needs no API keys: each CLI uses the account it's already signed in with.

| CLI | Adapter | Headless mode used |
|---|---|---|
| Claude Code (`claude`) | `claude` | `-p`, JSON output with `--json-schema`, tools limited to Read/Grep/Glob and `node query.mjs` |
| Antigravity (`agy`) | `agy` | `-p`, `--json-schema`, plan mode |
| Codex (`codex`) | `codex` | `exec -s read-only --output-schema` |
| Gemini CLI (`gemini`) | `gemini` | `-p -o json --approval-mode plan` |
| Anything else | `custom` | `JSL_CLI_CMD='["mycli","--flag","{prompt}"]'`; JSON is read from stdout |

How a job runs:
1. The helper creates a throwaway folder containing the receipt image, or for a chat your data as JSON files: pre-aggregated insights, forecasts, receipts and your list, plus a `query.mjs` script for finer lookups.
2. It runs the CLI there in read-only mode.
3. The agent's final message must be JSON. The helper validates it with zod before returning it, then deletes the folder.

What it does:
- **Receipt reading:** expands POS abbreviations, folds coupons into their lines and assigns categories.
- **Assistant:** answers questions grounded in your data and proposes list items, which you approve in the app.

The app detects which CLIs are installed. You choose one in **Settings → Agent to use**.

```sh
cd agent
npm install
npm start               # lists the CLIs it found and prints a pairing token
```

Paste the token into **Settings → Agent helper**. When you use an agent, your receipt image or purchase data goes to that CLI's provider (Anthropic, Google or OpenAI) under your own account. Nothing is sent otherwise. Agents take about 10–30 seconds per request.

Using the deployed site (e.g. GitHub Pages) with the helper: start it with `JSL_ORIGINS=https://<you>.github.io npm start`. Chrome may ask permission to reach devices on your local network (the helper answers its Private Network Access preflight). Some browsers, Safari in particular, may block an https page from calling localhost; if so, run the app locally instead (see below). The helper is only reachable from the computer it runs on, so on a phone everything works except the ✨ features.

Environment variables:
- `JSL_PORT` (default 8787)
- `JSL_CLI`: default agent
- `JSL_CLI_MODEL`: passed through as the CLI's model flag
- `JSL_CLI_TIMEOUT` (ms, default 300000)
- `JSL_CLI_CMD`
- `JSL_ORIGINS`
- `JSL_TOKEN`: otherwise a token is generated and kept in `agent/.pair-token`

## Offline

There's no CDN. Preact, htm, compromise and Tesseract (worker, WASM cores, English data) are served from `vendor/`. The service worker caches the app shell on first load, and the ~15 MB of OCR files the first time you scan.

To refresh the vendored files after `npm install`: `node scripts/vendor.mjs`. This needs `eng.traineddata` from [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast) in the repo root, which is gitignored. The gzipped copy in `vendor/` is committed.

## Run locally

Serve the folder over HTTP. ES modules and WASM don't work from `file://`.

```sh
python3 -m http.server 8080   # then open http://localhost:8080
```

## Deploy on GitHub Pages

Fork the repo, then set **Settings → Pages → Source** to **GitHub Actions**. Pushing to `main` deploys.

## Data

Everything is stored in `localStorage` (see `data-loss.md` for why). Receipt images are never stored, only the extracted lines. Export a backup from Settings now and then. Lists from the previous version of the app are imported once on first launch, and the old data is left untouched.

## Tests

```sh
node tests/ml.test.mjs       # forecasting, classifier, analytics, basket rules
node tests/run.mjs           # receipt OCR-text parser fixtures
cd agent && npm test         # data tools, token/CORS checks, full request path via a fake CLI
node tests/benchmark.mjs ../ICDAR-SROIE-2019 --limit 10   # OCR benchmark, see tests/BENCHMARK.md
```
