// Scores 40 eval samples with the local model and compares them with eval/results.json (written by `pnpm eval`).
// The 4-bit export is not byte-identical across platforms (float rounding in the export), so CI checks that the model it
// built gives the same scores: at most 0.01 logit apart. Run: pnpm check-scores (needs `pnpm fetch-model`).
import { AutoModelForSequenceClassification, AutoTokenizer, Tensor, env } from '@huggingface/transformers';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(await readFile(join(root, 'scripts', 'model.lock.json'), 'utf8'));
const results = JSON.parse(await readFile(join(root, 'eval', 'results.json'), 'utf8'));
const MAX_TOKENS = results.maxTokens;
const TOLERANCE = 0.01;

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = join(root, 'public', 'models') + '/';
const tokenizer = await AutoTokenizer.from_pretrained(lock.localName);
const model = await AutoModelForSequenceClassification.from_pretrained(lock.localName, { dtype: 'q4' });

// Same as scripts/eval.mjs: the logit difference [ai] - [human], with the closing [SEP] kept on truncation.
async function logit(text) {
  let ids = Array.from(tokenizer(text).input_ids.data);
  if (ids.length > MAX_TOKENS) ids = [...ids.slice(0, MAX_TOKENS - 1), ids[ids.length - 1]];
  const input_ids = new Tensor('int64', BigInt64Array.from(ids), [1, ids.length]);
  const attention_mask = new Tensor('int64', new BigInt64Array(ids.length).fill(1n), [1, ids.length]);
  const { logits } = await model({ input_ids, attention_mask });
  return logits.data[lock.source.aiIndex] - logits.data[1 - lock.source.aiIndex];
}

const texts = new Map();
for (const file of ['calibration', 'modern']) for (const s of JSON.parse(await readFile(join(root, 'eval', `${file}.json`), 'utf8'))) texts.set(s.id, s.text);
const expected = [...results.calibration.samples.slice(0, 20), ...results.modern.samples.slice(0, 20)];
let worst = 0;
for (const s of expected) {
  const p = Math.min(Math.max(s.score, 1e-12), 1 - 1e-12);
  worst = Math.max(worst, Math.abs((await logit(texts.get(s.id))) - Math.log(p / (1 - p))));
}
console.log(`scores match eval/results.json: ${expected.length} samples, largest difference ${worst.toExponential(2)} logit`);
if (!(worst <= TOLERANCE)) {
  console.error(`the model differs from the one eval/results.json was made with (tolerance ${TOLERANCE} logit)`);
  process.exit(1);
}
