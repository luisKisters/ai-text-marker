// Scores eval/calibration.json and eval/validation.json with the pinned model (Node, onnxruntime-node, same int8
// weights, same 256-token cut as the extension). The default threshold is chosen on the calibration set only.
// The validation set is held out: it is scored and reported at the frozen threshold, never used to choose it.
// Writes eval/results.json (full-precision score per sample) and eval/RESULTS.md.
// Run: pnpm eval   (needs `pnpm fetch-model`; the data comes from `pnpm eval:build`)
import { AutoModelForSequenceClassification, AutoTokenizer, env } from '@huggingface/transformers';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_ID = 'e5-small-ai-detector';
const MAX_TOKENS = 256;
const TARGET_FPR = 0.05;

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = join(root, 'public', 'models') + '/';

const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
const model = await AutoModelForSequenceClassification.from_pretrained(MODEL_ID, { dtype: 'q8' });

async function score(text) {
  const inputs = tokenizer([text], { padding: true, truncation: true, max_length: MAX_TOKENS });
  const { logits } = await model(inputs);
  const [human, ai] = logits.data;
  const max = Math.max(human, ai);
  return Math.exp(ai - max) / (Math.exp(ai - max) + Math.exp(human - max));
}

async function scoreSet(name) {
  const samples = JSON.parse(await readFile(join(root, 'eval', `${name}.json`), 'utf8'));
  const rows = [];
  for (const s of samples) {
    rows.push({ id: s.id, label: s.label, group: s.group, genre: s.genre, family: s.family, model: s.model, words: s.words, score: await score(s.text) });
  }
  console.error(`${name}: scored ${rows.length}`);
  return rows;
}

const calibration = await scoreSet('calibration');
const validation = await scoreSet('validation');

const of = (rows, label, pick = () => true) => rows.filter((r) => r.label === label && pick(r));
const rate = (rows, predicate) => (rows.length === 0 ? NaN : rows.filter((r) => predicate(r.score)).length / rows.length);

function auc(rows) {
  const ais = of(rows, 'ai');
  const humans = of(rows, 'human');
  let wins = 0;
  for (const a of ais) for (const h of humans) wins += a.score > h.score ? 1 : a.score === h.score ? 0.5 : 0;
  return wins / (ais.length * humans.length);
}

const thresholds = [];
for (let t = 0.5; t <= 0.9901; t += 0.01) thresholds.push(Math.round(t * 100) / 100);
const curve = (rows) =>
  thresholds.map((t) => ({
    threshold: t,
    fpr: rate(of(rows, 'human'), (s) => s >= t),
    tpr: rate(of(rows, 'ai'), (s) => s >= t),
  }));

const calibrationCurve = curve(calibration);
const validationCurve = curve(validation);
// Lowest threshold whose calibration human FPR is at most the target. Scores at or above it are marked.
const chosen = calibrationCurve.find((row) => row.fpr <= TARGET_FPR);
if (!chosen) throw new Error('no threshold reaches the target FPR on the calibration set');
const frozen = chosen.threshold;

const breakdown = (rows) => {
  const groups = (label, key) => [...new Set(of(rows, label).map((r) => r[key]).filter(Boolean))].sort();
  const out = [];
  for (const group of groups('human', 'group')) {
    const subset = of(rows, 'human', (r) => r.group === group);
    out.push({ label: 'human', by: 'group', name: group, n: subset.length, rate: rate(subset, (s) => s >= frozen), kind: 'FPR' });
  }
  for (const group of groups('ai', 'group')) {
    const subset = of(rows, 'ai', (r) => r.group === group);
    out.push({ label: 'ai', by: 'group', name: group, n: subset.length, rate: rate(subset, (s) => s >= frozen), kind: 'TPR' });
  }
  for (const family of groups('ai', 'family')) {
    const subset = of(rows, 'ai', (r) => r.family === family);
    out.push({ label: 'ai', by: 'family', name: family, n: subset.length, rate: rate(subset, (s) => s >= frozen), kind: 'TPR' });
  }
  return out;
};

const summarize = (rows, curveRows) => {
  const at = curveRows.find((row) => row.threshold === frozen);
  return {
    humanCount: of(rows, 'human').length,
    aiCount: of(rows, 'ai').length,
    auc: auc(rows),
    fprAtFrozen: at.fpr,
    tprAtFrozen: at.tpr,
    breakdown: breakdown(rows),
  };
};

const results = {
  model: 'onnx-community/e5-small-lora-ai-generated-detector-ONNX onnx/model_quantized.onnx',
  maxTokens: MAX_TOKENS,
  targetHumanFpr: TARGET_FPR,
  rule: 'lowest threshold with calibration human FPR <= target; validation is never used to choose it',
  chosenThreshold: frozen,
  calibration: { ...summarize(calibration, calibrationCurve), thresholds: calibrationCurve, samples: calibration },
  validation: { ...summarize(validation, validationCurve), thresholds: validationCurve, samples: validation },
};
await writeFile(join(root, 'eval', 'results.json'), `${JSON.stringify(results, null, 2)}\n`);

const pct = (x) => (Number.isNaN(x) ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const lines = ['# Eval results', ''];
lines.push('Generated by `pnpm eval`. Data: `pnpm eval:build` (see `eval/README.md`).', '');
lines.push(`Default threshold: **${frozen.toFixed(2)}**, the lowest threshold with human FPR <= ${pct(TARGET_FPR)} on the **calibration** set. The **validation** set is held out and was not used to choose it.`, '');
for (const [title, name, curveRows] of [
  ['Calibration set (used to choose the threshold)', 'calibration', calibrationCurve],
  ['Validation set (held out, reported at the frozen threshold)', 'validation', validationCurve],
]) {
  const s = results[name];
  lines.push(`## ${title}`, '', `${s.humanCount} human, ${s.aiCount} AI. AUC ${s.auc.toFixed(3)}. At ${frozen.toFixed(2)}: human FPR ${pct(s.fprAtFrozen)}, AI TPR ${pct(s.tprAtFrozen)}.`, '');
  lines.push('| Threshold | Human FPR | AI TPR |', '| --- | --- | --- |');
  for (const row of curveRows.filter((r) => Math.round(r.threshold * 100) % 2 === 0 || r.threshold === frozen)) {
    lines.push(`| ${row.threshold.toFixed(2)}${row.threshold === frozen ? ' (default)' : ''} | ${pct(row.fpr)} | ${pct(row.tpr)} |`);
  }
  lines.push('', `At ${frozen.toFixed(2)}, by group:`, '', '| Label | Split by | Name | n | Rate |', '| --- | --- | --- | --- | --- |');
  for (const b of s.breakdown) lines.push(`| ${b.label} | ${b.by} | ${b.name} | ${b.n} | ${b.kind} ${pct(b.rate)} |`);
  lines.push('');
}
for (const [title, rows] of [['Calibration samples', calibration], ['Validation samples', validation]]) {
  lines.push(`## ${title}`, '', '| Label | Id | Group | Words | Score |', '| --- | --- | --- | --- | --- |');
  for (const r of [...rows].sort((a, b) => b.score - a.score)) lines.push(`| ${r.label} | ${r.id} | ${r.group} | ${r.words} | ${r.score} |`);
  lines.push('');
}
await writeFile(join(root, 'eval', 'RESULTS.md'), `${lines.join('\n')}\n`);

console.log(`chosen default threshold (calibration): ${frozen}`);
for (const [name, rows, curveRows] of [['calibration', calibration, calibrationCurve], ['validation', validation, validationCurve]]) {
  console.log(`\n${name}: ${of(rows, 'human').length} human, ${of(rows, 'ai').length} AI, AUC ${auc(rows).toFixed(3)}`);
  console.log('threshold  humanFPR  aiTPR');
  for (const row of curveRows.filter((r) => Math.round(r.threshold * 100) % 3 === 2 || r.threshold === frozen)) console.log(`${row.threshold.toFixed(2)}       ${pct(row.fpr).padStart(6)}   ${pct(row.tpr).padStart(6)}`);
  for (const b of results[name].breakdown) console.log(`  ${b.label} ${b.by} ${b.name} n=${b.n} ${b.kind} ${pct(b.rate)}`);
}
