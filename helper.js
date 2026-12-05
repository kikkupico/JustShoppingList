// Client for the optional local agent helper (agent/server.mjs), which hands
// work to agent CLIs (Claude Code, Codex, Gemini CLI, Antigravity).
// The app works fully without it; these calls only run when it's paired.

async function call(settings, path, { method = 'GET', body, signal } = {}) {
  const res = await fetch(settings.helperUrl.replace(/\/$/, '') + path, {
    method,
    signal,
    headers: { 'Content-Type': 'application/json', 'X-Pair-Token': settings.helperToken || '' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error(data?.error || `Helper error ${res.status}`);
  return data;
}

export async function health(settings) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 2500);
  try { return await call(settings, '/health', { signal: ctrl.signal }); }
  finally { clearTimeout(t); }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// Shrink big photos before sending: plenty for reading a receipt, far fewer tokens.
async function downscale(file, max = 1800) {
  if (file.type === 'application/pdf') return file;
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.round(bmp.width * s), Math.round(bmp.height * s));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
}

export async function extractReceipt(settings, file) {
  const blob = await downscale(file);
  const data = await fileToBase64(blob);
  return call(settings, '/extract-receipt', { method: 'POST', body: { data, mediaType: blob.type || file.type, cli: settings.agentCli || undefined } });
}

export function chat(settings, messages, snapshot) {
  return call(settings, '/chat', { method: 'POST', body: { messages, snapshot, cli: settings.agentCli || undefined } });
}
