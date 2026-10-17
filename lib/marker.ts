import { mark } from './perf';
import { collectBlocks, blockAncestor, isRendered, SKIP_SELECTOR } from './blocks';
import type { ScoreItem, ScoreRequest, ScoreResponse, Stats } from './messages';
import { BAND_NAMES, bandFor, countWords, hashText, type Band } from './text';

const BATCH = 4;
const VIEWPORT_MARGIN = 100;
const MUTATION_DEBOUNCE_MS = 500;
/** Longest a pending change waits, however often the page keeps mutating (animations, tickers). */
const MUTATION_MAX_WAIT_MS = 2000;
const RETRY_MS = 5000;
const MAX_ATTEMPTS = 3;

interface Entry {
  el: Element;
  nodes: Text[];
  text: string;
  hash: string;
  ranges: Range[];
  score?: number;
  visible: boolean;
  queued: boolean;
  attempts: number;
}

const STYLE = `
::highlight(${BAND_NAMES.low}) { background-color: rgba(255, 224, 130, 0.55); }
::highlight(${BAND_NAMES.mid}) { background-color: rgba(255, 183, 120, 0.55); }
::highlight(${BAND_NAMES.high}) { background-color: rgba(255, 138, 128, 0.55); }
`;

function injectStyle(): void {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLE);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);
  }
}

/** Scores visible text blocks and paints blocks above the threshold with the CSS Custom Highlight API. */
export class Marker {
  private records = new Map<Element, Entry>();
  private byEl = new WeakMap<Element, Entry>();
  private scoreCache = new Map<string, number>();
  private pending: Entry[] = [];
  private inFlight = false;
  private idleHandle = 0;
  private renderQueued = false;
  private observer?: IntersectionObserver;
  private mutations?: MutationObserver;
  private changed = new Set<Node>();
  private visibilityMayHaveChanged = false;
  private debounce = 0;
  private maxWait = 0;
  private styled = false;
  private tooltip?: HTMLElement;
  private tooltipBox?: HTMLElement;
  private running = false;
  private scoredCount = 0;

  constructor(private threshold: number) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    if (!this.styled) {
      injectStyle();
      this.styled = true;
    }
    this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), { rootMargin: `${VIEWPORT_MARGIN}px` });
    this.mutations = new MutationObserver((list) => this.onMutations(list));
    this.mutations.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      // Style, class and attribute changes can show or hide text, so they trigger a rescan too.
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'open'],
    });
    document.addEventListener('mousemove', this.onMouseMove, { passive: true });
    document.addEventListener('scroll', this.hideTooltip, { passive: true, capture: true });
    this.scan(document.body);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.observer?.disconnect();
    this.mutations?.disconnect();
    clearTimeout(this.debounce);
    clearTimeout(this.maxWait);
    this.maxWait = 0;
    if (this.idleHandle) cancelIdleCallback(this.idleHandle);
    this.idleHandle = 0;
    this.changed.clear();
    this.visibilityMayHaveChanged = false;
    this.pending = [];
    this.records.clear();
    this.byEl = new WeakMap();
    this.scoredCount = 0;
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('scroll', this.hideTooltip, true);
    this.hideTooltip();
    this.paint();
  }

  setThreshold(threshold: number): void {
    this.threshold = threshold;
    this.paint();
  }

  stats(host: string, detail = false): Stats {
    const stats: Stats = {
      host,
      href: location.href,
      active: this.running,
      marked: this.markedRecords().length,
      blocks: this.records.size,
      scored: this.scoredCount,
      pending: this.pending.length + (this.inFlight ? 1 : 0),
    };
    if (detail) {
      stats.details = [...this.records.values()].map((entry) => ({
        text: entry.text.slice(0, 80),
        words: countWords(entry.text),
        score: entry.score,
      }));
    }
    return stats;
  }

  private isMarked(record: Entry): boolean {
    return (
      record.score !== undefined &&
      record.score >= this.threshold &&
      record.el.isConnected &&
      record.ranges.some((range) => !range.collapsed)
    );
  }

  private markedRecords(): Entry[] {
    return [...this.records.values()].filter((record) => this.isMarked(record));
  }

  // --- discovery -----------------------------------------------------------

  /**
   * Reconciles the records under `root` with the page: new or changed blocks get a record,
   * blocks that are gone, hidden or too short lose theirs, and every kept block gets fresh ranges
   * (text edits can collapse the old ones).
   */
  private scan(root: Element): void {
    const found = new Set<Element>();
    for (const block of collectBlocks(root)) {
      found.add(block.el);
      const hash = hashText(block.text);
      const known = this.records.get(block.el);
      if (known && known.hash === hash) {
        known.nodes = block.nodes;
        known.ranges = block.nodes.map(rangeOf);
        continue;
      }
      const visible = known?.visible ?? inViewport(block.el);
      if (known) this.drop(known);
      const record: Entry = {
        el: block.el,
        nodes: block.nodes,
        text: block.text,
        hash,
        ranges: block.nodes.map(rangeOf),
        visible,
        queued: false,
        attempts: 0,
      };
      const cached = this.scoreCache.get(hash);
      if (cached !== undefined) record.score = cached;
      this.records.set(block.el, record);
      this.byEl.set(block.el, record);
      this.observer?.observe(block.el);
      if (record.score !== undefined) this.scoredCount++;
      else if (record.visible) this.enqueue(record);
    }
    for (const record of [...this.records.values()]) {
      if (!found.has(record.el) && (root.contains(record.el) || !record.el.isConnected)) this.drop(record);
    }
    this.queuePaint();
  }

  private drop(record: Entry): void {
    this.records.delete(record.el);
    this.byEl.delete(record.el);
    this.observer?.unobserve(record.el);
    if (record.queued) {
      this.pending = this.pending.filter((r) => r !== record);
      record.queued = false;
    }
    record.ranges = [];
  }

  private onIntersect(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      const record = this.records.get(entry.target);
      if (!record) continue;
      record.visible = entry.isIntersecting;
      if (entry.isIntersecting && record.score === undefined) this.enqueue(record);
    }
  }

  private onMutations(list: MutationRecord[]): void {
    let relevant = false;
    for (const mutation of list) {
      if (mutation.type === 'characterData') {
        if (mutation.target.parentElement) this.changed.add(mutation.target.parentElement);
        relevant = true;
      } else if (mutation.type === 'attributes') {
        const target = mutation.target as Element;
        // An empty element or a skipped one (svg, script, code, inputs) cannot show or hide paragraph text.
        if (target.firstChild === null || target.closest(SKIP_SELECTOR)) continue;
        this.changed.add(target);
        this.visibilityMayHaveChanged = true;
        relevant = true;
      } else {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) this.changed.add(node);
          else if (node.nodeType === Node.TEXT_NODE && node.parentElement) this.changed.add(node.parentElement);
        }
        if (mutation.removedNodes.length > 0) this.changed.add(mutation.target);
        relevant = true;
      }
    }
    if (relevant) this.scheduleFlush();
  }

  /** Waits for the page to go quiet, but never longer than MUTATION_MAX_WAIT_MS after the first change. */
  private scheduleFlush(): void {
    clearTimeout(this.debounce);
    this.debounce = window.setTimeout(() => this.flushMutations(), MUTATION_DEBOUNCE_MS);
    if (!this.maxWait) this.maxWait = window.setTimeout(() => this.flushMutations(), MUTATION_MAX_WAIT_MS);
  }

  /** The nearest tracked block at or above `el`: a hidden or removed child must reconcile the paragraph it sat in. */
  private trackedAncestor(el: Element | null): Element | null {
    for (let node = el; node; node = node.parentElement) {
      if (this.byEl.has(node)) return node;
    }
    return null;
  }

  private flushMutations(): void {
    clearTimeout(this.debounce);
    clearTimeout(this.maxWait);
    this.maxWait = 0;
    if (!this.running) return;
    const candidates = new Set<Element>();
    for (const node of this.changed) {
      if (!node.isConnected) continue;
      const el = node as Element;
      const block = blockAncestor(el);
      if (block) candidates.add(block);
      const tracked = this.trackedAncestor(el);
      if (tracked) candidates.add(tracked);
    }
    this.changed.clear();
    // Scan the outermost roots only; a root inside another one is covered by it.
    const roots = [...candidates].filter((root) => ![...candidates].some((other) => other !== root && other.contains(root)));
    for (const root of roots) this.scan(root);
    this.prune();
    if (this.visibilityMayHaveChanged) {
      this.visibilityMayHaveChanged = false;
      // Blocks that were intersecting but could not be scored (hidden at the time) get another chance.
      for (const record of this.records.values()) {
        if (record.visible && record.score === undefined) this.enqueue(record);
      }
    }
  }

  private prune(): void {
    for (const record of [...this.records.values()]) {
      if (!record.el.isConnected) this.drop(record);
    }
  }

  // --- scoring -------------------------------------------------------------

  private enqueue(record: Entry): void {
    if (record.queued) return;
    record.queued = true;
    this.pending.push(record);
    this.scheduleDrain();
  }

  private scheduleDrain(): void {
    if (this.idleHandle || this.inFlight || this.pending.length === 0) return;
    this.idleHandle = requestIdleCallback(() => void this.drain(), { timeout: 100 });
  }

  private async drain(): Promise<void> {
    this.idleHandle = 0;
    if (!this.running || this.inFlight) return;
    const batch: Entry[] = [];
    while (batch.length < BATCH && this.pending.length > 0) {
      const record = this.pending.shift();
      if (!record) break;
      record.queued = false;
      if (this.records.get(record.el) !== record || record.score !== undefined) continue;
      if (!record.visible || !isRendered(record.el)) continue;
      const cached = this.scoreCache.get(record.hash);
      if (cached !== undefined) this.apply(record, cached);
      else batch.push(record);
    }
    if (batch.length === 0) {
      this.scheduleDrain();
      return;
    }
    const items: ScoreItem[] = [];
    const seen = new Set<string>();
    for (const record of batch) {
      if (seen.has(record.hash)) continue;
      seen.add(record.hash);
      items.push({ hash: record.hash, text: record.text });
    }
    this.inFlight = true;
    try {
      mark('content-first-request');
      const request: ScoreRequest = { type: 'score', items };
      const response = (await chrome.runtime.sendMessage(request)) as (ScoreResponse & { error?: string }) | undefined;
      if (!response?.scores) throw new Error(response?.error ?? 'no response');
      for (const record of batch) {
        const score = response.scores[record.hash];
        if (score !== undefined) {
          this.scoreCache.set(record.hash, score);
          if (this.records.get(record.el) === record) this.apply(record, score);
        }
      }
    } catch (error) {
      console.warn('AI Text Marker: scoring request failed', error);
      for (const record of batch) {
        if (++record.attempts < MAX_ATTEMPTS && this.running) {
          window.setTimeout(() => this.enqueue(record), RETRY_MS);
        }
      }
    } finally {
      this.inFlight = false;
      if (this.pending.length === 0) mark('content-scan-complete');
      this.scheduleDrain();
    }
  }

  private apply(record: Entry, score: number): void {
    record.score = score;
    this.scoredCount++;
    this.queuePaint();
  }

  // --- painting ------------------------------------------------------------

  private queuePaint(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    queueMicrotask(() => {
      this.renderQueued = false;
      this.paint();
    });
  }

  private paint(): void {
    const ranges: Record<Band, Range[]> = { low: [], mid: [], high: [] };
    if (this.running) {
      for (const record of this.markedRecords()) {
        ranges[bandFor(record.score ?? 0)].push(...record.ranges.filter((range) => !range.collapsed));
      }
    }
    for (const band of ['low', 'mid', 'high'] as const) {
      const name = BAND_NAMES[band];
      if (ranges[band].length === 0) CSS.highlights.delete(name);
      else CSS.highlights.set(name, new Highlight(...ranges[band]));
    }
  }

  // --- tooltip -------------------------------------------------------------

  private onMouseMove = (event: MouseEvent): void => {
    let el = event.target instanceof Element ? event.target : null;
    let record: Entry | undefined;
    while (el && el !== document.documentElement) {
      record = this.byEl.get(el);
      if (record) break;
      el = el.parentElement;
    }
    if (!record || !this.isMarked(record)) {
      this.hideTooltip();
      return;
    }
    this.showTooltip(record.score ?? 0, event.clientX, event.clientY);
  };

  private showTooltip(score: number, x: number, y: number): void {
    if (!this.tooltip) {
      const host = document.createElement('aitm-tooltip');
      host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; pointer-events: none; display: none;';
      const shadow = host.attachShadow({ mode: 'closed' });
      const box = document.createElement('div');
      box.style.cssText =
        'font: 12px/1.3 system-ui, sans-serif; color: #fff; background: #222; padding: 4px 8px; border-radius: 4px; white-space: nowrap;';
      shadow.appendChild(box);
      document.documentElement.appendChild(host);
      this.tooltip = host;
      this.tooltipBox = box;
    }
    if (!this.tooltip || !this.tooltipBox) return;
    this.tooltipBox.textContent = `AI-likeness score: ${score.toFixed(2)}`;
    this.tooltip.style.display = 'block';
    this.tooltip.style.left = `${Math.min(x + 12, window.innerWidth - 180)}px`;
    this.tooltip.style.top = `${y + 16}px`;
  }

  private hideTooltip = (): void => {
    if (this.tooltip) this.tooltip.style.display = 'none';
  };
}

/** Same test as the IntersectionObserver (100 px margin), so the first pass does not wait for a rendered frame. */
function inViewport(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return rect.bottom > -VIEWPORT_MARGIN && rect.top < window.innerHeight + VIEWPORT_MARGIN && rect.height > 0;
}

function rangeOf(node: Text): Range {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range;
}
