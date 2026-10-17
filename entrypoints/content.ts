import { mark } from '@/lib/perf';
import { Marker } from '@/lib/marker';
import type { Stats, StatsRequest } from '@/lib/messages';
import { DEFAULT_SETTINGS, isActiveOn, loadSettings, type Settings } from '@/lib/settings';

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  async main() {
    mark('content-start');
    if (!document.body || !('highlights' in CSS)) return;
    const host = location.hostname;
    let settings = await loadSettings();
    const marker = new Marker(settings.threshold);

    const apply = (next: Settings) => {
      settings = next;
      marker.setThreshold(settings.threshold);
      if (isActiveOn(settings, host)) marker.start();
      else marker.stop();
    };
    apply(settings);

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      if (!Object.keys(DEFAULT_SETTINGS).some((key) => key in changes)) return;
      void loadSettings().then(apply);
    });

    chrome.runtime.onMessage.addListener((message: Partial<StatsRequest>, _sender, sendResponse) => {
      if (message.type !== 'stats') return false;
      const stats: Stats = marker.stats(host, message.detail);
      sendResponse(stats);
      return false;
    });
  },
});
