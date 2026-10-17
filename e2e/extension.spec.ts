import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Stats } from '../lib/messages';
import { DEFAULT_SETTINGS } from '../lib/settings';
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
  await helper.goto(`chrome-extension://${extensionId}/popup.html?tabId=0`);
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
async function tabIdOf(page: Page): Promise<number> {
  const url = page.url();
  return helper.evaluate(async (target) => {
    for (const tab of await chrome.tabs.query({})) {
      if (tab.id === undefined) continue;
      try {
        const stats = (await chrome.tabs.sendMessage(tab.id, { type: 'stats' })) as { href: string } | undefined;
        if (stats?.href === target) return tab.id;
      } catch {
        // no content script in this tab
      }
    }
    throw new Error(`no tab for ${target}`);
  }, url);
}

async function getStats(page: Page, detail = false): Promise<Stats | undefined> {
  const id = await tabIdOf(page);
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

/** For each `p[data-kind]`: does any CSS highlight range sit inside it? Runs in the page's main world. */
function markedByKind(page: Page): Promise<{ id: string; kind: string; marked: boolean }[]> {
  return page.evaluate(() => {
    const ranges: Range[] = [];
    CSS.highlights.forEach((highlight) => highlight.forEach((r) => ranges.push(r as Range)));
    return [...document.querySelectorAll<HTMLElement>('p[data-kind]')].map((p) => ({
      id: p.id,
      kind: p.dataset.kind ?? '',
      marked: ranges.some((r) => p.contains(r.startContainer)),
    }));
  });
}

async function markedCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    let count = 0;
    CSS.highlights.forEach((highlight) => (count += highlight.size));
    return count;
  });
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

test('1. cold scan of mixed.html marks AI paragraphs and not human ones', async () => {
  const page = await context.newPage();
  const t0 = Date.now();
  await page.goto(`${origin}/mixed.html`, { waitUntil: 'commit' });
  await page.waitForFunction(
    () => {
      let count = 0;
      CSS.highlights.forEach((h) => (count += h.size));
      return count >= 3;
    },
    undefined,
    { polling: 25, timeout: 30_000 },
  );
  timings.cold = Date.now() - t0;
  const perf = await helper.evaluate(() => chrome.storage.session.get(null));
  console.log(`cold timeline (ms after navigation start): ${Object.entries(perf).filter(([k]) => k.startsWith('perf:')).map(([k, v]) => [k.slice(5), (v as number) - t0] as const).sort((a, b) => a[1] - b[1]).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  await waitSettled(page, 7);
  timings.coldFull = (perf['perf:content-scan-complete'] as number) - t0;
  await scoresOf(page);
  const marks = await markedByKind(page);
  expect(marks).toHaveLength(7);
  for (const mark of marks) {
    expect(mark.marked, `${mark.id} (${mark.kind})`).toBe(mark.kind === 'ai');
  }
  // The short paragraph is not scored: only the seven long paragraphs are tracked.
  const stats = await getStats(page);
  expect(stats?.blocks).toBe(7);
  await shot(page, 'mixed-highlighted.png', true);
  await page.close();
});

test('2. warm scans are fast', async () => {
  // Warm scan: the offscreen model is loaded and scores come from the session cache.
  const a = await context.newPage();
  let t0 = Date.now();
  await a.goto(`${origin}/mixed.html`, { waitUntil: 'commit' });
  await a.waitForFunction(() => {
    let count = 0;
    CSS.highlights.forEach((h) => (count += h.size));
    return count >= 3;
  }, undefined, { polling: 25, timeout: 30_000 });
  timings.warmCached = Date.now() - t0;
  await a.close();

  // Warm 2: model is loaded, but the session cache is empty, so the model runs again.
  await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'clear-cache' }));
  const b = await context.newPage();
  t0 = Date.now();
  await b.goto(`${origin}/mixed.html`, { waitUntil: 'commit' });
  await b.waitForFunction(() => {
    let count = 0;
    CSS.highlights.forEach((h) => (count += h.size));
    return count >= 3;
  }, undefined, { polling: 25, timeout: 30_000 });
  timings.warmUncached = Date.now() - t0;
  await b.close();

  console.log(
    `timings: cold(first marks)=${timings.cold}ms cold(all 7 paragraphs scored)=${timings.coldFull}ms warm(cached)=${timings.warmCached}ms warm(model loaded, uncached)=${timings.warmUncached}ms`,
  );
  expect(timings.cold, 'cold scan, first marks < 5000 ms').toBeLessThan(5000);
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

test('5. popup threshold removes and restores marks', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${await tabIdOf(page)}`);
  await expect(popup.locator('#count')).toContainText('3 blocks marked');
  await shot(popup, 'popup-default.png');

  await popup.locator('#threshold').fill('0.99');
  await expect.poll(() => markedCount(page)).toBe(0);
  await expect(popup.locator('#count')).toContainText('0 blocks marked');
  await shot(page, 'mixed-threshold-0.99.png', true);

  await popup.locator('#threshold').fill('0.5');
  await expect.poll(() => markedCount(page)).toBeGreaterThanOrEqual(3);
  await shot(page, 'mixed-threshold-0.5.png', true);

  // Tooltip shows the score on hover.
  await page.locator('#a1').hover();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('aitm-tooltip')!).display)).toBe('block');
  await shot(page, 'mixed-tooltip.png');
  await popup.close();
  await page.close();
});

test('6. "disable on this site" removes all marks', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${await tabIdOf(page)}`);
  await popup.locator('#site-disabled').check();
  await expect.poll(() => markedCount(page)).toBe(0);
  await expect(popup.locator('#count')).toContainText('off');
  await popup.locator('#site-disabled').uncheck();
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);

  // Global switch.
  await popup.locator('#enabled').uncheck();
  await expect.poll(() => markedCount(page)).toBe(0);
  await popup.close();
  await page.close();
});

/** Ids of the `p` elements that hold a visible (non-collapsed) highlight range. */
function markedIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const ranges: Range[] = [];
    CSS.highlights.forEach((highlight) => highlight.forEach((r) => ranges.push(r as Range)));
    return [...document.querySelectorAll<HTMLElement>('p[id]')]
      .filter((p) => ranges.some((r) => !r.collapsed && p.contains(r.startContainer)))
      .map((p) => p.id)
      .sort();
  });
}

function tooltipVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const host = document.querySelector('aitm-tooltip');
    return host !== null && getComputedStyle(host).display === 'block';
  });
}

async function hover(page: Page, selector: string): Promise<void> {
  await page.mouse.move(2, 2);
  await page.locator(selector).hover();
}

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
const text = (page: Page, id: string): Promise<string> => page.evaluate((i) => document.getElementById(i)!.innerText.trim(), id);
const prefixOf = async (page: Page, id: string): Promise<string> => (await text(page, id)).replace(/\s+/g, ' ').slice(0, 40);
// MAGE continuations can share their opening words, so a block is identified by its prefix and, when given, its word count.
const detail = async (page: Page, prefix: string, words?: number) =>
  (await getStats(page, true))!.details!.find((d) => d.text.startsWith(prefix) && (words === undefined || d.words === words));
const wordsOf = async (page: Page, id: string): Promise<number> => (await text(page, id)).split(/\s+/).length;
/** Paragraphs of mutations.html that are visible and marked at load (m3 starts hidden). */
const INITIAL = ['m1', 'm2', 'm4', 'm5', 'm6', 'm7'];
const without = (ids: string[], ...drop: string[]) => ids.filter((id) => !drop.includes(id));

test('7. removed or replaced text loses its mark, record and tooltip', async () => {
  const page = await openFixture('mutations.html');
  await expect.poll(() => markedIds(page), { timeout: 30_000 }).toEqual(INITIAL);
  const before = (await getStats(page))!;
  const m2Prefix = await prefixOf(page, 'm2');
  const m2Words = await wordsOf(page, 'm2');

  // The tooltip works on a marked block...
  await hover(page, '#m1');
  await expect.poll(() => tooltipVisible(page)).toBe(true);

  // ...text is cut to a short sentence: record, mark and tooltip all go away.
  await page.evaluate(() => {
    document.getElementById('m1')!.textContent = 'Short now.';
  });
  await expect.poll(() => markedIds(page), { timeout: 10_000 }).toEqual(without(INITIAL, 'm1'));
  await expect.poll(async () => (await getStats(page))!.blocks).toBe(before.blocks - 1);
  await expect.poll(async () => (await getStats(page))!.marked).toBe(before.marked - 1);
  await hover(page, '#m1');
  await page.waitForTimeout(300);
  expect(await tooltipVisible(page)).toBe(false);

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
  // Same text as the corpus sample, so the same score (Node and WASM differ in the third decimal).
  expect(Math.abs(m4.score! - evalScore('mage-valid-r8043'))).toBeLessThan(0.01);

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
  expect(m6Words).toBeGreaterThan(100);
  expect((await detail(page, m6Prefix, m6Words))!.score).toBeGreaterThanOrEqual(THRESHOLD);
  await page.evaluate(() => {
    document.getElementById('inline-6')!.style.display = 'none';
  });
  await expect.poll(() => markedIds(page), { timeout: 10_000 }).toEqual(without(INITIAL, 'm6'));
  expect(await detail(page, m6Prefix, m6Words)).toBeUndefined();
  await expect.poll(async () => (await getStats(page))!.blocks).toBe(before.blocks - 1);
  await hover(page, '#m6');
  await page.waitForTimeout(300);
  expect(await tooltipVisible(page)).toBe(false);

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

test('13. popup: debounced writes, live updates, hostnames stay local', async () => {
  const page = await openFixture('mixed.html');
  await expect.poll(() => markedCount(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${await tabIdOf(page)}`);
  await expect(popup.locator('#threshold')).toHaveValue(String(THRESHOLD));

  // Count writes to the threshold in synced storage.
  await helper.evaluate(() => {
    (window as unknown as { writes: number }).writes = 0;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.threshold) (window as unknown as { writes: number }).writes++;
    });
  });
  const writes = () => helper.evaluate(() => (window as unknown as { writes: number }).writes);

  // A drag is a burst of input events: the label follows live, storage gets one write with the final value.
  await popup.locator('#threshold').evaluate((el: HTMLInputElement) => {
    for (let i = 0; i < 30; i++) {
      el.value = String(0.5 + i * 0.01);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await expect(popup.locator('#threshold-value')).toHaveText('0.79');
  await expect.poll(() => helper.evaluate(() => chrome.storage.sync.get('threshold').then((s) => s.threshold))).toBe(0.79);
  await popup.waitForTimeout(800);
  expect(await writes()).toBe(1);

  // Changes made elsewhere update the open popup.
  await helper.evaluate(() => chrome.storage.sync.set({ threshold: 0.6, enabled: false }));
  await expect(popup.locator('#threshold')).toHaveValue('0.6');
  await expect(popup.locator('#threshold-value')).toHaveText('0.60');
  await expect(popup.locator('#enabled')).not.toBeChecked();
  await helper.evaluate(() => chrome.storage.sync.set({ enabled: true }));
  await expect(popup.locator('#enabled')).toBeChecked();

  // Hostnames go to local storage, never to sync.
  await popup.locator('#site-disabled').check();
  await expect.poll(() => helper.evaluate(() => chrome.storage.local.get('disabledSites').then((s) => s.disabledSites))).toEqual(['localhost']);
  expect(await helper.evaluate(() => chrome.storage.sync.get(null))).not.toHaveProperty('disabledSites');
  await helper.evaluate(() => chrome.storage.local.set({ disabledSites: [] }));
  await expect(popup.locator('#site-disabled')).not.toBeChecked();

  // A failed write is reported, not swallowed.
  await popup.evaluate(() => {
    chrome.storage.sync.set = () => Promise.reject(new Error('QUOTA_BYTES_PER_ITEM exceeded'));
  });
  await popup.locator('#threshold').fill('0.9');
  await expect(popup.locator('#status')).toContainText('Could not save');
  await popup.close();
  await page.close();
});

test('14. no network request leaves localhost or the extension', async () => {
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
