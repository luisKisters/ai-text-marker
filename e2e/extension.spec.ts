import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Stats } from '../lib/messages';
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
    viewport: { width: 1100, height: 900 },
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
  if (!helper.isClosed()) await helper.evaluate(() => chrome.storage.sync.clear());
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
  await waitSettled(page, 6);
  await scoresOf(page);
  const marks = await markedByKind(page);
  expect(marks).toHaveLength(6);
  for (const mark of marks) {
    expect(mark.marked, `${mark.id} (${mark.kind})`).toBe(mark.kind === 'ai');
  }
  // Short paragraph is not scored: only the six long paragraphs are tracked.
  const stats = await getStats(page);
  expect(stats?.blocks).toBe(6);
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
    `timings: cold=${timings.cold}ms warm(cached)=${timings.warmCached}ms warm(model loaded, uncached)=${timings.warmUncached}ms`,
  );
  expect(timings.cold, 'cold scan < 5000 ms').toBeLessThan(5000);
  expect(timings.warmCached, 'warm scan (cached) < 1000 ms').toBeLessThan(1000);
  // Extra data point, not part of the plan: six paragraphs through the model on one WASM thread.
  expect(timings.warmUncached, 'warm scan (uncached) sanity bound').toBeLessThan(3000);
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

test('7. no network request leaves localhost or the extension', async () => {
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
