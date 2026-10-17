import { mark } from './perf';
import { collectBlocks, blockAncestor, isRendered } from './blocks';
import type { ScoreItem, ScoreRequest, ScoreResponse, Stats } from './messages';
import { BAND_NAMES, bandFor, hashText, type Band } from './text';

const BATCH = 4;
const VIEWPORT_MARGIN = 100;
const MUTATION_DEBOUNCE_MS = 500;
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
  private debounce = 0;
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
    this.mutations.observe(document.body, { childList: true, subtree: true, characterData: true });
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
    if (this.idleHandle) cancelIdleCallback(this.idleHandle);
    this.idleHandle = 0;
    this.changed.clear();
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
      stats.details = [...this.records.values()].map((entry) => ({ text: entry.text.slice(0, 80), score: entry.score }));
    }
    return stats;
  }

  private markedRecords(): Entry[] {
    const out: Entry[] = [];
    for (const record of this.records.values()) {
      if (record.score !== undefined && record.score >= this.threshold && record.el.isConnected) out.push(record);
    }
    return out;
  }

  // --- discovery -----------------------------------------------------------

  private scan(root: Node): void {
    for (const block of collectBlocks(root)) {
      const hash = hashText(block.text);
      const known = this.records.get(block.el);
      if (known && known.hash === hash) {
        if (known.nodes.length !== block.nodes.length || known.nodes.some((node, i) => node !== block.nodes[i])) {
          known.nodes = block.nodes;
          known.ranges = block.nodes.map(rangeOf);
          this.queuePaint();
        }
        continue;
      }
      const record: Entry = {
        el: block.el,
        nodes: block.nodes,
        text: block.text,
        hash,
        ranges: block.nodes.map(rangeOf),
        visible: known?.visible ?? inViewport(block.el),
        queued: false,
        attempts: 0,
      };
      const cached = this.scoreCache.get(hash);
      if (cached !== undefined) record.score = cached;
      if (known?.queued) this.pending = this.pending.filter((r) => r !== known);
      this.records.set(block.el, record);
      this.byEl.set(block.el, record);
      this.observer?.observe(block.el);
      if (record.score !== undefined) this.scoredCount++;
      else if (record.visible) this.enqueue(record);
    }
    this.prune();
    this.queuePaint();
  }

  private prune(): void {
    for (const [el] of this.records) {
      if (!el.isConnected) {
        this.records.delete(el);
        this.observer?.unobserve(el);
      }
    }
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
    for (const mutation of list) {
      if (mutation.type === 'characterData') {
        if (mutation.target.parentElement) this.changed.add(mutation.target.parentElement);
      } else {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) this.changed.add(node);
          else if (node.nodeType === Node.TEXT_NODE && node.parentElement) this.changed.add(node.parentElement);
        }
        if (mutation.removedNodes.length > 0) this.changed.add(mutation.target);
      }
    }
    clearTimeout(this.debounce);
    this.debounce = window.setTimeout(() => this.flushMutations(), MUTATION_DEBOUNCE_MS);
  }

  private flushMutations(): void {
    const roots = new Set<Element>();
    for (const node of this.changed) {
      if (!node.isConnected) continue;
      const el = node as Element;
      const root = blockAncestor(el);
      if (root) roots.add(root);
    }
    this.changed.clear();
    for (const root of roots) this.scan(root);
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
    this.idleHandle = requestIdleCallback(() => void this.drain(), { timeout: 500 });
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
    if (!record || record.score === undefined || record.score < this.threshold) {
      this.hideTooltip();
      return;
    }
    this.showTooltip(record.score, event.clientX, event.clientY);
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
