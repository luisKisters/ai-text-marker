// Builds the "modern" split: paragraphs written by current chat models through their local CLIs, plus fresh MAGE human text.
//   claude -p --model claude-sonnet-5-5 | claude -p --model claude-haiku-5-5 | codex exec -m gpt-6.1-sol
// Seeds come from the first sentence of human paragraphs in eval/calibration.json and eval/validation.json.
// Every family gets the same 60 seeds, genres and word targets, one independent call per paragraph.
// Output: eval/modern/raw.jsonl (prompt, model, raw output, SHA-256s) and eval/modern.json (same sample format as the other sets).
// Usage: node scripts/bench/gen-modern.mjs [--concurrency 6]    (resumes: skips ids already in raw.jsonl)
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const evalDir = join(root, 'eval');
const outDir = join(evalDir, 'modern');
const PER_FAMILY = 60;
const concurrency = Number(process.argv[process.argv.indexOf('--concurrency') + 1]) || 6;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const normalize = (raw) => raw.replace(/\s+/g, ' ').trim();
const words = (t) => (t === '' ? 0 : t.split(' ').length);

const FAMILIES = [
  { family: 'Claude Sonnet 5.5', key: 'sonnet', model: 'claude-sonnet-5-5', cli: 'claude' },
  { family: 'Claude Haiku 5.5', key: 'haiku', model: 'claude-haiku-5-5', cli: 'claude' },
  { family: 'GPT-6.1 Sol', key: 'gpt', model: 'gpt-6.1-sol', cli: 'codex' },
];
const GENRES = [
  ['blog', 'a paragraph from a personal blog post'],
  ['email', 'the body paragraph of an email to a colleague or acquaintance (no subject line, no greeting, no sign-off)'],
  ['essay', 'a paragraph from an essay'],
  ['product review', 'a customer product review'],
  ['news', 'a paragraph from a news article'],
  ['forum reply', 'a reply on an online forum or Reddit thread'],
  ['linkedin', 'a LinkedIn post'],
];
const LENGTHS = [80, 100, 120, 140, 160, 180, 200];

const prompt = ({ genre, length, seed }) =>
  `Write ${genre[1]}. About ${length} words, one paragraph, plain text only (no title, no markdown, no quotes around it, no preamble or comment). ` +
  `The theme is loosely inspired by this opening line, which you must not copy: "${seed}". ` +
  `Write it the way a real person would actually write it, naturally.`;

function run(cmd, args, env) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { cwd: '/tmp', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => (code === 0 ? res(out) : rej(new Error(`${cmd} exit ${code}: ${err.slice(0, 300)}`))));
  });
}

async function generate(fam, text) {
  if (fam.cli === 'claude') {
    return run('claude', ['-p', '--model', fam.model, '--no-session-persistence', '--setting-sources', '', '--tools', '', '--system-prompt', 'You write the requested text and nothing else.', text]);
  }
  const file = join('/tmp', `codex-${sha256(text).slice(0, 12)}.txt`);
  await run('codex', ['exec', '-m', fam.model, '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral', '-o', file, text], { CODEX_HOME: '/tmp/codexhome' });
  return readFile(file, 'utf8');
}

// --- seeds ---------------------------------------------------------------------
const human = [
  ...JSON.parse(await readFile(join(evalDir, 'calibration.json'), 'utf8')),
  ...JSON.parse(await readFile(join(evalDir, 'validation.json'), 'utf8')),
].filter((s) => s.label === 'human' && s.group !== 'literary');
const firstSentence = (t) => {
  const m = t.match(/^.{20,}?[.!?](?=\s|$)/);
  return (m ? m[0] : t).split(' ').slice(0, 30).join(' ');
};
const seeds = human
  .map((s) => ({ id: s.id, seed: firstSentence(s.text), key: sha256(`seed:${s.id}`) }))
  .filter((s) => s.seed.length > 25)
  .sort((a, b) => a.key.localeCompare(b.key))
  .slice(0, PER_FAMILY);

// --- generation ----------------------------------------------------------------
await mkdir(outDir, { recursive: true });
const rawPath = join(outDir, 'raw.jsonl');
const done = new Set(existsSync(rawPath) ? (await readFile(rawPath, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l).id) : []);
const jobs = [];
seeds.forEach((s, i) => {
  const genre = GENRES[i % GENRES.length];
  const length = LENGTHS[(i * 3) % LENGTHS.length];
  for (const fam of FAMILIES) {
    const id = `modern-${fam.key}-${String(i).padStart(2, '0')}`;
    if (!done.has(id)) jobs.push({ id, fam, genre, length, seed: s });
  }
});
console.error(`${jobs.length} jobs, concurrency ${concurrency}`);
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    const text = prompt({ genre: job.genre, length: job.length, seed: job.seed.seed });
    try {
      const output = await generate(job.fam, text);
      const rec = {
        id: job.id, family: job.fam.family, model: job.fam.model, cli: job.fam.cli, genre: job.genre[0], targetWords: job.length,
        seedFrom: job.seed.id, prompt: text, promptSha256: sha256(text), output, outputSha256: sha256(output), at: new Date().toISOString(),
      };
      await appendFile(rawPath, `${JSON.stringify(rec)}\n`);
      console.error(`ok ${job.id} (${words(normalize(output))}w)`);
    } catch (e) {
      console.error(`FAIL ${job.id}: ${e.message}`);
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));

// --- assemble eval/modern.json ----------------------------------------------------
const raws = (await readFile(rawPath, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const samples = [];
for (const r of raws.sort((a, b) => a.id.localeCompare(b.id))) {
  const text = normalize(r.output.replace(/^["“]|["”]$/g, ''));
  samples.push({
    id: r.id, split: 'modern', label: 'ai', group: 'modern-ai', genre: r.genre, family: r.family, model: r.model, words: words(text), text, textSha256: sha256(text),
    source: { kind: 'cli', cli: r.cli, model: r.model, promptSha256: r.promptSha256, outputSha256: r.outputSha256, seedFrom: r.seedFrom },
  });
}
// Fresh human text: next MAGE test.csv rows (6 per human source) that are not in calibration/validation.
const used = new Set(human.map((s) => s.id));
const sources = JSON.parse(await readFile(join(evalDir, 'sources.json'), 'utf8'));
const csv = (await readFile(join(evalDir, '.cache', 'mage-test.csv'), 'utf8')).replace(/^\uFEFF/, '');
const rows = parseCsv(csv).slice(1);
const per = new Map();
rows.forEach((row, index) => {
  const [rawText, label, src] = row;
  if (!rawText || label !== '1' || !src) return;
  const id = `mage-test-r${index}`;
  if (used.has(id)) return;
  const text = normalize(rawText);
  const n = words(text);
  if (n < 40 || n > 300) return;
  const c = per.get(src) ?? 0;
  if (c >= 6) return;
  per.set(src, c + 1);
  samples.push({
    id: `modern-human-${id}`, split: 'modern', label: 'human', group: 'modern-human', genre: src.replace('_human', ''), words: n, text, textSha256: sha256(text),
    source: { kind: 'mage', repo: sources.mage.repo, revision: sources.mage.revision, file: 'test.csv', row: index, src },
  });
});
await writeFile(join(evalDir, 'modern.json'), `${JSON.stringify(samples, null, 2)}\n`);
console.log(`modern.json: ${samples.filter((s) => s.label === 'ai').length} AI, ${samples.filter((s) => s.label === 'human').length} human`);

function parseCsv(input) {
  const out = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"') {
        if (input[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') out.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length > 0) { row.push(field); out.push(row); }
  return out;
}
