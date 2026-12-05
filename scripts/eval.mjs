// Scores the eval sets with the pinned detector (Node, onnxruntime-node, same int8 weights, same 256-token cut, one text
// per forward pass) and writes eval/results.json (full-precision score for every sample) and eval/RESULTS.md.
//   calibration : the only set used to choose the default threshold (lowest threshold with human FPR <= 1%)
//   validation  : held out, reported at the frozen threshold
//   modern      : 180 AI paragraphs from current chat models (Claude Sonnet 5.5, Claude Haiku 5.5, GPT-6.1 Sol) and 60 MAGE
//                 humans; web: 60 raw web human paragraphs. Both are report-only, at the frozen threshold.
// Run: pnpm eval   (needs `pnpm fetch-model`; the data comes from `pnpm eval:build` and the bench sets in eval/)
import { AutoModelForSequenceClassification, AutoTokenizer, Tensor, env } from '@huggingface/transformers';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(await readFile(join(root, 'scripts', 'model.lock.json'), 'utf8'));
const MODEL_ID = lock.localName;
const AI = lock.source.aiIndex;
const MAX_TOKENS = 256;
const TARGET_FPR = 0.01;

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = join(root, 'public', 'models') + '/';

const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
const model = await AutoModelForSequenceClassification.from_pretrained(MODEL_ID, { dtype: 'q4' });

async function score(text) {
  // Same cut as lib/text.ts truncateKeepingEnd: the first MAX_TOKENS - 1 ids, then the closing [SEP].
  let ids = Array.from(tokenizer(text).input_ids.data);
  if (ids.length > MAX_TOKENS) ids = [...ids.slice(0, MAX_TOKENS - 1), ids[ids.length - 1]];
  const input_ids = new Tensor('int64', BigInt64Array.from(ids), [1, ids.length]);
  const attention_mask = new Tensor('int64', new BigInt64Array(ids.length).fill(1n), [1, ids.length]);
  const { logits } = await model({ input_ids, attention_mask });
  const ai = logits.data[AI];
  const human = logits.data[1 - AI];
  const max = Math.max(human, ai);
  return Math.exp(ai - max) / (Math.exp(ai - max) + Math.exp(human - max));
}

// GPT-6.1 Sol writes curly quotes and the MAGE humans have none. Folding them gives a check that is free of that shortcut.
const FOLD = { '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2013': '-', '\u2014': ' - ', '\u2026': '...', '\u00a0': ' ' };
const fold = (text) => text.replace(/[\u2018\u2019\u201c\u201d\u2013\u2014\u2026\u00a0]/g, (c) => FOLD[c]);

async function scoreSet(file, { ascii = false } = {}) {
  const samples = JSON.parse(await readFile(join(root, 'eval', `${file}.json`), 'utf8'));
  const rows = [];
  for (const s of samples) {
    const row = { id: s.id, label: s.label, group: s.group, genre: s.genre, family: s.family, model: s.model, words: s.words, score: await score(s.text) };
    if (ascii && s.label === 'ai' && fold(s.text) !== s.text) row.scoreAscii = await score(fold(s.text));
    else if (ascii && s.label === 'ai') row.scoreAscii = row.score;
    rows.push(row);
  }
  console.error(`${file}: scored ${rows.length}`);
  return rows;
}

const calibration = await scoreSet('calibration');
const validation = await scoreSet('validation');
const modern = await scoreSet('modern', { ascii: true });
const web = await scoreSet('web-human');

const of = (rows, label, pick = () => true) => rows.filter((r) => r.label === label && pick(r));
const rate = (rows, predicate) => (rows.length === 0 ? NaN : rows.filter((r) => predicate(r)).length / rows.length);

function auc(ai, human) {
  let wins = 0;
  for (const a of ai) for (const h of human) wins += a > h ? 1 : a === h ? 0.5 : 0;
  return wins / (ai.length * human.length);
}

// Thresholds are the values the side panel slider can produce: the logit axis in steps of 0.05, as 5-decimal probabilities.
const thresholds = [];
for (let x = 0; x <= 11.5001; x += 0.05) {
  const p = Math.round((1 / (1 + Math.exp(-x))) * 1e5) / 1e5;
  if (thresholds[thresholds.length - 1] !== p) thresholds.push(p);
}
const curve = (rows, field = 'score') =>
  thresholds.map((t) => ({ threshold: t, fpr: rate(of(rows, 'human'), (r) => r[field] >= t), tpr: rate(of(rows, 'ai'), (r) => r[field] >= t) }));
const calibrationCurve = curve(calibration);
const validationCurve = curve(validation);
const chosen = calibrationCurve.find((row) => row.fpr <= TARGET_FPR);
if (!chosen) throw new Error('no threshold reaches the target FPR on the calibration set');
const frozen = chosen.threshold;
const atFrozen = (r) => r.score >= frozen;

const breakdown = (rows) => {
  const out = [];
  const groups = (label, key) => [...new Set(of(rows, label).map((r) => r[key]).filter(Boolean))].sort();
  for (const [label, key, kind] of [['human', 'group', 'FPR'], ['ai', 'group', 'TPR'], ['ai', 'family', 'TPR']]) {
    for (const name of groups(label, key)) {
      const subset = of(rows, label, (r) => r[key] === name);
      out.push({ label, by: key, name, n: subset.length, rate: rate(subset, atFrozen), kind });
    }
  }
  return out;
};

const summarize = (rows, curveRows) => {
  const at = curveRows.find((row) => row.threshold === frozen);
  const ai = of(rows, 'ai').map((r) => r.score);
  const human = of(rows, 'human').map((r) => r.score);
  return { humanCount: human.length, aiCount: ai.length, auc: auc(ai, human), fprAtFrozen: at.fpr, tprAtFrozen: at.tpr, breakdown: breakdown(rows) };
};

// Modern set: AI from current chat models against two human pools.
const modernAi = of(modern, 'ai');
const modernHuman = of(modern, 'human');
const families = [...new Set(modernAi.map((r) => r.family))].sort();
const modernSummary = {
  aiCount: modernAi.length,
  mageHumanCount: modernHuman.length,
  webHumanCount: web.length,
  tpr: rate(modernAi, atFrozen),
  tprAscii: rate(modernAi, (r) => r.scoreAscii >= frozen),
  mageHumanFpr: rate(modernHuman, atFrozen),
  webHumanFpr: rate(web, atFrozen),
  byFamily: families.map((family) => {
    const subset = modernAi.filter((r) => r.family === family);
    return { family, n: subset.length, tpr: rate(subset, atFrozen), tprAscii: rate(subset, (r) => r.scoreAscii >= frozen) };
  }),
  auc: {
    vsMage: auc(modernAi.map((r) => r.score), modernHuman.map((r) => r.score)),
    vsWeb: auc(modernAi.map((r) => r.score), web.map((r) => r.score)),
    asciiVsMage: auc(modernAi.map((r) => r.scoreAscii), modernHuman.map((r) => r.score)),
    asciiVsWeb: auc(modernAi.map((r) => r.scoreAscii), web.map((r) => r.score)),
  },
  thresholds: thresholds.map((t) => ({
    threshold: t,
    tpr: rate(modernAi, (r) => r.score >= t),
    mageHumanFpr: rate(modernHuman, (r) => r.score >= t),
    webHumanFpr: rate(web, (r) => r.score >= t),
  })),
};

const results = {
  model: `${lock.source.repo}@${lock.source.revision}, 4-bit ONNX (${lock.files.find((f) => f.path.endsWith('.onnx')).path})`,
  maxTokens: MAX_TOKENS,
  targetHumanFpr: TARGET_FPR,
  rule: 'lowest threshold with calibration human FPR <= target; validation, modern and web are never used to choose it',
  thresholdGrid: 'logit axis, step 0.05, rounded to 5 decimals',
  chosenThreshold: frozen,
  calibration: { ...summarize(calibration, calibrationCurve), thresholds: calibrationCurve, samples: calibration },
  validation: { ...summarize(validation, validationCurve), thresholds: validationCurve, samples: validation },
  modern: { ...modernSummary, samples: modern },
  web: { samples: web },
};
await writeFile(join(root, 'eval', 'results.json'), `${JSON.stringify(results, null, 2)}\n`);

const pct = (x) => (Number.isNaN(x) ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const show = (t) => String(t);
// The grid point nearest to each round threshold, plus the frozen one.
const KEY = [0.5, 0.9, 0.98, 0.99, 0.995, 0.998, 0.9995, 0.9999];
const keyRows = (rows) => {
  const picked = new Set(KEY.map((k) => rows.reduce((best, r) => (Math.abs(r.threshold - k) < Math.abs(best.threshold - k) ? r : best)).threshold));
  picked.add(frozen);
  return rows.filter((r) => picked.has(r.threshold));
};
const lines = ['# Eval results', '', `Model: ${results.model}. Generated by \`pnpm eval\`. Data: \`pnpm eval:build\` and \`eval/README.md\`.`, ''];
lines.push(`Default threshold: **${show(frozen)}**, the lowest threshold with human FPR <= ${pct(TARGET_FPR)} on the **calibration** set. Validation, modern and web are held out and were not used to choose it.`, '');
for (const [title, name, curveRows] of [
  ['Calibration set (used to choose the threshold)', 'calibration', calibrationCurve],
  ['Validation set (held out, reported at the frozen threshold)', 'validation', validationCurve],
]) {
  const s = results[name];
  lines.push(`## ${title}`, '', `${s.humanCount} human, ${s.aiCount} AI. AUC ${s.auc.toFixed(3)}. At ${show(frozen)}: human FPR ${pct(s.fprAtFrozen)}, AI TPR ${pct(s.tprAtFrozen)}.`, '');
  lines.push('| Threshold | Human FPR | AI TPR |', '| --- | --- | --- |');
  for (const row of keyRows(curveRows)) lines.push(`| ${show(row.threshold)}${row.threshold === frozen ? ' (default)' : ''} | ${pct(row.fpr)} | ${pct(row.tpr)} |`);
  lines.push('', `At ${show(frozen)}, by group:`, '', '| Label | Split by | Name | n | Rate |', '| --- | --- | --- | --- | --- |');
  for (const b of s.breakdown) lines.push(`| ${b.label} | ${b.by} | ${b.name} | ${b.n} | ${b.kind} ${pct(b.rate)} |`);
  lines.push('');
}
const m = results.modern;
lines.push('## Modern set (report only, at the frozen threshold)', '', `${m.aiCount} AI paragraphs from current chat models, ${m.mageHumanCount} MAGE human paragraphs and ${m.webHumanCount} raw web human paragraphs (Yelp, Reddit, student essays, CNN).`, '');
lines.push(`At ${show(frozen)}: AI TPR ${pct(m.tpr)} (${pct(m.tprAscii)} with typographic quotes folded to ASCII). Human FPR ${pct(m.mageHumanFpr)} on MAGE humans, ${pct(m.webHumanFpr)} on web humans.`, '');
lines.push(`AUC (AI vs MAGE humans / vs web humans): ${m.auc.vsMage.toFixed(3)} / ${m.auc.vsWeb.toFixed(3)}. With ASCII-folded AI: ${m.auc.asciiVsMage.toFixed(3)} / ${m.auc.asciiVsWeb.toFixed(3)}.`, '');
lines.push('| Family | n | TPR | TPR (ASCII-folded) |', '| --- | --- | --- | --- |');
for (const f of m.byFamily) lines.push(`| ${f.family} | ${f.n} | ${pct(f.tpr)} | ${pct(f.tprAscii)} |`);
lines.push('', '| Threshold | Modern AI TPR | MAGE human FPR | Web human FPR |', '| --- | --- | --- | --- |');
for (const row of keyRows(m.thresholds)) lines.push(`| ${show(row.threshold)}${row.threshold === frozen ? ' (default)' : ''} | ${pct(row.tpr)} | ${pct(row.mageHumanFpr)} | ${pct(row.webHumanFpr)} |`);
lines.push('');
for (const [title, rows] of [['Calibration samples', calibration], ['Validation samples', validation], ['Modern samples', modern], ['Web human samples', web]]) {
  lines.push(`## ${title}`, '', '| Label | Id | Group | Words | Score |', '| --- | --- | --- | --- | --- |');
  for (const r of [...rows].sort((a, b) => b.score - a.score)) lines.push(`| ${r.label} | ${r.id} | ${r.group} | ${r.words} | ${r.score} |`);
  lines.push('');
}
await writeFile(join(root, 'eval', 'RESULTS.md'), `${lines.join('\n')}\n`);

console.log(`chosen default threshold (calibration): ${frozen}`);
for (const name of ['calibration', 'validation']) {
  const s = results[name];
  console.log(`\n${name}: ${s.humanCount} human, ${s.aiCount} AI, AUC ${s.auc.toFixed(3)}; at ${frozen}: FPR ${pct(s.fprAtFrozen)} TPR ${pct(s.tprAtFrozen)}`);
  for (const b of s.breakdown) console.log(`  ${b.label} ${b.by} ${b.name} n=${b.n} ${b.kind} ${pct(b.rate)}`);
}
console.log(`\nmodern: TPR ${pct(m.tpr)} (ascii ${pct(m.tprAscii)}) mageFPR ${pct(m.mageHumanFpr)} webFPR ${pct(m.webHumanFpr)}`);
for (const f of m.byFamily) console.log(`  ${f.family} n=${f.n} TPR ${pct(f.tpr)} ascii ${pct(f.tprAscii)}`);
console.log('AUC', JSON.stringify(m.auc));
console.log('calibration curve:');
for (const row of keyRows(calibrationCurve)) console.log(`  ${row.threshold} FPR ${pct(row.fpr)} TPR ${pct(row.tpr)}`);
console.log('modern curve:');
for (const row of keyRows(m.thresholds)) console.log(`  ${row.threshold} TPR ${pct(row.tpr)} mageFPR ${pct(row.mageHumanFpr)} webFPR ${pct(row.webHumanFpr)}`);
