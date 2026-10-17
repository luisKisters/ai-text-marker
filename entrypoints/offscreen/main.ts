import { AutoModelForSequenceClassification, AutoTokenizer, env } from '@huggingface/transformers';
import { mark } from '@/lib/perf';
import { aiProbability } from '@/lib/text';
import { IdleGate } from '@/lib/idle';
import type { OffscreenIdleNotice, OffscreenScoreResponse } from '@/lib/messages';

mark('off-module-start');
const MODEL_ID = 'e5-small-ai-detector';
const MAX_TOKENS = 256;
const BATCH_SIZE = 4;
const IDLE_MS = 60_000;

// Everything is local. No remote host, no browser cache, one WASM thread.
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = chrome.runtime.getURL('models/');
env.useBrowserCache = false;
env.useWasmCache = false;
const wasm = env.backends.onnx.wasm;
if (wasm) {
  wasm.numThreads = 1;
  wasm.proxy = false;
  wasm.wasmPaths = {
    mjs: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.mjs'),
    wasm: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.wasm'),
  };
}

const gate = new IdleGate(IDLE_MS, () => {
  const notice: OffscreenIdleNotice = { type: 'offscreen-idle' };
  void chrome.runtime.sendMessage(notice);
});

gate.begin(); // loading the model counts as work
const detector = (async () => {
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(MODEL_ID),
    AutoModelForSequenceClassification.from_pretrained(MODEL_ID, { dtype: 'q8', device: 'wasm' }),
  ]);
  mark('off-model-ready');
  return { tokenizer, model };
})();
detector.then(
  () => gate.end(),
  () => gate.end(),
);

let queue: Promise<unknown> = Promise.resolve();

async function scoreBatch(texts: string[]): Promise<number[]> {
  const { tokenizer, model } = await detector;
  const inputs = tokenizer(texts, { padding: true, truncation: true, max_length: MAX_TOKENS });
  const output = (await model(inputs)) as { logits: { data: Float32Array; dims: number[] } };
  const classes = output.logits.dims[1] ?? 2;
  mark('off-first-inference-done');
  return texts.map((_, row) => aiProbability(output.logits.data.subarray(row * classes, row * classes + classes)));
}

async function scoreAll(texts: string[]): Promise<number[]> {
  // Short batches only, sorted by length so padding stays small.
  const order = texts.map((_, index) => index).sort((a, b) => (texts[a]?.length ?? 0) - (texts[b]?.length ?? 0));
  const scores = new Array<number>(texts.length).fill(0);
  for (let start = 0; start < order.length; start += BATCH_SIZE) {
    const slice = order.slice(start, start + BATCH_SIZE);
    const result = await scoreBatch(slice.map((index) => texts[index] ?? ''));
    slice.forEach((index, i) => {
      scores[index] = result[i] ?? 0;
    });
  }
  return scores;
}

chrome.runtime.onMessage.addListener((message: { target?: string; type?: string; texts?: string[] }, _sender, sendResponse) => {
  if (message.target !== 'offscreen') return false;
  if (message.type === 'close-if-idle') {
    sendResponse({ idle: gate.isIdle() });
    return false;
  }
  if (message.type !== 'score' || !message.texts) return false;
  const texts = message.texts;
  gate.begin();
  queue = queue
    .then(() => scoreAll(texts))
    .then(
      (scores) => {
        const response: OffscreenScoreResponse = { scores };
        sendResponse(response);
      },
      (error: unknown) => {
        console.warn('AI Text Marker: inference failed', error);
        sendResponse(undefined);
      },
    )
    .finally(() => gate.end());
  return true;
});
