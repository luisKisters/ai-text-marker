// Second human pool for the modern split, in raw (non-MAGE) web text: Yelp reviews, Reddit post bodies, student essays and CNN news.
// Rows come from the Hugging Face datasets-server in file order (first rows that pass the filters), so no detector score is looked at.
// Output: eval/web-human.json (same sample format; split 'web'). The text is stored, so the committed file is the record.
// Usage: node scripts/bench/build-web-human.mjs
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const words = (t) => (t === '' ? 0 : t.split(' ').length);
const PER = 15;
const SOURCES = [
  { key: 'yelp', genre: 'review', dataset: 'Yelp/yelp_review_full', config: 'yelp_review_full', split: 'train', pick: (r) => r.text.replaceAll('\\n', ' ') },
  { key: 'reddit', genre: 'forum', dataset: 'sentence-transformers/reddit-title-body', config: 'default', split: 'train', pick: (r) => r.body },
  { key: 'ivypanda', genre: 'essay', dataset: 'qwedsacf/ivypanda-essays', config: 'default', split: 'train', pick: (r) => (r.TEXT.split(/\n\s*\n/).map(norm).filter((p) => words(p) >= 70)[1] ?? '') },
  { key: 'cnn', genre: 'news', dataset: 'abisee/cnn_dailymail', config: '3.0.0', split: 'train', pick: (r) => r.article },
];

// Cut to whole sentences within 200 words.
function clip(text) {
  if (words(text) <= 200) return text;
  let out = '';
  for (const s of text.match(/[^.!?]+[.!?]+["')\]]*\s*/g) ?? []) {
    if (words(norm(out + s)) > 200) break;
    out += s;
  }
  return norm(out);
}

const samples = [];
for (const src of SOURCES) {
  let got = 0;
  for (let offset = 0; got < PER && offset < 2000; offset += 100) {
    const url = `https://datasets-server.huggingface.co/rows?dataset=${src.dataset}&config=${src.config}&split=${src.split}&offset=${offset}&length=100`;
    let res;
    for (let attempt = 1; attempt <= 4; attempt++) {
      res = await fetch(url);
      if (res.ok) break;
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    for (const { row_idx, row } of (await res.json()).rows) {
      if (got >= PER) break;
      const text = clip(norm(src.pick(row) ?? ''));
      const n = words(text);
      if (n < 60 || n > 200 || /https?:\/\/|\[removed\]|\[deleted\]/.test(text)) continue;
      samples.push({
        id: `web-${src.key}-r${row_idx}`, split: 'web', label: 'human', group: 'web-human', genre: src.genre, words: n, text, textSha256: sha256(text),
        source: { kind: 'datasets-server', dataset: src.dataset, config: src.config, split: src.split, row: row_idx },
      });
      got++;
    }
  }
  console.error(src.key, got);
}
await writeFile(join(root, 'eval', 'web-human.json'), `${JSON.stringify(samples, null, 2)}\n`);
console.log(`web-human.json: ${samples.length} human`);
