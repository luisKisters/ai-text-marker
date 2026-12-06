// Takes the README screenshot (assets/screenshot.png) with the built extension: a page with two literary passages and one
// paragraph from the eval set written by a model, marked in the default Slime style by the real detector.
// Run: pnpm build && node scripts/screenshot.mjs
import { chromium } from '@playwright/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, '.output', 'chrome-mv3');
const samples = new Map(JSON.parse(readFileSync(join(root, 'eval', 'calibration.json'), 'utf8')).map((s) => [s.id, s.text]));
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const paragraphs = ['austen_pride_and_prejudice', 'claude_healthy_lifestyle', 'bronte_jane_eyre'].map((id) => `<p>${esc(samples.get(id))}</p>`);

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Reading notes</title><style>
  html { background: #fbfaf7; }
  body { margin: 0; padding: 56px 60px 64px; max-width: 900px; font: 23px/1.8 Georgia, 'Times New Roman', serif; color: #1c1b19; }
  h1 { font: 700 38px/1.2 system-ui, -apple-system, sans-serif; margin: 0 0 6px; letter-spacing: -0.01em; }
  .sub { font: 17px/1.4 system-ui, -apple-system, sans-serif; color: #8a867e; margin: 0 0 34px; }
  p { margin: 0 0 34px; }
</style></head><body><h1>Reading notes</h1><p class="sub">Three paragraphs, one written by a model.</p>${paragraphs.join('')}</body></html>`;

const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'aitm-shot-')), {
  headless: true,
  channel: 'chromium',
  viewport: { width: 1020, height: 900 },
  deviceScaleFactor: 2,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});
try {
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const helper = await ctx.newPage();
  await helper.goto(`chrome-extension://${new URL(worker.url()).host}/sidepanel.html?tabId=0`);
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  // Wait until the content script reports the marked paragraph, then let the label placement settle.
  const marked = () =>
    helper.evaluate(async () => {
      for (const tab of await chrome.tabs.query({})) {
        const stats = await chrome.tabs.sendMessage(tab.id, { type: 'stats', detail: true }).catch(() => undefined);
        if (stats?.marks?.length) return stats.marks;
      }
      return [];
    });
  const t0 = Date.now();
  let marks = [];
  while (!marks.length && Date.now() - t0 < 60_000) {
    await page.waitForTimeout(500);
    marks = await marked();
  }
  if (!marks.length) throw new Error('nothing was marked within 60 s');
  await page.bringToFront();
  await page.waitForTimeout(2000);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: 1020, height });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: join(root, 'assets', 'screenshot.png') });
  console.log('wrote assets/screenshot.png');
} finally {
  await ctx.close();
  server.close();
}
