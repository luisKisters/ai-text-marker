// Builds eval/calibration.json and eval/validation.json from pinned public sources. No text is typed by hand.
//   human, literary : Project Gutenberg plain-text files (pre-2020, public domain), located by start phrase,
//                     recorded as URL + character offsets + SHA-256 of the raw slice and of the whole file
//   human + AI      : MAGE (yaful/MAGE, apache-2.0), pinned dataset revision, row index + SHA-256 of the file
//   AI, Claude      : eval/claude-ai.json (written by Claude for this repo, split by hand before any scoring)
// Usage: pnpm eval:build           rebuild from sources and check against the committed files
//        pnpm eval:build --update  rewrite eval/*.json and the hashes in eval/sources.json
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const evalDir = join(root, 'eval');
const cacheDir = join(evalDir, '.cache');
const update = process.argv.includes('--update');

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const words = (text) => (text === '' ? 0 : text.split(' ').length);
const normalize = (raw) => raw.replace(/\s+/g, ' ').trim();

const sources = JSON.parse(await readFile(join(evalDir, 'sources.json'), 'utf8'));

async function download(url, dest) {
  if (existsSync(dest)) return;
  await mkdir(dirname(dest), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
      return;
    } catch (error) {
      if (attempt >= 4) throw new Error(`download failed for ${url}: ${error}`, { cause: error });
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
}

// --- Project Gutenberg -------------------------------------------------------

/** Collapses whitespace runs and keeps, for every output character, the index of its source character. */
function normalizeWithMap(raw) {
  let text = '';
  const map = [];
  let space = false;
  for (let i = 0; i < raw.length; i++) {
    if (/\s/.test(raw[i])) {
      if (!space) {
        text += ' ';
        map.push(i);
      }
      space = true;
    } else {
      text += raw[i];
      map.push(i);
      space = false;
    }
  }
  return { text, map };
}

const gutenbergFiles = (sources.gutenberg.sha256 ??= {});
const gutenbergRaw = new Map();

async function gutenbergFile(pg) {
  if (gutenbergRaw.has(pg)) return gutenbergRaw.get(pg);
  const url = `https://www.gutenberg.org/cache/epub/${pg}/pg${pg}.txt`;
  const dest = join(cacheDir, `pg${pg}.txt`);
  await download(url, dest);
  const bytes = await readFile(dest);
  const digest = sha256(bytes);
  if (update) gutenbergFiles[pg] = digest;
  else if (gutenbergFiles[pg] !== digest) throw new Error(`Gutenberg ${pg}: file SHA-256 changed (${digest})`);
  const entry = { url, raw: bytes.toString('utf8'), digest };
  gutenbergRaw.set(pg, entry);
  return entry;
}

async function gutenbergSample(p) {
  const { url, raw, digest } = await gutenbergFile(p.pg);
  const bodyStart = Math.max(0, raw.search(/\*\*\* START OF/));
  const { text: norm, map } = normalizeWithMap(raw);
  const bodyNorm = map.findIndex((rawIndex) => rawIndex >= bodyStart);
  // Match on straightened quotes, ignoring case; the stored text keeps the original characters.
  const straight = (t) => t.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').toLowerCase();
  const at = straight(norm).indexOf(straight(normalize(p.start)), bodyNorm);
  if (at < 0) throw new Error(`${p.id}: start phrase not found in pg${p.pg}`);
  const start = map[at];
  // Extend by whole paragraphs until the passage has enough words.
  const breaks = [...raw.matchAll(/\r?\n[ \t]*\r?\n/g)].map((m) => m.index).filter((i) => i > start);
  let end = raw.length;
  let text = '';
  for (const b of breaks) {
    text = normalize(raw.slice(start, b).replaceAll('_', ''));
    end = b;
    if (words(text) >= sources.gutenberg.minWords) break;
  }
  if (words(text) > sources.gutenberg.maxWords) {
    // Long paragraph: stop at the last sentence end that keeps the passage within the word limit.
    const slice = raw.slice(start, end);
    let cut = -1;
    for (const m of slice.matchAll(/[.!?;]["'\u201D\u2019]?(?=\s)/g)) {
      const candidate = normalize(slice.slice(0, m.index + m[0].length).replaceAll('_', ''));
      if (words(candidate) > sources.gutenberg.maxWords) break;
      cut = m.index + m[0].length;
    }
    if (cut < 0) throw new Error(`${p.id}: no sentence end within ${sources.gutenberg.maxWords} words`);
    end = start + cut;
    text = normalize(slice.slice(0, cut).replaceAll('_', ''));
  }
  if (words(text) < sources.gutenberg.minWords) throw new Error(`${p.id}: only ${words(text)} words`);
  return {
    id: p.id,
    split: p.split,
    label: 'human',
    group: 'literary',
    genre: p.genre,
    work: p.work,
    words: words(text),
    text,
    textSha256: sha256(text),
    source: { kind: 'gutenberg', url, fileSha256: digest, start, end, rawSha256: sha256(raw.slice(start, end)) },
  };
}

// --- MAGE ---------------------------------------------------------------------

function parseCsv(input) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const FAMILY = [
  [/(^|_)(7B|13B|30B|65B)$/, 'LLaMA'],
  [/GLM/, 'GLM-130B'],
  [/opt/, 'OPT'],
  [/flan_t5/, 'FLAN-T5'],
  [/_t0_/, 'T0'],
  [/bloom/, 'BLOOM'],
  [/gpt_j/, 'GPT-J'],
  [/gpt_neox/, 'GPT-NeoX'],
  [/gpt-3\.5|davinci/, 'OpenAI GPT-3.x'],
  [/gpt4/, 'OpenAI GPT-4'],
];
const familyOf = (model) => FAMILY.find(([re]) => re.test(model) || re.test(`_${model}_`))?.[1] ?? model;

async function mageSamples(key) {
  const cfg = sources.mage;
  const file = cfg.files[key];
  const url = `https://huggingface.co/datasets/${cfg.repo}/resolve/${cfg.revision}/${file.path}`;
  const dest = join(cacheDir, `mage-${file.path}`);
  await download(url, dest);
  const bytes = await readFile(dest);
  const digest = sha256(bytes);
  if (update && !file.sha256) file.sha256 = digest;
  else if (file.sha256 !== digest) throw new Error(`${file.path}: SHA-256 mismatch (${digest})`);
  const rows = parseCsv(bytes.toString('utf8').replace(/^\uFEFF/, '')).slice(1);

  const humanCount = new Map();
  const machine = new Map(); // model -> { count, domains }
  const out = [];
  rows.forEach((row, index) => {
    const [rawText, label, src] = row;
    if (!rawText || !src) return;
    const text = normalize(rawText);
    const n = words(text);
    if (n < cfg.minWords || n > cfg.maxWords) return;
    const base = {
      id: `mage-${key}-r${index}`,
      split: file.split,
      words: n,
      text,
      textSha256: sha256(text),
      source: { kind: 'mage', repo: cfg.repo, revision: cfg.revision, file: file.path, fileSha256: digest, row: index, src },
    };
    if (key === 'ood') {
      const count = humanCount.get(src) ?? 0;
      if (count >= cfg.oodPerSource) return;
      humanCount.set(src, count + 1);
      const human = label === '1';
      out.push({ ...base, label: human ? 'human' : 'ai', group: human ? 'ood-human' : 'ood-gpt4', genre: src.split('_')[0], family: human ? undefined : familyOf('gpt4') });
    } else if (label === '1') {
      const count = humanCount.get(src) ?? 0;
      if (count >= cfg.humanPerSource) return;
      humanCount.set(src, count + 1);
      out.push({ ...base, label: 'human', group: 'modern-human', genre: src.replace('_human', '') });
    } else {
      const [domain, rest] = src.split('_machine_');
      const state = machine.get(rest) ?? { count: 0, domains: new Set() };
      if (state.count >= cfg.machinePerModel || state.domains.has(domain)) return;
      state.count++;
      state.domains.add(domain);
      machine.set(rest, state);
      out.push({ ...base, label: 'ai', group: 'llm', genre: domain, model: rest, family: familyOf(rest) });
    }
  });
  return out;
}

// --- assemble -----------------------------------------------------------------

const all = [];
const failures = [];
for (const p of sources.gutenberg.passages) {
  try {
    all.push(await gutenbergSample(p));
  } catch (error) {
    failures.push(String(error.message));
  }
}
if (failures.length > 0) throw new Error(`passages failed:\n  ${failures.join('\n  ')}`);
for (const key of Object.keys(sources.mage.files)) all.push(...(await mageSamples(key)));
for (const c of JSON.parse(await readFile(join(evalDir, 'claude-ai.json'), 'utf8'))) {
  const text = normalize(c.text);
  all.push({
    id: c.id,
    split: c.split,
    label: 'ai',
    group: 'claude',
    genre: c.genre,
    family: 'Claude',
    words: words(text),
    text,
    textSha256: sha256(text),
    source: { kind: 'authored', note: 'written by Claude (Sonnet 5.5) for this repo' },
  });
}

const built = {
  calibration: all.filter((s) => s.split === 'calibration'),
  validation: all.filter((s) => s.split === 'validation'),
};
const ids = all.map((s) => s.id);
if (new Set(ids).size !== ids.length) throw new Error('duplicate sample ids');
if (new Set(all.map((s) => s.text)).size !== all.length) throw new Error('duplicate sample texts');

const summary = (list) => {
  const count = (label, group) => list.filter((s) => s.label === label && (!group || s.group === group)).length;
  return `${count('human')} human (${['literary', 'modern-human', 'ood-human'].map((g) => `${g} ${count('human', g)}`).join(', ')}), ${count('ai')} AI (${['llm', 'ood-gpt4', 'claude'].map((g) => `${g} ${count('ai', g)}`).join(', ')})`;
};

for (const [name, list] of Object.entries(built)) {
  const json = `${JSON.stringify(list, null, 2)}\n`;
  const path = join(evalDir, `${name}.json`);
  if (update) await writeFile(path, json);
  else if (!existsSync(path) || (await readFile(path, 'utf8')) !== json) throw new Error(`${name}.json differs from the rebuilt data. Run with --update only if the sources changed on purpose.`);
  console.log(`${name}: ${summary(list)}`);
}
if (update) await writeFile(join(evalDir, 'sources.json'), `${JSON.stringify(sources, null, 2)}\n`);
console.log(update ? 'eval data written' : 'eval data matches the sources');
