// Runs a job on an agent CLI installed on this machine (Claude Code, Codex,
// Gemini CLI, Antigravity), in headless, read-only mode, inside a throwaway
// workspace folder. The agent's final message must be JSON matching a schema;
// we validate it with zod rather than trusting it.
import { spawn } from 'node:child_process';
import { writeFile, readFile, mkdtemp, rm, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';

const TIMEOUT_MS = Number(process.env.JSL_CLI_TIMEOUT || 5 * 60 * 1000);
const MODEL = process.env.JSL_CLI_MODEL || '';

// Each adapter turns a job into argv for that CLI, and its output into text.
// job: { dir, prompt, schema (JSON Schema object), schemaFile, outFile, images: [paths] }
export const ADAPTERS = {
  claude: {
    label: 'Claude Code',
    bin: 'claude',
    args: (j) => [
      '-p', j.prompt,
      '--output-format', 'json',
      '--json-schema', JSON.stringify(j.schema),
      // Read-only: file reading, plus our query script and nothing else.
      '--tools', 'Read,Grep,Glob,Bash',
      '--allowedTools', 'Read', 'Grep', 'Glob', 'Bash(node query.mjs:*)',
      '--permission-mode', 'dontAsk',
      '--no-session-persistence',
      '--strict-mcp-config',
      '--disable-slash-commands',
      ...(MODEL ? ['--model', MODEL] : []),
    ],
    output: async (stdout) => {
      const o = JSON.parse(stdout);
      if (o.is_error) throw new Error(o.result || 'Claude Code reported an error');
      return o.structured_output ?? o.result;
    },
  },
  agy: {
    label: 'Antigravity',
    bin: 'agy',
    args: (j) => ['-p', j.prompt, '--output-format', 'json', '--json-schema', JSON.stringify(j.schema), '--mode', 'plan', '--disable-slash-commands', ...(MODEL ? ['--model', MODEL] : [])],
    output: async (stdout) => { const o = JSON.parse(stdout); return o.structured_output ?? o.result ?? o.response ?? o; },
  },
  codex: {
    label: 'Codex',
    bin: 'codex',
    args: (j) => [
      'exec', '--skip-git-repo-check', '--ephemeral', '--color', 'never',
      '-s', 'read-only', '-C', j.dir,
      '--output-schema', j.schemaFile, '-o', j.outFile,
      ...(MODEL ? ['-m', MODEL] : []),
      j.prompt,
      // -i takes several values, so it goes after the prompt.
      ...j.images.flatMap(i => ['-i', i]),
    ],
    output: async (_stdout, j) => readFile(j.outFile, 'utf8'),
  },
  gemini: {
    label: 'Gemini CLI',
    bin: 'gemini',
    // plan = read-only approval mode
    // Our throwaway folder is new each time, so skip the folder-trust prompt.
    args: (j) => ['-p', j.prompt, '-o', 'json', '--approval-mode', 'plan', '--skip-trust', ...(MODEL ? ['-m', MODEL] : [])],
    output: async (stdout) => { const o = JSON.parse(stdout); if (o.error) throw new Error(o.error.message || 'Gemini CLI error'); return o.response; },
  },
};

// Any other CLI: JSL_CLI_CMD='["mycli","--headless","{prompt}"]'.
// Placeholders: {prompt} {dir} {schema} {schemaFile} {outFile}. Output = stdout.
if (process.env.JSL_CLI_CMD) {
  const tmpl = JSON.parse(process.env.JSL_CLI_CMD);
  ADAPTERS.custom = {
    label: `Custom (${tmpl[0].split('/').pop()})`,
    bin: tmpl[0],
    args: (j) => tmpl.slice(1).map(a => a
      .replaceAll('{prompt}', j.prompt).replaceAll('{dir}', j.dir)
      .replaceAll('{schema}', JSON.stringify(j.schema)).replaceAll('{schemaFile}', j.schemaFile).replaceAll('{outFile}', j.outFile)),
    output: async (stdout) => stdout,
  };
}

async function onPath(bin) {
  if (bin.includes('/')) return access(bin, constants.X_OK).then(() => true, () => false);
  for (const d of (process.env.PATH || '').split(delimiter)) {
    try { await access(join(d, bin), constants.X_OK); return true; } catch {}
  }
  return false;
}

export async function availableClis() {
  const out = [];
  for (const [id, a] of Object.entries(ADAPTERS)) if (await onPath(a.bin)) out.push({ id, label: a.label });
  return out;
}

// Pull a JSON object out of whatever the CLI returned: an object already, a
// JSON string, or JSON inside prose / a ```json fence.
export function extractJson(value) {
  if (value && typeof value === 'object') return value;
  const text = String(value ?? '').trim();
  try { return JSON.parse(text); } catch {}
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) { try { return JSON.parse(fence[1]); } catch {} }
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(text.slice(a, b + 1)); } catch {} }
  throw new Error('The agent did not return JSON');
}

function run(bin, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(Object.assign(new Error(`${bin} took longer than ${Math.round(TIMEOUT_MS / 1000)}s`), { status: 504 })); }, TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(Object.assign(new Error(`${bin} exited with code ${code}: ${(stderr || stdout).trim().split('\n').slice(-3).join(' ').slice(0, 400)}`), { status: 502 }));
    });
  });
}

// files: { 'name': string | Buffer | object }. Returns the validated result.
export async function runAgent({ cli, prompt, files = {}, images = [], schema, validate }) {
  const adapter = ADAPTERS[cli];
  if (!adapter) throw Object.assign(new Error(`Unknown agent CLI "${cli}"`), { status: 400 });
  const dir = await mkdtemp(join(tmpdir(), 'jsl-agent-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const data = Buffer.isBuffer(content) || typeof content === 'string' ? content : JSON.stringify(content, null, 1);
      await writeFile(join(dir, name), data);
    }
    const job = {
      dir, prompt, schema,
      schemaFile: join(dir, '.schema.json'),
      outFile: join(dir, '.answer.txt'),
      images: images.map(i => join(dir, i)),
    };
    await writeFile(job.schemaFile, JSON.stringify(schema));
    const started = Date.now();
    const stdout = await run(adapter.bin, adapter.args(job), dir);
    const raw = extractJson(await adapter.output(stdout, job));
    const parsed = validate.safeParse(raw);
    if (!parsed.success) throw Object.assign(new Error(`The agent's answer didn't match the expected shape: ${parsed.error.issues[0]?.message}`), { status: 502 });
    return { result: parsed.data, ms: Date.now() - started };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
