import type { Stats } from '@/lib/messages';
import { clampThreshold, loadSettings, saveSettings } from '@/lib/settings';

const enabled = document.querySelector<HTMLInputElement>('#enabled')!;
const siteDisabled = document.querySelector<HTMLInputElement>('#site-disabled')!;
const hostLabel = document.querySelector<HTMLElement>('#host')!;
const threshold = document.querySelector<HTMLInputElement>('#threshold')!;
const thresholdValue = document.querySelector<HTMLOutputElement>('#threshold-value')!;
const count = document.querySelector<HTMLElement>('#count')!;

// `?tabId=` lets tests open this page in a normal tab and still target another tab.
async function targetTabId(): Promise<number | undefined> {
  const param = new URLSearchParams(location.search).get('tabId');
  if (param) return Number(param);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

let host: string | undefined;

async function readStats(): Promise<Stats | undefined> {
  const id = await targetTabId();
  if (id === undefined) return undefined;
  try {
    return (await chrome.tabs.sendMessage(id, { type: 'stats' })) as Stats | undefined;
  } catch {
    return undefined;
  }
}

async function refresh(): Promise<void> {
  const stats = await readStats();
  if (!stats) {
    host = undefined;
    hostLabel.textContent = 'this site';
    siteDisabled.disabled = true;
    count.textContent = 'Not available on this page.';
    return;
  }
  host = stats.host;
  hostLabel.textContent = stats.host;
  siteDisabled.disabled = false;
  count.textContent = stats.active
    ? `${stats.marked} ${stats.marked === 1 ? 'block' : 'blocks'} marked on this tab`
    : 'Marking is off on this tab';
}

async function init(): Promise<void> {
  const settings = await loadSettings();
  enabled.checked = settings.enabled;
  threshold.value = String(settings.threshold);
  thresholdValue.textContent = settings.threshold.toFixed(2);
  await refresh();
  siteDisabled.checked = host !== undefined && settings.disabledSites.includes(host);
}

enabled.addEventListener('change', async () => {
  await saveSettings({ enabled: enabled.checked });
  setTimeout(refresh, 150);
});

threshold.addEventListener('input', async () => {
  const value = clampThreshold(Number(threshold.value));
  thresholdValue.textContent = value.toFixed(2);
  await saveSettings({ threshold: value });
  setTimeout(refresh, 150);
});

siteDisabled.addEventListener('change', async () => {
  if (!host) return;
  const { disabledSites } = await loadSettings();
  const next = new Set(disabledSites);
  if (siteDisabled.checked) next.add(host);
  else next.delete(host);
  await saveSettings({ disabledSites: [...next] });
  setTimeout(refresh, 150);
});

void init();
setInterval(refresh, 1000);
