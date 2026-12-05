#!/usr/bin/env node
// Copies third-party browser files from node_modules into vendor/ so the app
// needs no CDN and works offline. vendor/ is committed (GitHub Pages serves it).
// Run after `npm install`:  node scripts/vendor.mjs
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = (p) => join(root, 'node_modules', p);
const out = (p) => join(root, 'vendor', p);
mkdirSync(out('tesseract/core'), { recursive: true });
mkdirSync(out('tesseract/lang'), { recursive: true });

const files = [
  ['preact/dist/preact.module.js', 'preact.module.js'],
  ['preact/hooks/dist/hooks.module.js', 'hooks.module.js'],
  ['htm/dist/htm.module.js', 'htm.module.js'],
  ['compromise/builds/three/compromise-three.mjs', 'compromise.mjs'],
  ['tesseract.js/dist/tesseract.esm.min.js', 'tesseract/tesseract.esm.min.js'],
  ['tesseract.js/dist/worker.min.js', 'tesseract/worker.min.js'],
  // LSTM-only cores (we run OEM 1). Tesseract picks one by CPU feature support.
  ['tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract/core/tesseract-core-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract/core/tesseract-core-simd-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract/core/tesseract-core-relaxedsimd-lstm.wasm.js'],
];
for (const [from, to] of files) {
  copyFileSync(nm(from), out(to));
  console.log('vendor/' + to);
}

const lang = join(root, 'eng.traineddata');
if (existsSync(lang)) {
  writeFileSync(out('tesseract/lang/eng.traineddata.gz'), gzipSync(readFileSync(lang), { level: 9 }));
  console.log('vendor/tesseract/lang/eng.traineddata.gz');
} else if (!existsSync(out('tesseract/lang/eng.traineddata.gz'))) {
  console.warn('eng.traineddata not found: download it from https://github.com/tesseract-ocr/tessdata_fast and rerun');
}
