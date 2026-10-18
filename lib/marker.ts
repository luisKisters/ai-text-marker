import { mark } from './perf';
import { collectBlocks, blockAncestor, isRendered, SKIP_SELECTOR } from './blocks';
import type { ScoreItem, ScoreRequest, ScoreResponse, Stats } from './messages';
import { Overlay, type BoxRequest } from './overlay';
import { TextMap } from './textmap';
import { capQueue } from './queue';
import type { SlopStyle } from './slop-ui';
import { countWords, hashText } from './text';

/** Blocks per scoring request. Small, so the first box appears after the first paragraph, not after the fourth. */
const BATCH = 2;
const VIEWPORT_MARGIN = 100;
const MUTATION_DEBOUNCE_MS = 500;
/** Longest a pending change waits, however often the page keeps mutating (animations, tickers). */
const MUTATION_MAX_WAIT_MS = 2000;
const RETRY_MS = 5000;
const MAX_ATTEMPTS = 3;
const RENDER_FALLBACK_MS = 100;
/** Hard cap on blocks waiting to be scored. Beyond it the ones farthest from the viewport are dropped (and queued again later). */
const MAX_PENDING = 200;
/** Collision work (building and measuring the text map) a render pass may spend. The rest continues in the next frame. */
const MAP_BUDGET_MS = 8;

interface Entry {
  el: Element;
  nodes: Text[];
  text: string;
  hash: string;
  ranges: Range[];
  score?: number;
  visible: boolean;
  queued: boolean;
  /** In a scoring request right now: do not queue it again. */
  sending?: boolean;
  attempts: number;
}

/** Scores visible text blocks and draws a box around every block at or above the threshold. */
export class Marker {
  private records = new Map<Element, Entry>();
  private byEl = new WeakMap<Element, Entry>();
  private scoreCache = new Map<string, number>();
  private pending: Entry[] = [];
  private inFlight = false;
  private idleHandle = 0;
  private renderHandle = 0;
  private renderFallback = 0;
  private overlay: Overlay;
  private renders = 0;
  private map = new TextMap(() => this.scheduleRender());
  private retryTimer = 0;
  private suppressed = false;
  private perf = { renderMsTotal: 0, renderMsMax: 0, mapMsTotal: 0, mapMsMax: 0 };
  private hostWatch?: MutationObserver;
  private capped = false;
  private resizeObserver?: ResizeObserver;
  private observer?: IntersectionObserver;
  private mutations?: MutationObserver;
  private changed = new Set<Node>();
  private visibilityMayHaveChanged = false;
  private debounce = 0;
  private maxWait = 0;
  private running = false;
  private scoredCount = 0;

  constructor(
    private threshold: number,
    style: SlopStyle,
  ) {
    this.overlay = new Overlay(style);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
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
    // Boxes move only on scroll, resize, load (images, fonts) and DOM mutation, in one batched rAF pass.
    window.addEventListener('scroll', this.onScroll, { passive: true, capture: true });
    window.addEventListener('resize', this.onLayoutChange, { passive: true });
    window.addEventListener('load', this.onLayoutChange, { passive: true, capture: true });
    this.resizeObserver = new ResizeObserver(this.onLayoutChange);
    this.resizeObserver.observe(document.body);
    document.addEventListener('fullscreenchange', this.onModalChange);
    this.refreshSuppressed();
    this.map.invalidate(true);
    // The overlay host lives on <html>, outside the body observer. If the page removes it, rebuild it in one pass.
    // Our own additions of the host are ignored.
    this.hostWatch = new MutationObserver((list) => {
      const removed = list.some((m) => [...m.removedNodes].some((n) => this.overlay.owns(n)));
      if (removed) {
        this.overlay.reset();
        this.scheduleRender();
      }
      // A transform or class on <html> changes where everything is drawn: map the page again.
      if (list.some((m) => m.type === 'attributes')) {
        this.map.invalidate(true);
        this.scheduleRender();
      }
    });
    this.hostWatch.observe(document.documentElement, { childList: true, attributes: true, attributeFilter: ['style', 'class'] });
    this.scan(document.body);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.observer?.disconnect();
    this.mutations?.disconnect();
    clearTimeout(this.debounce);
    clearTimeout(this.maxWait);
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    this.maxWait = 0;
    if (this.idleHandle) cancelIdleCallback(this.idleHandle);
    this.idleHandle = 0;
    this.changed.clear();
    this.visibilityMayHaveChanged = false;
    this.pending = [];
    this.records.clear();
    this.byEl = new WeakMap();
    this.scoredCount = 0;
    window.removeEventListener('scroll', this.onScroll, true);
    window.removeEventListener('resize', this.onLayoutChange);
    window.removeEventListener('load', this.onLayoutChange, true);
    this.resizeObserver?.disconnect();
    this.hostWatch?.disconnect();
    this.map.destroy();
    document.removeEventListener('fullscreenchange', this.onModalChange);
    this.capped = false;
    this.cancelRender();
    this.overlay.destroy();
  }

  setThreshold(threshold: number): void {
    this.threshold = threshold;
    this.scheduleRender();
  }

  /** Test hook: behave as if `chrome.dom.openOrClosedShadowRoot` were missing (a browser without it). */
  setShadowApiMissing(missing: boolean): void {
    this.map.shadowApiMissing = missing;
    this.map.invalidate(true);
    this.scheduleRender();
  }

  setStyle(style: SlopStyle): void {
    this.overlay.setStyle(style);
    this.scheduleRender();
  }

  stats(host: string, detail = false, resetPerf = false): Stats {
    const stats: Stats = {
      host,
      href: location.href,
      active: this.running,
      marked: this.markedRecords().length,
      blocks: this.records.size,
      scored: this.scoredCount,
      pending: this.pending.length + (this.inFlight ? 1 : 0),
      renders: this.renders,
      perf: { ...this.perf, map: this.map.info() },
      list: this.markedRecords()
        .slice(0, 50)
        .map((entry) => ({ text: entry.text.slice(0, 70), score: entry.score ?? 0, label: this.overlay.labelState(entry) })),
    };
    if (resetPerf) this.perf = { renderMsTotal: 0, renderMsMax: 0, mapMsTotal: 0, mapMsMax: 0 };
    if (detail) {
      stats.marks = this.overlay.describe();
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
    this.scheduleRender();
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
    this.scheduleRender();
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
    // Mutations can move blocks and text even when nothing needs rescanning: map the page again, reposition on the next frame.
    this.map.invalidate(true);
    if (list.some((m) => m.attributeName === 'open' || [...m.addedNodes, ...m.removedNodes].some((n) => n.nodeName === 'DIALOG'))) this.refreshSuppressed();
    this.scheduleRender();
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
    if (record.queued || record.sending) return;
    record.queued = true;
    this.pending.push(record);
    if (this.pending.length > MAX_PENDING) {
      const { kept, dropped } = capQueue(this.pending, MAX_PENDING, distanceToViewportCenter);
      this.pending = kept;
      for (const d of dropped) d.queued = false;
      this.capped = true;
    }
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
      this.markIfDrained();
      this.scheduleDrain();
      return;
    }
    for (const record of batch) record.sending = true;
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
      for (const record of batch) record.sending = false;
      this.markIfDrained();
      this.scheduleDrain();
    }
  }

  /** Perf mark for tests and timing: the scoring queue is empty and nothing is in flight. */
  private markIfDrained(): void {
    if (this.inFlight || this.pending.length > 0) return;
    if (this.capped) {
      // Blocks dropped from a full queue get their turn now that it is empty.
      this.capped = false;
      for (const record of this.records.values()) if (record.visible && record.score === undefined) this.enqueue(record);
    }
    if (this.pending.length === 0 && this.scoredCount > 0) mark('content-scan-complete');
  }

  private apply(record: Entry, score: number): void {
    record.score = score;
    this.scoredCount++;
    this.scheduleRender();
  }

  // --- drawing -------------------------------------------------------------

  private onScroll = (): void => {
    this.map.onScroll();
    this.scheduleRender();
  };

  private onLayoutChange = (): void => {
    this.map.invalidate(false);
    this.scheduleRender();
  };

  private onModalChange = (): void => {
    this.refreshSuppressed();
    this.scheduleRender();
  };

  /** A modal dialog or fullscreen content is above the page: the overlay draws nothing while it is. */
  private refreshSuppressed(): void {
    let modal: boolean;
    try {
      modal = document.querySelector(':modal') !== null;
    } catch {
      modal = document.querySelector('dialog[open]') !== null;
    }
    this.suppressed = modal || document.fullscreenElement !== null;
  }

  private scheduleRender(): void {
    if (this.renderHandle || !this.running) return;
    this.renderHandle = requestAnimationFrame(() => this.render());
    // A page whose first frames are slow (large viewport, software rendering) can hold rAF back for seconds.
    // One timer per scheduled pass, only in a visible tab, runs the same pass if rAF has not.
    if (document.visibilityState === 'visible') this.renderFallback = window.setTimeout(() => this.render(), RENDER_FALLBACK_MS);
  }

  private cancelRender(): void {
    if (this.renderHandle) cancelAnimationFrame(this.renderHandle);
    clearTimeout(this.renderFallback);
    this.renderHandle = 0;
    this.renderFallback = 0;
  }

  /** Reads every rect first, then writes once. Collision work is limited to MAP_BUDGET_MS per pass. */
  private render(): void {
    this.cancelRender();
    if (!this.running) return;
    this.renders++;
    const t0 = performance.now();
    const requests: BoxRequest[] = [];
    const margin = 40;
    for (const record of this.records.values()) {
      if (!record.visible || !this.isMarked(record)) continue;
      const rect = unionRect(record.ranges);
      if (!rect) continue;
      if (rect.bottom < -margin || rect.top > innerHeight + margin || rect.right < -margin || rect.left > innerWidth + margin) continue;
      requests.push({ key: record, rect, score: record.score ?? 0, id: record.el.id });
    }
    // The text map is only built when there is a box to place a label for.
    const tMap = performance.now();
    let mapReady = true;
    if (requests.length > 0 && !this.suppressed) {
      const deadline = tMap + MAP_BUDGET_MS;
      mapReady = this.map.step(deadline) && this.map.refreshDynamic(deadline);
    }
    const mapMs = performance.now() - tMap;
    this.overlay.update(requests, { map: this.map, mapReady, suppressed: this.suppressed, tooLarge: this.map.isTooLarge });
    if (requests.length > 0 && !this.suppressed) mark('content-first-render');
    const total = performance.now() - t0;
    this.perf.renderMsTotal += total;
    this.perf.renderMsMax = Math.max(this.perf.renderMsMax, total);
    this.perf.mapMsTotal += mapMs;
    this.perf.mapMsMax = Math.max(this.perf.mapMsMax, mapMs);
    // A page that was too large to map is tried again once the pause is over, if it changed meanwhile.
    const retry = this.map.retryInMs();
    if (retry !== null && !this.retryTimer) {
      this.retryTimer = window.setTimeout(() => {
        this.retryTimer = 0;
        this.scheduleRender();
      }, retry);
    }
    // The map is built in slices: carry on in the next frame. (A page too large to map stays "ready": every spot is occupied.)
    if (!mapReady) this.scheduleRender();
  }
}

/** Same test as the IntersectionObserver (100 px margin), so the first pass does not wait for a rendered frame. */
function inViewport(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return rect.bottom > -VIEWPORT_MARGIN && rect.top < window.innerHeight + VIEWPORT_MARGIN && rect.height > 0;
}

/** Union of the line rects of all ranges of a block, in viewport coordinates. */
function unionRect(ranges: Range[]): { left: number; top: number; right: number; bottom: number } | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const range of ranges) {
    for (const rect of range.getClientRects()) {
      if (rect.width === 0 || rect.height === 0) continue;
      left = Math.min(left, rect.left);
      top = Math.min(top, rect.top);
      right = Math.max(right, rect.right);
      bottom = Math.max(bottom, rect.bottom);
    }
  }
  return left === Infinity ? null : { left, top, right, bottom };
}

function distanceToViewportCenter(record: Entry): number {
  const rect = record.el.getBoundingClientRect();
  return Math.abs((rect.top + rect.bottom) / 2 - innerHeight / 2);
}

function rangeOf(node: Text): Range {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range;
}
