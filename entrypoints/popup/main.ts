import type { Stats } from '@/lib/messages';
import { clampThreshold, isSettingsChange, loadSettings, saveSettings } from '@/lib/settings';

const enabled = document.querySelector<HTMLInputElement>('#enabled')!;
const siteDisabled = document.querySelector<HTMLInputElement>('#site-disabled')!;
const hostLabel = document.querySelector<HTMLElement>('#host')!;
const threshold = document.querySelector<HTMLInputElement>('#threshold')!;
const thresholdValue = document.querySelector<HTMLOutputElement>('#threshold-value')!;
const count = document.querySelector<HTMLElement>('#count')!;
const status = document.querySelector<HTMLElement>('#status')!;

const SAVE_DELAY_MS = 300;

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

async function refreshCount(): Promise<void> {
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

function showError(error: unknown): void {
  status.textContent = `Could not save the setting: ${error instanceof Error ? error.message : String(error)}`;
}

async function save(patch: Parameters<typeof saveSettings>[0]): Promise<void> {
  try {
    await saveSettings(patch);
    status.textContent = '';
  } catch (error) {
    showError(error);
  }
}

/** Fills the controls from storage. Skips the slider while the user is still moving it. */
async function render(): Promise<void> {
  const settings = await loadSettings();
  enabled.checked = settings.enabled;
  if (saveTimer === undefined) {
    threshold.value = String(settings.threshold);
    thresholdValue.textContent = settings.threshold.toFixed(2);
  }
  await refreshCount();
  siteDisabled.checked = host !== undefined && settings.disabledSites.includes(host);
}

enabled.addEventListener('change', async () => {
  await save({ enabled: enabled.checked });
  setTimeout(refreshCount, 150);
});

// The label follows the slider live. The write is debounced so a drag is one storage write, not hundreds
// (chrome.storage.sync allows 120 writes a minute).
let saveTimer: ReturnType<typeof setTimeout> | undefined;

async function commitThreshold(): Promise<void> {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  await save({ threshold: clampThreshold(Number(threshold.value)) });
  setTimeout(refreshCount, 150);
}

threshold.addEventListener('input', () => {
  thresholdValue.textContent = clampThreshold(Number(threshold.value)).toFixed(2);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void commitThreshold(), SAVE_DELAY_MS);
});
threshold.addEventListener('change', () => void commitThreshold());

siteDisabled.addEventListener('change', async () => {
  if (!host) return;
  const { disabledSites } = await loadSettings();
  const next = new Set(disabledSites);
  if (siteDisabled.checked) next.add(host);
  else next.delete(host);
  await save({ disabledSites: [...next] });
  setTimeout(refreshCount, 150);
});

// Changes made elsewhere (another popup, another device, the e2e helper) show up here.
chrome.storage.onChanged.addListener((changes, area) => {
  if (isSettingsChange(changes, area)) void render();
});

void render();
setInterval(refreshCount, 1000);
