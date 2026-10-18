import { mark } from '@/lib/perf';
import { Marker } from '@/lib/marker';
import type { Stats, StatsRequest, TestHookRequest } from '@/lib/messages';
import { isActiveOn, isSettingsChange, loadSettings, type Settings } from '@/lib/settings';

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  async main() {
    mark('content-start');
    if (!document.body || !('highlights' in CSS)) return;
    const host = location.hostname;
    let settings = await loadSettings();
    const marker = new Marker(settings.threshold, settings.style);

    const apply = (next: Settings) => {
      settings = next;
      marker.setThreshold(settings.threshold);
      marker.setStyle(settings.style);
      if (isActiveOn(settings, host)) marker.start();
      else marker.stop();
    };
    apply(settings);

    chrome.storage.onChanged.addListener((changes, area) => {
      if (isSettingsChange(changes, area)) void loadSettings().then(apply);
    });

    chrome.runtime.onMessage.addListener((message: Partial<StatsRequest> & Partial<TestHookRequest>, _sender, sendResponse) => {
      if (message.type === 'test-hook') {
        if (message.shadowApiMissing !== undefined) marker.setShadowApiMissing(message.shadowApiMissing);
        sendResponse({ ok: true });
        return false;
      }
      if (message.type !== 'stats') return false;
      const stats: Stats = marker.stats(host, message.detail, message.resetPerf);
      sendResponse(stats);
      return false;
    });
  },
});
