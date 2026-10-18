import type { Stats } from '@/lib/messages';
import { formatThreshold, isSettingsChange, loadSettings, saveSettings, sliderToThreshold, thresholdToSlider } from '@/lib/settings';
import { SLOP_CSS, SLOP_STYLES, createBox, formatPercent, setBoxScore, type SlopStyle } from '@/lib/slop-ui';

const enabled = document.querySelector<HTMLInputElement>('#enabled')!;
const siteDisabled = document.querySelector<HTMLInputElement>('#site-disabled')!;
const hostLabel = document.querySelector<HTMLElement>('#host')!;
const hostNote = document.querySelector<HTMLElement>('#host-note')!;
const threshold = document.querySelector<HTMLInputElement>('#threshold')!;
const thresholdValue = document.querySelector<HTMLOutputElement>('#threshold-value')!;
const count = document.querySelector<HTMLElement>('#count')!;
const status = document.querySelector<HTMLElement>('#status')!;
const stylesEl = document.querySelector<HTMLElement>('#styles')!;
const listEl = document.querySelector<HTMLUListElement>('#list')!;

const SAVE_DELAY_MS = 300;
const SAMPLE = "In today's fast-paced digital landscape, remote work has fundamentally transformed the way teams collaborate and communicate.";
const SAMPLE_SCORE = 0.93;

// Previews use the same CSS and box structure as the overlay on the page.
const sheet = document.createElement('style');
sheet.textContent = SLOP_CSS;
document.head.appendChild(sheet);

for (const style of SLOP_STYLES) {
  const card = document.createElement('label');
  card.className = 'card';
  card.dataset.style = style.id;
  card.innerHTML = `
    <input type="radio" name="style" value="${style.id}" />
    <div class="card-head"><span class="card-name">${style.name}</span><span class="card-blurb">${style.blurb}</span></div>
    <div class="preview" data-style="${style.id}"><p class="sample"></p></div>`;
  const sample = card.querySelector<HTMLElement>('.sample')!;
  sample.textContent = SAMPLE;
  const box = createBox(document);
  setBoxScore(box, style.id, SAMPLE_SCORE);
  card.querySelector('.preview')!.appendChild(box);
  stylesEl.appendChild(card);
}
const radios = [...stylesEl.querySelectorAll<HTMLInputElement>('input[name="style"]')];

// With no side panel API the background opens this page as a popup. A popup has no width of its own, so give it one.
void chrome.runtime
  .getContexts({ contextTypes: ['POPUP'] })
  .then((contexts) => {
    if (contexts.some((c) => c.documentUrl === location.href)) document.documentElement.classList.add('popup');
  })
  .catch(() => undefined);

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
    hostNote.textContent = '';
    siteDisabled.disabled = true;
    count.textContent = 'Not available on this page.';
    listEl.replaceChildren();
    return;
  }
  host = stats.host;
  hostLabel.textContent = stats.host;
  hostNote.textContent = stats.host;
  siteDisabled.disabled = false;
  if (stats.active) {
    count.innerHTML = `<span class="num"></span> ${stats.marked === 1 ? 'block' : 'blocks'} marked on this tab`;
    count.querySelector('.num')!.textContent = String(stats.marked);
  } else {
    count.innerHTML = '<span class="off">Marking is off on this tab</span>';
  }
  renderList(stats.active ? stats.list : []);
}

/** Every marked block with its percent. Where a label could not be drawn without covering text, this is the only place the percent shows. */
function renderList(items: Stats['list']): void {
  listEl.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement('li');
      const pct = document.createElement('span');
      pct.className = 'pct';
      pct.textContent = `${formatPercent(item.score)}%`;
      const txt = document.createElement('span');
      txt.className = 'txt';
      txt.textContent = item.text;
      li.append(pct, txt);
      if (item.label === 'hidden' || item.label === 'toolarge') {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = item.label === 'toolarge' ? 'Page too large to place labels safely' : 'No room for the label on the page';
        li.append(tag);
      }
      return li;
    }),
  );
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

let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** Fills the controls from storage. Skips the slider while the user is still moving it. */
async function render(): Promise<void> {
  const settings = await loadSettings();
  enabled.checked = settings.enabled;
  for (const radio of radios) radio.checked = radio.value === settings.style;
  if (saveTimer === undefined) {
    threshold.value = String(thresholdToSlider(settings.threshold));
    thresholdValue.textContent = formatThreshold(settings.threshold);
  }
  await refreshCount();
  siteDisabled.checked = host !== undefined && settings.disabledSites.includes(host);
}

enabled.addEventListener('change', async () => {
  await save({ enabled: enabled.checked });
  setTimeout(refreshCount, 150);
});

for (const radio of radios) {
  radio.addEventListener('change', async () => {
    if (radio.checked) await save({ style: radio.value as SlopStyle });
  });
}

// The label follows the slider live. The write is debounced so a drag is one storage write, not hundreds
// (chrome.storage.sync allows 120 writes a minute).
async function commitThreshold(): Promise<void> {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  await save({ threshold: sliderToThreshold(Number(threshold.value)) });
  setTimeout(refreshCount, 150);
}

threshold.addEventListener('input', () => {
  thresholdValue.textContent = formatThreshold(sliderToThreshold(Number(threshold.value)));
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

// Changes made elsewhere (another window, another device, the e2e helper) show up here.
chrome.storage.onChanged.addListener((changes, area) => {
  if (isSettingsChange(changes, area)) void render();
});
// The panel stays open while you switch tabs.
chrome.tabs.onActivated.addListener(() => void render());
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.status === 'complete') void render();
});

void render();
setInterval(refreshCount, 1000);
