import { mark } from '@/lib/perf';
import type {
  OffscreenScoreRequest,
  OffscreenScoreResponse,
  ScoreRequest,
  ScoreResponse,
} from '@/lib/messages';

const OFFSCREEN_PATH = 'offscreen.html';
const CACHE_PREFIX = 's:';

let creating: Promise<void> | null = null;

async function ensureOffscreen(): Promise<void> {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length > 0) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['WORKERS'],
      justification: 'Run the local AI-likeness detector (ONNX, WASM) off the page.',
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}

async function scoreInOffscreen(texts: string[]): Promise<number[]> {
  const request: OffscreenScoreRequest = { target: 'offscreen', type: 'score', texts };
  for (let attempt = 0; ; attempt++) {
    try {
      await ensureOffscreen();
      mark('bg-offscreen-ready');
      const response = (await chrome.runtime.sendMessage(request)) as OffscreenScoreResponse | undefined;
      if (!response) throw new Error('no response from offscreen document');
      return response.scores;
    } catch (error) {
      // The document may have closed itself between the check and the send.
      if (attempt >= 1) throw error;
    }
  }
}

async function handleScore({ items }: ScoreRequest): Promise<ScoreResponse> {
  mark('bg-score-request');
  const scores: Record<string, number> = {};
  const keys = items.map((item) => CACHE_PREFIX + item.hash);
  const cached = await chrome.storage.session.get(keys);
  const misses = items.filter((item) => {
    const hit = cached[CACHE_PREFIX + item.hash];
    if (typeof hit === 'number') {
      scores[item.hash] = hit;
      return false;
    }
    return true;
  });
  if (misses.length > 0) {
    const fresh = await scoreInOffscreen(misses.map((item) => item.text));
    const toStore: Record<string, number> = {};
    misses.forEach((item, index) => {
      const score = fresh[index];
      if (score === undefined) return;
      scores[item.hash] = score;
      toStore[CACHE_PREFIX + item.hash] = score;
    });
    await chrome.storage.session.set(toStore);
  }
  return { scores };
}

async function closeOffscreen(): Promise<void> {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length > 0) await chrome.offscreen.closeDocument();
}

export default defineBackground(() => {
  void chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });
  chrome.runtime.onMessage.addListener((message: { type?: string; target?: string }, _sender, sendResponse) => {
    if (message.target === 'offscreen') return false;
    switch (message.type) {
      case 'score':
        handleScore(message as ScoreRequest).then(sendResponse, (error: unknown) => {
          console.warn('AI Text Marker: scoring failed', error);
          sendResponse({ error: String(error) });
        });
        return true;
      case 'offscreen-idle':
        void closeOffscreen();
        return false;
      case 'perf':
        void chrome.storage.session.set((message as { value: Record<string, number> }).value);
        return false;
      case 'clear-cache':
        chrome.storage.session.clear().then(() => sendResponse({ ok: true }));
        return true;
      default:
        return false;
    }
  });
});
