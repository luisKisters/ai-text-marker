import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Stats } from '../lib/messages';
import type { BoxInfo } from '../lib/overlay';
import { DEFAULT_SETTINGS, formatThreshold, sliderToThreshold, thresholdToSlider } from '../lib/settings';
import { formatPercent } from '../lib/slop-ui';
import { allRequests, externalRequests, isLocalUrl } from './netlog';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '..', '.output', 'chrome-mv3');
const fixtures = join(here, 'fixtures');
const artifacts = join(here, 'artifacts');
// Headless by default so the test never takes over the screen. E2E_HEADED=1 shows the window.
const headed = process.env.E2E_HEADED === '1';

let server: Server;
let origin = '';
let context: BrowserContext;
let extensionId = '';
let helper: Page;
let netlogPath = '';
const requestedUrls: string[] = [];
const timings: Record<string, number> = {};
const scoreReport: Record<string, number | undefined> = {};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(join(dist, 'manifest.json')), `run "pnpm build" first: ${dist} is missing`).toBe(true);
  mkdirSync(artifacts, { recursive: true });

  server = createServer((req, res) => {
    const name = (req.url ?? '/').split('?')[0]!.replace(/^\/+/, '');
    const file = join(fixtures, name);
    if (!file.startsWith(fixtures) || !existsSync(file) || extname(file) !== '.html') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(file));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  origin = `http://localhost:${typeof address === 'object' && address ? address.port : 0}`;

  const userDataDir = mkdtempSync(join(tmpdir(), 'aitm-e2e-'));
  netlogPath = join(userDataDir, 'netlog.json');
  context = await chromium.launchPersistentContext(userDataDir, {
    // channel 'chromium' + headless uses Chromium's new headless mode, which supports extensions. No window opens.
    ...(headed ? { headless: false } : { headless: true, channel: 'chromium' }),
    viewport: { width: 1100, height: 2200 },
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      `--log-net-log=${netlogPath}`,
    ],
  });
  context.on('request', (request) => requestedUrls.push(request.url()));

  let worker = context.serviceWorkers()[0];
  worker ??= await context.waitForEvent('serviceworker');
  extensionId = new URL(worker.url()).host;
  helper = await context.newPage();
  await helper.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=0`);
});

test.afterAll(async () => {
  await context?.close();
  server?.close();
});

test.afterEach(async () => {
  // Reset settings so tests do not leak state.
  if (!helper.isClosed()) {
    await helper.evaluate(async () => {
      await chrome.storage.sync.clear();
      await chrome.storage.local.clear();
    });
  }
});

/** Headed Chromium on a virtual display sometimes refuses a screenshot of a background tab, so bring it forward and retry. */
async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.bringToFront();
      await page.screenshot({ path: join(artifacts, name), fullPage });
      return;
    } catch (error) {
      if (attempt >= 3) throw error;
      await page.waitForTimeout(500);
    }
  }
}

async function openFixture(name: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${origin}/${name}`, { waitUntil: 'commit' });
  return page;
}

// The extension has no "tabs" permission, so tab URLs are hidden. Ask each tab's content script for its href.
const tabIds = new WeakMap<Page, number>();
/** Tab id of the page, or undefined while its content script is not running yet. */
async function findTabId(page: Page): Promise<number | undefined> {
  const cached = tabIds.get(page);
  if (cached !== undefined) return cached;
  const url = page.url();
  const id = await helper.evaluate(async (target) => {
    for (const tab of await chrome.tabs.query({})) {
      if (tab.id === undefined) continue;
      try {
        const stats = (await chrome.tabs.sendMessage(tab.id, { type: 'stats' })) as { href: string } | undefined;
        if (stats?.href === target) return tab.id;
      } catch {
        // no content script in this tab
      }
    }
    return -1;
  }, url);
  if (id < 0) return undefined;
  tabIds.set(page, id);
  return id;
}

async function tabIdOf(page: Page): Promise<number> {
  await expect.poll(() => findTabId(page), { timeout: 30_000, intervals: [50, 100, 200] }).toBeDefined();
  return (await findTabId(page))!;
}

async function getStats(page: Page, detail = false): Promise<Stats | undefined> {
  const id = await findTabId(page);
  if (id === undefined) return undefined;
  return helper.evaluate(
    async ({ id, detail }) => {
      try {
        return (await chrome.tabs.sendMessage(id, { type: 'stats', detail })) as Stats;
      } catch {
        return undefined;
      }
    },
    { id, detail },
  );
}

/** Boxes drawn on the page. The overlay is a closed shadow root, so the content script reports them. */
async function boxes(page: Page): Promise<BoxInfo[]> {
  return (await getStats(page, true))?.marks ?? [];
}

async function markedCount(page: Page): Promise<number> {
  return (await boxes(page)).length;
}

/** Ids of the elements that have a box, sorted. */
async function markedIds(page: Page): Promise<string[]> {
  return (await boxes(page)).map((b) => b.id).sort();
}

/** For each `p[data-kind]`: does it have a box? */
async function markedByKind(page: Page): Promise<{ id: string; kind: string; marked: boolean }[]> {
  const ids = new Set(await markedIds(page));
  const paragraphs = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('p[data-kind]')].map((p) => ({ id: p.id, kind: p.dataset.kind ?? '' })));
  return paragraphs.map((p) => ({ ...p, marked: ids.has(p.id) }));
}

async function waitSettled(page: Page, minScored = 1): Promise<Stats> {
  let last: Stats | undefined;
  await expect
    .poll(
      async () => {
        last = await getStats(page);
        return Boolean(last && last.scored >= minScored && last.pending === 0);
      },
      { timeout: 30_000, intervals: [100, 200, 300] },
    )
    .toBe(true);
  return last!;
}

async function scoresOf(page: Page): Promise<void> {
  const stats = await getStats(page, true);
  const marks = await markedByKind(page);
  const lines: string[] = [];
  for (const mark of marks) {
    const text = await page.locator(`#${mark.id}`).innerText();
    const detail = stats?.details?.find((d) => text.replace(/\s+/g, ' ').startsWith(d.text));
    scoreReport[mark.id] = detail?.score;
    lines.push(`  ${mark.id} (${mark.kind}) score=${detail?.score?.toFixed(3)} marked=${mark.marked}`);
  }
  console.log(`AI-likeness scores:\n${lines.join('\n')}`);
}

/** Reads the perf marks of the last page load, in ms after `t0`. */
async function timeline(t0: number): Promise<Record<string, number>> {
  const perf = await helper.evaluate(() => chrome.storage.session.get(null));
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(perf)) if (k.startsWith('perf:')) out[k.slice(5)] = (v as number) - t0;
  return out;
}

async function scanTimes(page: Page, t0: number): Promise<{ firstMarks: number; scanned: number; line: string }> {
  await expect.poll(async () => (await markedCount(page)) >= 3, { timeout: 30_000, intervals: [25, 50, 100] }).toBe(true);
  await waitSettled(page, 6);
  let t = await timeline(t0);
  // The marks are written to storage asynchronously: wait for both.
  await expect.poll(async () => 'content-first-render' in (t = await timeline(t0)) && 'content-scan-complete' in t).toBe(true);
  const line = Object.entries(t).sort((a, b) => a[1] - b[1]).map(([k, v]) => `${k}=${v}`).join(' ');
  return { firstMarks: t['content-first-render']!, scanned: t['content-scan-complete']!, line };
}

test('1. cold scan of mixed.html boxes AI paragraphs and not human ones', async () => {
  const page = await context.newPage();
  const t0 = Date.now();
  await page.goto(`${origin}/mixed.html`, { waitUntil: 'commit' });
  const cold = await scanTimes(page, t0);
  timings.cold = cold.firstMarks;
  timings.coldFull = cold.scanned;
  console.log(`cold timeline (ms after navigation start): ${cold.line}`);
  await scoresOf(page);
  const marks = await markedByKind(page);
  expect(marks).toHaveLength(6);
  for (const mark of marks) {
    expect(mark.marked, `${mark.id} (${mark.kind})`).toBe(mark.kind === 'ai');
  }
  // The short paragraph is not scored: only the six long paragraphs are tracked.
  const stats = await getStats(page);
  expect(stats?.blocks).toBe(6);
  await shot(page, 'mixed-marked.png', true);
  await page.close();
});

test('2. warm scans are fast', async () => {
  // Warm scan: the offscreen model is loaded and scores come from the session cache.
  const a = await context.newPage();
  let t0 = Date.now();
  await a.goto(`${origin}/mixed.html`, { waitUntil: 'commit' });
  timings.warmCached = (await scanTimes(a, t0)).scanned;
  await a.close();

  // Warm 2: model is loaded, but the session cache is empty, so the model runs again.
  await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'clear-cache' }));
  const b = await context.newPage();
  t0 = Date.now();
  await b.goto(`${origin}/mixed.html`, { waitUntil: 'commit' });
  timings.warmUncached = (await scanTimes(b, t0)).scanned;
  await b.close();

  console.log(
    `timings: cold(first box drawn)=${timings.cold}ms cold(all 6 paragraphs scored)=${timings.coldFull}ms warm(cached)=${timings.warmCached}ms warm(model loaded, uncached)=${timings.warmUncached}ms`,
  );
  expect(timings.cold, 'cold scan, first box < 5000 ms').toBeLessThan(5000);
  expect(timings.coldFull, 'cold scan, every paragraph scored < 5000 ms').toBeLessThan(5000);
  expect(timings.warmCached, 'warm scan (cached) < 1000 ms').toBeLessThan(1000);
  // Extra data point, not part of the plan: every paragraph goes through the model again on one WASM thread.
  // Only a hang check; the plan's warm budget applies to the cached scan above.
  expect(timings.warmUncached, 'warm scan (uncached) did not hang').toBeLessThan(15_000);
});

test('3. long.html scores only visible blocks, more after scroll', async () => {
  const page = await openFixture('long.html');
  await page.waitForLoadState('load');
  const visible = await page.evaluate(() => {
    const height = window.innerHeight;
    return [...document.querySelectorAll('p')].filter((p) => {
      const r = p.getBoundingClientRect();
      return r.bottom > 0 && r.top < height;
    }).length;
  });
  const before = await waitSettled(page);
  console.log(`long.html: visible=${visible} scored-before-scroll=${before.scored} tracked=${before.blocks}`);
  expect(before.blocks).toBe(200);
  expect(before.scored).toBeGreaterThan(0);
  expect(before.scored).toBeLessThanOrEqual(visible * 2);
  await shot(page, 'long-before-scroll.png');

  await page.evaluate(() => window.scrollBy(0, 4000));
  await expect.poll(async () => (await getStats(page))?.scored ?? 0, { timeout: 30_000 }).toBeGreaterThan(before.scored);
  const after = await waitSettled(page);
  console.log(`long.html: scored-after-scroll=${after.scored}`);
  expect(after.scored).toBeLessThan(200);
  await shot(page, 'long-after-scroll.png');
  await page.close();
});

test('4. dynamic.html scores a paragraph added after 2 s', async () => {
  const page = await openFixture('dynamic.html');
  await page.locator('#late').waitFor({ state: 'attached', timeout: 10_000 });
  await expect
    .poll(async () => (await markedByKind(page)).find((m) => m.id === 'late')?.marked, { timeout: 15_000 })
    .toBe(true);
  const marks = await markedByKind(page);
  expect(marks.find((m) => m.id === 'static')?.marked).toBe(false);
  await scoresOf(page);
  await shot(page, 'dynamic-highlighted.png');
  await page.close();
});

test('5. side panel threshold removes and restores boxes', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${await tabIdOf(page)}`);
  await expect(panel.locator('#count')).toContainText('3 blocks marked');
  await expect(panel.locator('#threshold-value')).toHaveText(formatThreshold(THRESHOLD));
  await shot(panel, 'sidepanel-default.png', true);

  // The top of the slider (0.99999) is above every score: no box.
  await panel.locator('#threshold').evaluate((el: HTMLInputElement) => {
    el.value = el.max;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(panel.locator('#threshold-value')).toHaveText('0.99999');
  await expect.poll(() => markedCount(page)).toBe(0);
  await expect(panel.locator('#count')).toContainText('0 blocks marked');
  await shot(page, 'mixed-threshold-max.png', true);

  await panel.locator('#threshold').evaluate((el: HTMLInputElement) => {
    el.value = el.min;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(panel.locator('#threshold-value')).toHaveText('0.50');
  await expect.poll(() => markedCount(page)).toBeGreaterThanOrEqual(3);
  await shot(page, 'mixed-threshold-0.5.png', true);
  await panel.close();
  await page.close();
});

test('6. "disable on this site" removes all boxes', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${await tabIdOf(page)}`);
  await panel.locator('#site-disabled').check();
  await expect.poll(() => markedCount(page)).toBe(0);
  await expect(panel.locator('#count')).toContainText('off');
  await panel.locator('#site-disabled').uncheck();
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);

  // Global switch.
  await panel.locator('#enabled').uncheck();
  await expect.poll(() => markedCount(page)).toBe(0);
  await panel.close();
  await page.close();
});

const samples = (name: 'calibration' | 'validation') =>
  JSON.parse(readFileSync(join(here, '..', 'eval', `${name}.json`), 'utf8')) as { id: string; text: string }[];
const calibrationText = (id: string): string => samples('calibration').find((s) => s.id === id)!.text;

/** Score of a calibration sample from `pnpm eval` (Node). The browser differs in the third decimal. */
const evalScore = (id: string): number => {
  const results = JSON.parse(readFileSync(join(here, '..', 'eval', 'results.json'), 'utf8')) as {
    calibration: { samples: { id: string; score: number }[] };
  };
  return results.calibration.samples.find((s) => s.id === id)!.score;
};

const THRESHOLD = DEFAULT_SETTINGS.threshold;
const fixtureMap = JSON.parse(readFileSync(join(fixtures, 'manifest.json'), 'utf8')) as Record<string, Record<string, string>>;
const logit = (p: number) => Math.log(p / (1 - p));
/** Sets the side panel slider the way a user drag does: input events on the logit axis. */
async function setSlider(panel: Page, threshold: number): Promise<void> {
  await panel.locator('#threshold').evaluate((el: HTMLInputElement, x) => {
    el.value = String(x);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, thresholdToSlider(threshold));
}
const text = (page: Page, id: string): Promise<string> => page.evaluate((i) => document.getElementById(i)!.innerText.trim(), id);
const prefixOf = async (page: Page, id: string): Promise<string> => (await text(page, id)).replace(/\s+/g, ' ').slice(0, 40);
// MAGE continuations can share their opening words, so a block is identified by its prefix and, when given, its word count.
const detail = async (page: Page, prefix: string, words?: number) =>
  (await getStats(page, true))!.details!.find((d) => d.text.startsWith(prefix) && (words === undefined || d.words === words));
const wordsOf = async (page: Page, id: string): Promise<number> => (await text(page, id)).split(/\s+/).length;
/** Paragraphs of mutations.html that are visible and marked at load (m3 starts hidden). */
const INITIAL = ['m1', 'm2', 'm4', 'm5', 'm6', 'm7'];
const without = (ids: string[], ...drop: string[]) => ids.filter((id) => !drop.includes(id));

test('7. removed or replaced text loses its box and record', async () => {
  const page = await openFixture('mutations.html');
  await expect.poll(() => markedIds(page), { timeout: 30_000 }).toEqual(INITIAL);
  const before = (await getStats(page))!;
  const m2Prefix = await prefixOf(page, 'm2');
  const m2Words = await wordsOf(page, 'm2');

  // Text is cut to a short sentence: record and box go away.
  await page.evaluate(() => {
    document.getElementById('m1')!.textContent = 'Short now.';
  });
  await expect.poll(() => markedIds(page), { timeout: 10_000 }).toEqual(without(INITIAL, 'm1'));
  await expect.poll(async () => (await getStats(page))!.blocks).toBe(before.blocks - 1);
  await expect.poll(async () => (await getStats(page))!.marked).toBe(before.marked - 1);

  // A removed element goes too.
  await page.evaluate(() => document.getElementById('m5')!.remove());
  await expect.poll(() => markedIds(page), { timeout: 10_000 }).toEqual(without(INITIAL, 'm1', 'm5'));
  await expect.poll(async () => (await getStats(page))!.blocks).toBe(before.blocks - 2);

  // New long text gets a new score; the old score is not kept.
  const literary = calibrationText('melville_moby_dick');
  await page.evaluate((replacement) => {
    document.getElementById('m2')!.textContent = replacement;
  }, literary);
  await expect.poll(() => markedIds(page), { timeout: 15_000 }).toEqual(without(INITIAL, 'm1', 'm5', 'm2'));
  await expect
    .poll(async () => (await detail(page, 'Call me Ishmael'))?.score, { timeout: 15_000 })
    .toBeLessThan(THRESHOLD);
  expect(await detail(page, m2Prefix, m2Words)).toBeUndefined();
  await page.close();
});

test('8. a whitespace-only edit keeps the mark and the score', async () => {
  const page = await openFixture('mutations.html');
  await expect.poll(() => markedIds(page), { timeout: 30_000 }).toEqual(INITIAL);
  const before = (await getStats(page))!;

  await page.evaluate(() => {
    const node = document.getElementById('m2')!.firstChild as Text;
    node.data += ' ';
  });
  await page.waitForTimeout(1200);
  expect(await markedIds(page)).toEqual(INITIAL);

  await page.evaluate(() => {
    const node = document.getElementById('m2')!.firstChild as Text;
    const same = node.data;
    node.data = same; // replaces all data, which collapses live ranges
  });
  await page.waitForTimeout(1200);
  expect(await markedIds(page)).toEqual(INITIAL);

  const after = (await getStats(page))!;
  expect(after.marked).toBe(before.marked);
  expect(after.blocks).toBe(before.blocks);
  expect(after.scored, 'the cached score is reused, nothing is scored again').toBe(before.scored);
  await page.close();
});

test('9. a hidden block is scored once it becomes visible', async () => {
  const page = await openFixture('mutations.html');
  await expect.poll(() => markedIds(page), { timeout: 30_000 }).toEqual(INITIAL);
  const m3Prefix = await page.evaluate(() => document.getElementById('m3')!.textContent!.replace(/\s+/g, ' ').trim().slice(0, 40));
  expect(await detail(page, m3Prefix)).toBeUndefined();

  await page.evaluate(() => document.getElementById('m3')!.classList.add('show'));
  await expect.poll(() => markedIds(page), { timeout: 15_000 }).toEqual([...INITIAL, 'm3'].sort());

  // And it can be hidden again.
  await page.evaluate(() => document.getElementById('m3')!.classList.remove('show'));
  await expect.poll(() => markedIds(page), { timeout: 10_000 }).toEqual(INITIAL);
  await page.close();
});

test('10. hidden inline text never reaches the model', async () => {
  const page = await openFixture('mutations.html');
  await expect.poll(() => markedIds(page), { timeout: 30_000 }).toContain('m4');
  await waitSettled(page, INITIAL.length);
  const hiddenPrefix = calibrationText('melville_moby_dick').slice(0, 15);
  const visible = await prefixOf(page, 'm4');
  expect(await detail(page, hiddenPrefix)).toBeUndefined();
  const m4 = (await detail(page, visible))!;
  const visibleWords = (await text(page, 'm4')).split(/\s+/).length;
  expect(m4.words).toBe(visibleWords);
  // Same text as the corpus sample, so the same score (Node and WASM differ by a few hundredths of a logit).
  expect(Math.abs(logit(m4.score!) - logit(evalScore(fixtureMap.mutations!.m4!)))).toBeLessThan(0.5);

  // Un-hiding the span changes the paragraph text, so it is scored again as a different text.
  await page.evaluate(() => {
    document.getElementById('hidden-span')!.style.display = 'inline';
  });
  await expect.poll(async () => (await detail(page, hiddenPrefix))?.words, { timeout: 15_000 }).toBeGreaterThan(m4.words);
  await page.close();
});

test('11. hiding an inline span inside a scored paragraph reconciles the paragraph', async () => {
  const page = await openFixture('mutations.html');
  await expect.poll(() => markedIds(page), { timeout: 30_000 }).toEqual(INITIAL);
  await waitSettled(page, INITIAL.length);
  const before = (await getStats(page))!;

  // m6: the span holds nearly all the words. Hidden, 30 visible words remain, below the 40-word minimum.
  const m6Prefix = await prefixOf(page, 'm6');
  const m6Words = await wordsOf(page, 'm6');
  expect(m6Words).toBeGreaterThan(60);
  expect((await detail(page, m6Prefix, m6Words))!.score).toBeGreaterThanOrEqual(THRESHOLD);
  await page.evaluate(() => {
    document.getElementById('inline-6')!.style.display = 'none';
  });
  await expect.poll(() => markedIds(page), { timeout: 10_000 }).toEqual(without(INITIAL, 'm6'));
  expect(await detail(page, m6Prefix, m6Words)).toBeUndefined();
  await expect.poll(async () => (await getStats(page))!.blocks).toBe(before.blocks - 1);

  // m7: a short span. The paragraph stays eligible but its text changed, so it is scored again.
  const m7Prefix = await prefixOf(page, 'm7');
  const m7Words = await wordsOf(page, 'm7');
  expect(await detail(page, m7Prefix, m7Words)).toBeDefined();
  await page.evaluate(() => {
    document.getElementById('inline-7')!.style.display = 'none';
  });
  const m7Visible = await wordsOf(page, 'm7');
  expect(m7Visible).toBe(m7Words - 12);
  await expect.poll(async () => (await detail(page, m7Prefix, m7Visible))?.words, { timeout: 15_000 }).toBe(m7Visible);
  expect(await detail(page, m7Prefix, m7Words)).toBeUndefined();
  expect((await detail(page, m7Prefix, m7Visible))!.score).toBeDefined();

  // Showing the span again restores the full text of m6.
  await page.evaluate(() => {
    document.getElementById('inline-6')!.style.display = '';
  });
  await expect.poll(async () => (await detail(page, m6Prefix, m6Words))?.words, { timeout: 15_000 }).toBe(m6Words);
  await page.close();
});

test('12. a page that mutates every 100 ms does not starve processing', async () => {
  const page = await openFixture('busy.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  await waitSettled(page, 1);

  const t0 = Date.now();
  await page.evaluate(() => (window as unknown as { addParagraph: () => void }).addParagraph());
  // Max wait for the change is 2 s, then scoring takes about 1 s. Anything near 10 s means the debounce starved.
  await expect.poll(async () => (await markedByKind(page)).find((m) => m.id === 'added')?.marked, { timeout: 15_000 }).toBe(true);
  const elapsed = Date.now() - t0;
  console.log(`busy page: paragraph added under a 100 ms animation was marked after ${elapsed} ms`);
  expect(elapsed).toBeLessThan(5000);
  await page.close();
});

test('13. side panel: debounced writes, live updates, hostnames stay local', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${await tabIdOf(page)}`);
  await expect(panel.locator('#threshold-value')).toHaveText(formatThreshold(THRESHOLD));

  // Count writes to the threshold in synced storage.
  await helper.evaluate(() => {
    (window as unknown as { writes: number }).writes = 0;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.threshold) (window as unknown as { writes: number }).writes++;
    });
  });
  const writes = () => helper.evaluate(() => (window as unknown as { writes: number }).writes);

  // A drag is a burst of input events: the label follows live, storage gets one write with the final value.
  const finalSlider = 29 * 0.05;
  await panel.locator('#threshold').evaluate((el: HTMLInputElement) => {
    for (let i = 0; i < 30; i++) {
      el.value = String(i * 0.05);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  const finalThreshold = sliderToThreshold(finalSlider);
  await expect(panel.locator('#threshold-value')).toHaveText(formatThreshold(finalThreshold));
  await expect.poll(() => helper.evaluate(() => chrome.storage.sync.get('threshold').then((s) => s.threshold))).toBe(finalThreshold);
  await panel.waitForTimeout(800);
  expect(await writes()).toBe(1);

  // Changes made elsewhere update the open panel.
  await helper.evaluate(() => chrome.storage.sync.set({ threshold: 0.6, enabled: false }));
  await expect(panel.locator('#threshold-value')).toHaveText('0.60');
  await expect.poll(async () => Math.abs(Number(await panel.locator('#threshold').inputValue()) - thresholdToSlider(0.6))).toBeLessThan(0.05);
  await expect(panel.locator('#enabled')).not.toBeChecked();
  await helper.evaluate(() => chrome.storage.sync.set({ enabled: true }));
  await expect(panel.locator('#enabled')).toBeChecked();

  // Hostnames go to local storage, never to sync.
  await panel.locator('#site-disabled').check();
  await expect.poll(() => helper.evaluate(() => chrome.storage.local.get('disabledSites').then((s) => s.disabledSites))).toEqual(['localhost']);
  expect(await helper.evaluate(() => chrome.storage.sync.get(null))).not.toHaveProperty('disabledSites');
  await helper.evaluate(() => chrome.storage.local.set({ disabledSites: [] }));
  await expect(panel.locator('#site-disabled')).not.toBeChecked();

  // A failed write is reported, not swallowed.
  await panel.evaluate(() => {
    chrome.storage.sync.set = () => Promise.reject(new Error('QUOTA_BYTES_PER_ITEM exceeded'));
  });
  await setSlider(panel, 0.9);
  await expect(panel.locator('#status')).toContainText('Could not save');
  await panel.close();
  await page.close();
});

type StyleId = 'outline' | 'slime' | 'reticle';
const STYLES: StyleId[] = ['outline', 'slime', 'reticle'];
const EXPECTED_LABEL = (style: StyleId, score: number) => `SLOP${style === 'slime' ? ' ·' : ''} ${formatPercent(score)}%`;

/** id -> score for every tracked paragraph with a data-kind. */
async function scoreById(page: Page): Promise<Record<string, number>> {
  const stats = (await getStats(page, true))!;
  const paragraphs = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('p[data-kind]')].map((p) => ({ id: p.id, text: p.innerText.replace(/\s+/g, ' ').trim() })),
  );
  const out: Record<string, number> = {};
  for (const p of paragraphs) {
    const d = stats.details!.find((x) => p.text.startsWith(x.text) && x.words === p.text.split(' ').length);
    if (d?.score !== undefined) out[p.id] = d.score;
  }
  return out;
}

async function textRect(page: Page, id: string) {
  return page.evaluate((i) => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById(i)!);
    const r = range.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }, id);
}

/** Line rects of every text node on the page, with the id of the paragraph it belongs to ('' outside paragraphs). */
async function allTextRects(page: Page) {
  return page.evaluate(() => {
    const out: { owner: string; left: number; top: number; right: number; bottom: number }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const owner = node.parentElement?.closest('p[id]')?.id ?? '';
      for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) out.push({ owner, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    }
    return out;
  });
}

const intersects = (a: { x: number; y: number; width: number; height: number }, b: { left: number; top: number; right: number; bottom: number }) =>
  a.x < b.right && a.x + a.width > b.left && a.y < b.bottom && a.y + a.height > b.top;

async function openPanel(page: Page): Promise<Page> {
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${await tabIdOf(page)}`);
  return panel;
}

STYLES.forEach((style, index) => {
  test(`${14 + index}. style ${style}: box and label render with the right percent`, async () => {
    const page = await openFixture('mixed.html');
    await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBe(3);
    const panel = await openPanel(page);
    await panel.locator(`.card[data-style="${style}"]`).click();
    await expect(panel.locator(`input[value="${style}"]`)).toBeChecked();
    await expect.poll(async () => (await boxes(page))[0]?.style, { timeout: 10_000 }).toBe(style);

    const marks = await boxes(page);
    expect(marks.map((m) => m.id).sort()).toEqual(['a1', 'a2', 'a3']);
    const scores = await scoreById(page);
    const texts = await allTextRects(page);
    for (const mark of marks) {
      const score = scores[mark.id]!;
      // The label shows SLOP and the score as a percent.
      expect(mark.label, mark.id).toBe(EXPECTED_LABEL(style, score));
      expect(mark.label).toMatch(/^SLOP( ·)? \d{2}(\.\d)?%$/);

      // The box surrounds the whole block (union of its line rects) with a little room, and does not wander off.
      const text = await textRect(page, mark.id);
      const box = mark.rect;
      expect(box.x, `${mark.id} left`).toBeLessThanOrEqual(text.left);
      expect(box.x + box.width, `${mark.id} right`).toBeGreaterThanOrEqual(text.right);
      expect(box.y, `${mark.id} top`).toBeLessThanOrEqual(text.top);
      expect(box.y + box.height, `${mark.id} bottom`).toBeGreaterThanOrEqual(text.bottom);
      expect(text.left - box.x).toBeLessThan(24);
      expect(text.top - box.y).toBeLessThan(24);
      expect(box.y + box.height - text.bottom).toBeLessThan(40);

      // The label is INSIDE the box, in its bottom-right corner, always visible.
      const label = mark.labelRect;
      expect(label.x, `${mark.id} label inside left`).toBeGreaterThanOrEqual(box.x - 1);
      expect(label.x + label.width, `${mark.id} label inside right`).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(label.y, `${mark.id} label inside top`).toBeGreaterThanOrEqual(box.y - 1);
      expect(label.y + label.height, `${mark.id} label inside bottom`).toBeLessThanOrEqual(box.y + box.height + 1);
      expect(mark.pos, `${mark.id} label is at the bottom`).toBe('bottom');
      expect(label.x + label.width).toBeGreaterThanOrEqual(box.x + box.width - 16);
      expect(label.y + label.height).toBeGreaterThanOrEqual(box.y + box.height - 12);

      // The label does not intersect any text rect: not the block's own last line, not the text of other blocks.
      for (const rect of texts) {
        expect(intersects(label, rect), `${mark.id} label covers text of '${rect.owner || 'page'}'`).toBe(false);
      }

      expect(mark.pointerEvents).toBe('none');
      if (style === 'outline') {
        expect(mark.ring).toBe('rgb(139, 92, 246) 0px 0px 0px 1.5px inset');
        expect(mark.background).toBe('rgba(0, 0, 0, 0)');
        expect(mark.cornersVisible || mark.gaugeVisible).toBe(false);
      } else if (style === 'slime') {
        expect(mark.ring).toBe('rgb(132, 204, 22) 0px 0px 0px 1.5px inset');
        expect(mark.background).toBe('rgba(132, 204, 22, 0.07)'); // faint tint
        expect(mark.label).toContain('·');
      } else {
        expect(mark.cornersVisible && mark.gaugeVisible).toBe(true);
        expect(mark.ring).toBe('none');
      }
    }

    // Page DOM and layout are untouched: one overlay host on <html>, nothing in <body>, no page style changes.
    const dom = await page.evaluate(() => ({
      htmlChildren: [...document.documentElement.children].map((e) => e.tagName),
      bodyHasOverlay: document.body.querySelector('aitm-overlay') !== null,
      styleSheets: document.styleSheets.length,
      adopted: document.adoptedStyleSheets.length,
      overlayPointerEvents: getComputedStyle(document.querySelector('aitm-overlay')!).pointerEvents,
      overlayShadow: document.querySelector('aitm-overlay')!.shadowRoot,
    }));
    expect(dom).toEqual({ htmlChildren: ['HEAD', 'BODY', 'AITM-OVERLAY'], bodyHasOverlay: false, styleSheets: 1, adopted: 0, overlayPointerEvents: 'none', overlayShadow: null });

    const height = await page.evaluate(() => Math.ceil(document.body.getBoundingClientRect().bottom) + 24);
    await page.bringToFront();
    await page.screenshot({ path: join(artifacts, `styles-${index + 1}.png`), clip: { x: 0, y: 0, width: 1100, height } });
    await panel.close();
    await page.close();
  });
});

test('17. the style choice persists, and Slime is the default', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBe(3);
  expect((await boxes(page))[0]!.style).toBe('slime'); // default
  const panel = await openPanel(page);
  await expect(panel.locator('input[value="slime"]')).toBeChecked();

  // Every card shows a live preview with its own label.
  await expect(panel.locator('.card[data-style="outline"] .aitm-label')).toHaveText('SLOP 93%');
  await expect(panel.locator('.card[data-style="slime"] .aitm-label')).toHaveText('SLOP · 93%');
  await expect(panel.locator('.card[data-style="reticle"] .aitm-label')).toHaveText('SLOP 93%');

  await panel.locator('.card[data-style="reticle"]').click();
  await expect.poll(() => helper.evaluate(() => chrome.storage.sync.get('style').then((s) => s.style))).toBe('reticle');
  await expect(panel.locator('input[value="reticle"]')).toBeChecked();
  await shot(panel, 'sidepanel-styles.png', true);

  // Reopening the panel and loading a new page both use the saved style.
  await panel.reload();
  await expect(panel.locator('input[value="reticle"]')).toBeChecked();
  const again = await openFixture('mixed.html');
  await expect.poll(async () => (await boxes(again))[0]?.style, { timeout: 30_000 }).toBe('reticle');
  await again.close();

  // An unknown stored value falls back to the default.
  await helper.evaluate(() => chrome.storage.sync.set({ style: 'rainbow' }));
  await expect.poll(async () => (await boxes(page))[0]?.style).toBe('slime');
  await panel.close();
  await page.close();
});

test('18. nothing is boxed below the threshold', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBe(3);
  await waitSettled(page, 6);
  const scores = await scoreById(page);
  expect(Object.keys(scores)).toHaveLength(6);
  const hard = scores.h3!;
  expect(logit(hard), 'the hard negative sits just below the default').toBeLessThan(logit(THRESHOLD));
  for (const threshold of [THRESHOLD, 0.99, 0.995, 0.997, 0.5, 0.99999, 0.9, THRESHOLD]) {
    await helper.evaluate((t) => chrome.storage.sync.set({ threshold: t }), threshold);
    const expected = Object.entries(scores)
      .filter(([, score]) => score >= threshold)
      .map(([id]) => id)
      .sort();
    await expect.poll(() => markedIds(page), { message: `threshold ${threshold}`, timeout: 10_000 }).toEqual(expected);
    for (const mark of await boxes(page)) expect(scores[mark.id]!, `${mark.id} at ${threshold}`).toBeGreaterThanOrEqual(threshold);
  }
  // The hard negative (a human paragraph) is boxed only when the threshold is at or below its score.
  const just = (delta: number) => Math.round((hard + delta) * 1e5) / 1e5;
  await helper.evaluate((t) => chrome.storage.sync.set({ threshold: t }), just(-0.00002));
  await expect.poll(() => markedIds(page)).toContain('h3');
  await helper.evaluate((t) => chrome.storage.sync.set({ threshold: t }), just(0.00002));
  await expect.poll(() => markedIds(page)).not.toContain('h3');
  await page.close();
});

test('18b. in a tight layout the label stays off the neighbouring paragraphs', async () => {
  const page = await openFixture('tight.html'); // browser default spacing: about 17 px between paragraphs
  await expect.poll(() => markedCount(page), { timeout: 40_000 }).toBe(5);
  const marks = await boxes(page);
  const texts = await allTextRects(page);
  const modes = new Set<string>();
  for (const mark of marks) {
    const label = mark.labelRect;
    const box = mark.rect;
    modes.add(`${mark.pos}/${mark.size}`);
    if (mark.pos === 'bottom' || mark.pos === 'top') {
      expect(label.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(label.x + label.width).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(label.y).toBeGreaterThanOrEqual(box.y - 1);
      expect(label.y + label.height).toBeLessThanOrEqual(box.y + box.height + 1);
    }
    if (mark.pos !== 'none') for (const rect of texts) expect(intersects(label, rect), `${mark.id} (${mark.pos}/${mark.size}) label covers text of '${rect.owner || 'page'}'`).toBe(false);
  }
  console.log(`tight layout label placements: ${[...modes].join(', ')}`);
  await shot(page, 'tight-layout.png');
  await page.close();
});

async function setStyle(page: Page, style: StyleId): Promise<void> {
  await helper.evaluate((st) => chrome.storage.sync.set({ style: st }), style);
  await expect.poll(async () => (await boxes(page))[0]?.style, { timeout: 10_000 }).toBe(style);
}

/** For every box: the label is not on any text, wherever it sits. A label that was not drawn is in the side panel list instead. */
async function expectLabelsOffText(page: Page, expectedBoxes: number, note: string): Promise<string[]> {
  await expect.poll(() => markedCount(page), { timeout: 40_000 }).toBe(expectedBoxes);
  await expect.poll(async () => (await getStats(page))!.pending, { timeout: 40_000 }).toBe(0);
  const texts = await allTextRects(page);
  const stats = (await getStats(page, true))!;
  const where: string[] = [];
  for (const mark of stats.marks!) {
    where.push(`${mark.pos}/${mark.size}`);
    if (mark.pos === 'none') continue;
    for (const rect of texts) {
      expect(intersects(mark.labelRect, rect), `${note}: ${mark.id} (${mark.pos}/${mark.size}) label covers text of '${rect.owner || 'page'}'`).toBe(false);
    }
  }
  // A label that is not drawn shows its percent in the side panel list.
  const hidden = stats.list.filter((item) => item.label === 'hidden').length;
  expect(stats.marks!.filter((m) => m.pos === 'none')).toHaveLength(hidden);
  expect(stats.list).toHaveLength(expectedBoxes);
  return where;
}

for (const fixture of ['dense.html', 'nested.html']) {
  test(`18c. ${fixture}: zero margins, justified text, no label touches text, in every style`, async () => {
    const page = await openFixture(fixture);
    for (const style of STYLES) {
      if (style !== STYLES[0]) await setStyle(page, style);
      const where = await expectLabelsOffText(page, 3, `${fixture} ${style}`);
      console.log(`${fixture} ${style}: ${where.join(', ')}`);
      await page.bringToFront();
      await page.screenshot({ path: join(artifacts, `${fixture.replace('.html', '')}-${style}.png`), clip: { x: 0, y: 0, width: 640, height: 720 } });
    }
    await page.close();
  });
}

test('18d. a block whose label has no free spot keeps its box and shows the percent in the side panel list', async () => {
  const page = await openFixture('dense.html');
  await expect.poll(() => markedCount(page), { timeout: 40_000 }).toBe(3);
  // Make the page hostile on purpose: pad the text so that neither the corner, a padding row nor a gutter is free.
  await page.addStyleTag({ content: 'body { width: 1080px !important; margin: 4px !important; } p { padding: 0 6px !important; }' });
  await page.evaluate(() => document.querySelectorAll('p').forEach((p) => ((p as HTMLElement).style.textAlign = 'justify')));
  await expect.poll(async () => (await getStats(page, true))!.marks!.length, { timeout: 15_000 }).toBe(3);
  const stats = (await getStats(page, true))!;
  const texts = await allTextRects(page);
  for (const mark of stats.marks!) {
    if (mark.pos !== 'none') for (const rect of texts) expect(intersects(mark.labelRect, rect)).toBe(false);
  }
  const panel = await openPanel(page);
  await expect(panel.locator('#list li')).toHaveCount(3);
  const hidden = stats.list.filter((l) => l.label === 'hidden').length;
  await expect(panel.locator('#list .tag')).toHaveCount(hidden);
  await expect(panel.locator('#list .pct').first()).toHaveText(/^\d{2}(\.\d)?%$/);
  console.log(`forced layout: labels ${stats.marks!.map((m) => m.pos).join(', ')}; ${hidden} hidden`);
  await panel.close();
  await page.close();
});

test('18e. a tight layout, every style: no label touches text', async () => {
  const page = await openFixture('tight.html');
  for (const style of STYLES) {
    if (style !== STYLES[0]) await setStyle(page, style);
    await expectLabelsOffText(page, 5, `tight.html ${style}`);
  }
  await page.close();
});

test('19. boxes follow scroll and resize in batched passes, with no polling', async () => {
  const page = await openFixture('mixed.html');
  await page.setViewportSize({ width: 1100, height: 380 });
  await expect.poll(async () => (await markedIds(page)).includes('a1'), { timeout: 30_000 }).toBe(true);
  await waitSettled(page, 1); // only the blocks in view are scored
  await page.waitForTimeout(300);
  const mark = async () => (await boxes(page)).find((b) => b.id === 'a1')!;
  const before = await mark();

  // Idle: no render passes at all.
  const idle0 = (await getStats(page))!.renders;
  await page.waitForTimeout(1000);
  expect((await getStats(page))!.renders, 'no passes while nothing changes').toBe(idle0);

  // Scroll: the box moves with the text, in a few passes.
  await page.evaluate(() => window.scrollBy(0, 120));
  await expect.poll(async () => Math.round(before.rect.y - (await mark()).rect.y)).toBe(120);
  const afterScroll = (await getStats(page))!.renders;
  expect(afterScroll - idle0, 'a single scroll costs a few batched passes').toBeLessThanOrEqual(3);
  const text = await textRect(page, 'a1');
  const moved = await mark();
  expect(moved.rect.y).toBeLessThanOrEqual(text.top);

  // Resize: the text reflows and the box follows. Scroll back first so the block stays in view.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(async () => Math.round((await mark()).rect.y - before.rect.y)).toBe(0);
  await page.setViewportSize({ width: 640, height: 900 });
  await expect
    .poll(async () => {
      const m = (await boxes(page)).find((b) => b.id === 'a1');
      if (!m) return false;
      const t = await textRect(page, 'a1');
      return m.rect.x <= t.left && m.rect.x + m.rect.width >= t.right && m.rect.y + m.rect.height >= t.bottom && m.rect.width < before.rect.width;
    })
    .toBe(true);
  await page.close();
});

test('20. the toolbar icon opens a side panel, not a popup', async () => {
  const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8')) as {
    permissions: string[];
    side_panel?: { default_path: string };
    action?: { default_popup?: string };
  };
  expect(manifest.side_panel?.default_path).toBe('sidepanel.html');
  expect(manifest.permissions).toContain('sidePanel');
  expect(manifest.action?.default_popup).toBeUndefined();
  expect(existsSync(join(dist, 'sidepanel.html'))).toBe(true);
  expect(await helper.evaluate(() => chrome.sidePanel.getPanelBehavior())).toEqual({ openPanelOnActionClick: true });
  // With a working side panel API the fallback popup is not set.
  expect(await helper.evaluate(() => chrome.action.getPopup({}))).toBe('');
});

test('20b. the same page works at popup width (the Arc fallback)', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 360, height: 700 });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${await tabIdOf(page)}`);
  await expect(panel.locator('#count')).toContainText('blocks marked');
  const overflow = () => panel.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, body: document.body.getBoundingClientRect().width }));
  // As a side panel at 360 px: no horizontal scroll.
  const narrow = await overflow();
  expect(narrow.scroll).toBeLessThanOrEqual(narrow.client); // client is smaller than 360 where scrollbars take space
  // As a popup (class set by the page when it runs in a popup context): 360 px wide, no horizontal scroll.
  await panel.evaluate(() => document.documentElement.classList.add('popup'));
  const popup = await overflow();
  expect(popup.body).toBeLessThanOrEqual(360);
  expect(popup.scroll).toBeLessThanOrEqual(popup.client);
  // In a wider window (a popup has no width of its own) the page takes exactly 360 px.
  await panel.setViewportSize({ width: 700, height: 700 });
  expect(await panel.evaluate(() => document.documentElement.getBoundingClientRect().width)).toBe(360);
  await panel.setViewportSize({ width: 360, height: 700 });
  // Every control is visible and usable at that width.
  for (const selector of ['#threshold', '#enabled', '#site-disabled', '.card[data-style="slime"]']) {
    const box = (await panel.locator(selector).boundingBox())!;
    expect(box.x + box.width, selector).toBeLessThanOrEqual(360);
  }
  await shot(panel, 'sidepanel-popup-width.png', true);
  await panel.close();
  await page.close();
});

test('22. boxes stay on their text under a transform on <html>, a resize and a scroll', async () => {
  const page = await openFixture('transform.html');
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect.poll(() => markedCount(page), { timeout: 40_000 }).toBe(3);
  const enclosed = async () => {
    const marks = await boxes(page);
    const out: Record<string, boolean> = {};
    for (const m of marks) {
      const t = await textRect(page, m.id);
      out[m.id] = m.rect.x <= t.left + 1 && m.rect.x + m.rect.width >= t.right - 1 && m.rect.y <= t.top + 1 && m.rect.y + m.rect.height >= t.bottom - 1;
    }
    return out;
  };
  const allEnclosed = async () => {
    const e = await enclosed();
    return Object.keys(e).length > 0 && Object.values(e).every(Boolean);
  };
  await expect.poll(allEnclosed).toBe(true);
  for (const transform of ['translateY(50px)', 'scale(0.8)', 'translate(30px, 50px) scale(1.15)']) {
    await page.evaluate((t) => {
      document.documentElement.style.transform = t;
      document.documentElement.style.transformOrigin = '0 0';
    }, transform);
    // a resize and a scroll with the transform in place
    await page.setViewportSize({ width: 900, height: 650 });
    await expect.poll(allEnclosed, { message: `${transform} after resize`, timeout: 10_000 }).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 90));
    await expect.poll(allEnclosed, { message: `${transform} after scroll`, timeout: 10_000 }).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.setViewportSize({ width: 1100, height: 700 });
    await expect.poll(allEnclosed, { message: `${transform} after resize back`, timeout: 10_000 }).toBe(true);
    // the overlay is not in the page's transformed box: the host is in the top layer
    expect(await page.evaluate(() => document.querySelector('aitm-overlay')!.matches(':popover-open'))).toBe(true);
    await page.bringToFront();
    await page.screenshot({ path: join(artifacts, `transform-${transform.replace(/[^a-z0-9]+/gi, '_')}.png`), clip: { x: 0, y: 0, width: 900, height: 600 } });
  }
  await page.close();
});

test('23. the overlay is rebuilt in one pass when the page removes it', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 40_000 }).toBe(3);
  await page.waitForTimeout(400);
  const before = (await getStats(page))!.renders;
  await page.evaluate(() => document.querySelector('aitm-overlay')!.remove());
  await expect.poll(() => markedCount(page), { timeout: 5_000 }).toBe(3);
  expect(await page.evaluate(() => document.querySelectorAll('aitm-overlay').length)).toBe(1);
  const after = (await getStats(page))!.renders;
  expect(after - before, 'one pass, maybe two with the fallback timer').toBeLessThanOrEqual(2);
  // Our own writes are ignored: nothing keeps rendering.
  await page.waitForTimeout(800);
  expect((await getStats(page))!.renders).toBe(after);
  // It also survives the page removing it again.
  await page.evaluate(() => document.querySelector('aitm-overlay')!.remove());
  await expect.poll(() => markedCount(page), { timeout: 5_000 }).toBe(3);
  expect((await getStats(page, true))!.marks!.map((m) => m.id).sort()).toEqual(['a1', 'a2', 'a3']);
  await page.close();
});

test('24. perf workload: six paragraphs of 150 to 200 words, measured and reported', async () => {
  const names = fixtureMap.perf as unknown as { ai: string[]; human: string[] };
  const run = async (label: string) => {
    const page = await context.newPage();
    const t0 = Date.now();
    await page.goto(`${origin}/perf.html`, { waitUntil: 'commit' });
    await expect.poll(async () => (await getStats(page))?.scored ?? 0, { timeout: 120_000, intervals: [100, 200, 500] }).toBeGreaterThanOrEqual(6);
    await waitSettled(page, 6);
    const t = await timeline(t0);
    const marks = (await boxes(page)).map((b) => b.id).sort();
    await page.close();
    return { label, firstBoxMs: t['content-first-render'], scanMs: t['content-scan-complete'], marks };
  };
  const cold = await run('cold');
  const warmCached = await run('warm (cached)');
  await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'clear-cache' }));
  const warmUncached = await run('warm (model loaded, uncached)');
  for (const r of [cold, warmCached, warmUncached]) expect(r.marks, r.label).toEqual([...names.ai].sort());
  const report = { workload: 'perf.html: 3 human + 3 AI paragraphs of 150 to 200 words', cold, warmCached, warmUncached, budgetMs: 5000 };
  writeFileSync(join(artifacts, 'perf.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`PERF (real-size workload, 6 x 150-200 words): cold scan ${cold.scanMs} ms (first box ${cold.firstBoxMs} ms), warm cached ${warmCached.scanMs} ms, warm uncached ${warmUncached.scanMs} ms; budget ${report.budgetMs} ms ${cold.scanMs! <= report.budgetMs ? 'MET' : 'EXCEEDED'}`);
  // Reported, not asserted against 5 s: the plan's budget is for mixed.html (see PLAN.md). Only a hang guard here.
  expect(cold.scanMs!).toBeLessThan(60_000);
});

test('21. no network request leaves localhost or the extension', async () => {
  // Positive control: a request from an extension page must show up in the log with the extension as initiator.
  await helper.evaluate((url) => fetch(url, { mode: 'no-cors' }).catch(() => undefined), `${origin}/control.html`);
  await context.close();
  const offenders = requestedUrls.filter((url) => !isLocalUrl(url));
  const netlog = JSON.parse(readFileSync(netlogPath, 'utf8')) as Parameters<typeof externalRequests>[0];
  const requests = allRequests(netlog);
  const external = externalRequests(netlog);
  const extensionRequests = requests.filter((r) => r.initiator === `chrome-extension://${extensionId}`);
  const report = [
    `playwright requests: ${requestedUrls.length}`,
    `netlog requests: ${requests.length} (from the extension: ${extensionRequests.length})`,
    `leaving localhost, started by a page, worker or extension: ${external.offenders.length}`,
    ...external.offenders.map((r) => `  ${r.initiator} -> ${r.url}`),
    `started by the browser process itself (Chromium sign-in and component updates): ${external.browserInternal.length}`,
    ...external.browserInternal.map((r) => `  ${r.url.slice(0, 80)}`),
  ].join('\n');
  writeFileSync(join(artifacts, 'network-check.txt'), `${report}\n`);
  console.log(`network check:\n${report}`);
  expect(offenders).toEqual([]);
  expect(external.offenders).toEqual([]);
  expect(extensionRequests.length, 'the log attributes extension requests to the extension origin').toBeGreaterThan(0);
});
