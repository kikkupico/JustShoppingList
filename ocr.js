// On-device OCR with Tesseract, served from vendor/ (no network needed).
import Tesseract from './vendor/tesseract/tesseract.esm.min.js';

const { createWorker } = Tesseract;

const asset = (p) => new URL(p, import.meta.url).href;
let initPromise = null;

function getWorker(onProgress) {
  if (!initPromise) {
    initPromise = (async () => {
      const worker = await createWorker('eng', 1, {
        workerPath: asset('./vendor/tesseract/worker.min.js'),
        corePath: asset('./vendor/tesseract/core'),
        langPath: asset('./vendor/tesseract/lang'),
        logger: (m) => onProgress?.(m),
      });
      // PSM 4: single column of variable-size text, best fit for receipts
      await worker.setParameters({ tessedit_pageseg_mode: '4' });
      return worker;
    })().catch((e) => { initPromise = null; throw e; });
  }
  return initPromise;
}

// Downloads and caches the OCR engine and language data so scanning works offline.
export async function prepareOCR(onProgress) { await getWorker(onProgress); }

export async function preprocessImage(file) {
  const bmp = await createImageBitmap(file);
  const MAX = 2000;
  const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = Math.min(255, Math.max(0, (g - 128) * 1.5 + 128));
  }
  ctx.putImageData(img, 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

export async function recogniseReceipt(file, onProgress) {
  const worker = await getWorker(onProgress);
  const processed = await preprocessImage(file);
  const { data } = await worker.recognize(processed, {}, { text: true, blocks: true });
  const lines = [];
  for (const block of data.blocks || []) for (const para of block.paragraphs || []) for (const line of para.lines || []) lines.push(line);
  return { text: data.text || '', lines };
}
