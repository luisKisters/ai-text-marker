import { mark } from '@/lib/perf';
import { OffscreenHost } from '@/lib/offscreen-host';
import { setupToolbarPanel, type PanelApi } from '@/lib/panel';
import type { ScoreRequest, ScoreResponse } from '@/lib/messages';
import { needsThresholdReset } from '@/lib/settings';

const OFFSCREEN_PATH = 'offscreen.html';
const CACHE_PREFIX = 's:';

const host = new OffscreenHost({
  hasDocument: async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0,
  createDocument: () =>
    chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['WORKERS'],
      justification: 'Run the local AI-likeness detector (ONNX, WASM) off the page.',
    }),
  closeDocument: () => chrome.offscreen.closeDocument(),
  send: <T>(message: unknown) => chrome.runtime.sendMessage(message) as Promise<T | undefined>,
});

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
    mark('bg-offscreen-request');
    const fresh = await host.score(misses.map((item) => item.text));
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

export default defineBackground(() => {
  // A threshold saved for the previous detector would hide every mark: reset it, and drop scores cached from that model.
  chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
    if (reason !== 'update' || !needsThresholdReset(previousVersion)) return;
    void chrome.storage.sync.remove('threshold');
    void chrome.storage.session.clear();
  });
  // The toolbar icon opens the side panel, or a popup with the same page where there is no side panel (Arc).
  void setupToolbarPanel({ sidePanel: (chrome as { sidePanel?: PanelApi['sidePanel'] }).sidePanel, action: chrome.action });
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
        void host.closeIfIdle();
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
