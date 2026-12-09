import type { Rect } from './place';

/**
 * A map of everything on the page that is, or may be, text: the line rects of every text node (inside open and closed shadow
 * roots too, nested ones included), and the rects of elements whose content we cannot read (iframes, embeds, video, canvas,
 * form controls, generated content, and a shadow host whose root cannot be read).
 * It answers one question, conservatively: is this rectangle proven free? Anything the map cannot establish counts as occupied:
 * a map that is still being built, a page too large to map, an unreadable element.
 *
 * Geometry is reused. Rects of ordinary text are stored in document coordinates, so scrolling does not invalidate them. Text
 * under fixed or sticky elements, inside scrolling containers, or on a page with a transformed <html> or <body> is "dynamic":
 * it is measured again on every pass. The map is built and re-measured in slices (`step(deadline)`), so a render pass never
 * spends more than its budget on it.
 */

const OPAQUE_TAGS = new Set(['IFRAME', 'FRAME', 'EMBED', 'OBJECT', 'VIDEO', 'AUDIO', 'CANVAS', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'METER', 'PROGRESS']);
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK']);
export const MAX_ITEMS = 30_000;
/** Cap on stored rects: past it the page counts as too large and everything is released. */
export const MAX_RECTS = 150_000;
/** After giving up on a page, do not try to map it again for this long, whatever changes. */
const TOO_LARGE_COOLDOWN_MS = 3000;
const BUCKET = 256;

interface Item {
  node: Node;
  opaque: boolean;
  dynamic: boolean;
  /** A shadow host whose root cannot be read: its extent is unknown, so a band of the viewport around it counts as occupied. */
  band?: boolean;
}

/** Shadow roots watched for changes. Beyond this, the hosts of further roots count as occupied over their whole extent. */
export const MAX_OBSERVED_ROOTS = 5000;
const SHADOW_OBSERVER_OPTIONS: MutationObserverInit = {
  childList: true,
  subtree: true,
  characterData: true,
  attributes: true,
  attributeFilter: ['class', 'style', 'hidden', 'open'],
};

export interface MapInfo {
  state: 'walking' | 'measuring' | 'ready';
  items: number;
  dynamicItems: number;
  tooLarge: boolean;
  walks: number;
  measures: number;
  buildMsTotal: number;
  observedRoots: number;
}

const intersects = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * True when a computed `content` value draws nothing: none, normal, or only quoted strings of whitespace. Clearfix rules
 * (`content: " "`, Bootstrap, Beaver Builder) put this on nearly every layout container; counted as text, the whole container
 * would block every label spot inside it.
 */
export function isBlankContent(content: string): boolean {
  if (!content || content === 'none' || content === 'normal') return true;
  return /^(?:\s*"\s*"|\s*'\s*')+\s*$/.test(content);
}

/** Generated text (::before, ::after) is not in the DOM. Treat any element that has some as unreadable. */
function hasGeneratedContent(el: Element): boolean {
  for (const pseudo of ['::before', '::after']) {
    const cs = getComputedStyle(el, pseudo);
    if (isBlankContent(cs.content) || cs.display === 'none' || cs.visibility === 'hidden') continue;
    return true;
  }
  return false;
}

function isScroller(el: Element, cs: CSSStyleDeclaration): boolean {
  const scrolls = (o: string) => o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'overlay';
  if (!scrolls(cs.overflowX) && !scrolls(cs.overflowY)) return false;
  return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
}

export class TextMap {
  /**
   * Watches shadow roots, which the page-level observer cannot see into. `onChange` runs when one of them changes (the
   * marker draws again; the map is already marked dirty).
   */
  constructor(private readonly onChange: () => void = () => undefined) {}

  /** Test hook: pretend `chrome.dom.openOrClosedShadowRoot` does not exist, as in a browser that lacks it. */
  shadowApiMissing = false;
  private observers = new Map<ShadowRoot, MutationObserver>();
  private seenRoots = new Set<ShadowRoot>();

  private items: Item[] = [];
  private staticItems: Item[] = [];
  private dynamicItems: Item[] = [];
  /** Walkers still to finish: the page, then every shadow root found on the way (nested roots are pushed on top). */
  private stack: { walker: TreeWalker; rootDynamic: boolean }[] | null = null;
  private rectCount = 0;
  private retryAfter = 0;
  /** A change arrived while the map was giving the page a rest: map it again when the pause is over. */
  private retryWanted = false;
  private flags = new WeakMap<Element, boolean>();
  private state: 'walking' | 'measuring' | 'ready' = 'walking';
  private cursor = 0;
  private next = new Map<number, Rect[]>();
  private buckets = new Map<number, Rect[]>();
  private dynRects: Rect[] = [];
  private dynFresh = false;
  private rootTransformed = false;
  private tooLarge = false;
  private range = document.createRange();
  private walks = 0;
  private measures = 0;
  private buildMsTotal = 0;
  /** Changes every time a full measurement completes. Placements chosen under an older epoch are chosen again. */
  epoch = 0;

  /**
   * The page changed. `structure`: nodes, styles or visibility may have changed, so walk the DOM again. Otherwise only
   * geometry changed (resize, load): measure the known nodes again. Until the map is ready again it answers "occupied".
   */
  invalidate(structure: boolean): void {
    if (this.tooLarge) {
      // Not worth walking a page this size again and again: wait, then start over from the DOM.
      if (performance.now() < this.retryAfter) {
        this.retryWanted = true;
        return;
      }
      structure = true;
    }
    this.dynFresh = false;
    if (structure) {
      this.state = 'walking';
      this.stack = null;
    } else if (this.state !== 'walking') {
      this.state = 'measuring';
      this.cursor = 0;
      this.next = new Map();
      this.rectCount = 0;
    }
  }

  /** Scrolling moves everything on a page with a transformed root in a way document coordinates cannot express. */
  onScroll(): void {
    if (this.rootTransformed) this.invalidate(false);
  }

  get ready(): boolean {
    return this.state === 'ready' && !this.tooLarge;
  }

  get isTooLarge(): boolean {
    return this.tooLarge;
  }

  /** Milliseconds until a render pass should try to map a page again that changed during the pause, or null. */
  retryInMs(): number | null {
    return this.tooLarge && this.retryWanted ? Math.max(0, this.retryAfter - performance.now()) + 20 : null;
  }

  /** The page is too large to map: release everything, answer "occupied" for every spot, and do not retry for a while. */
  private giveUp(): void {
    this.tooLarge = true;
    this.items = [];
    this.staticItems = [];
    this.dynamicItems = [];
    this.next = new Map();
    this.buckets = new Map();
    this.dynRects = [];
    this.stack = null;
    this.flags = new WeakMap();
    this.rectCount = 0;
    this.disconnectAll();
    this.seenRoots.clear();
    this.state = 'ready';
    this.retryAfter = performance.now() + TOO_LARGE_COOLDOWN_MS;
    this.epoch++;
  }

  info(): MapInfo {
    return {
      state: this.state,
      items: this.items.length,
      dynamicItems: this.dynamicItems.length,
      tooLarge: this.tooLarge,
      walks: this.walks,
      measures: this.measures,
      buildMsTotal: Math.round(this.buildMsTotal * 10) / 10,
      observedRoots: this.observers.size,
    };
  }

  /** Does some work on the map until `deadline` (performance.now() value). Returns true when the map is ready. */
  step(deadline: number): boolean {
    const t0 = performance.now();
    if (this.tooLarge && this.retryWanted && t0 >= this.retryAfter) {
      this.retryWanted = false;
      this.invalidate(true);
    }
    if (this.state === 'walking') this.walk(deadline);
    if (this.state === 'measuring') this.measure(deadline);
    this.buildMsTotal += performance.now() - t0;
    return this.state === 'ready';
  }

  /** Measures the dynamic text again at its current position. Call once per pass, after `step` returned true. */
  refreshDynamic(deadline: number): boolean {
    this.dynFresh = false;
    if (this.state !== 'ready') return false;
    const rects: Rect[] = [];
    for (let i = 0; i < this.dynamicItems.length; i++) {
      if ((i & 15) === 15 && performance.now() > deadline) return false;
      for (const r of this.rectsOf(this.dynamicItems[i]!)) rects.push(r);
      if (rects.length > MAX_RECTS) {
        this.giveUp();
        return false;
      }
    }
    this.dynRects = rects;
    this.dynFresh = true;
    return true;
  }

  /** True unless the rectangle (viewport coordinates) is proven free of text and unreadable content. */
  occupied(r: Rect): boolean {
    if (!this.ready || !this.dynFresh) return true;
    const sx = window.scrollX;
    const sy = window.scrollY;
    const doc: Rect = { left: r.left + sx, right: r.right + sx, top: r.top + sy, bottom: r.bottom + sy };
    for (let b = Math.floor(doc.top / BUCKET); b <= Math.floor(doc.bottom / BUCKET); b++) {
      const list = this.buckets.get(b);
      if (list && list.some((x) => intersects(doc, x))) return true;
    }
    return this.dynRects.some((x) => intersects(r, x));
  }

  // --- walking ---------------------------------------------------------------

  /**
   * The shadow root of an element, open or closed (`chrome.dom.openOrClosedShadowRoot` works in content scripts). Without that
   * API only open roots are readable, and any custom element could hide a closed one: `unreadable`.
   */
  private shadowOf(el: Element): { root: ShadowRoot | null; unreadable: boolean } {
    const dom = this.shadowApiMissing
      ? undefined
      : (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?: (e: Element) => ShadowRoot | null } } }).chrome?.dom;
    if (dom?.openOrClosedShadowRoot) return { root: dom.openOrClosedShadowRoot(el), unreadable: false };
    return { root: el.shadowRoot, unreadable: !el.shadowRoot && el.tagName.includes('-') };
  }

  /** Starts watching a shadow root. False when the cap is reached: the caller must then treat the host as occupied. */
  private observe(root: ShadowRoot): boolean {
    this.seenRoots.add(root);
    if (this.observers.has(root)) return true;
    if (this.observers.size >= MAX_OBSERVED_ROOTS) return false;
    const observer = new MutationObserver(() => {
      this.invalidate(true);
      this.onChange();
    });
    observer.observe(root, SHADOW_OBSERVER_OPTIONS);
    this.observers.set(root, observer);
    return true;
  }

  /** After a full walk: stop watching roots that are gone (their host was removed). */
  private pruneObservers(): void {
    for (const [root, observer] of this.observers) {
      if (!this.seenRoots.has(root)) {
        observer.disconnect();
        this.observers.delete(root);
      }
    }
  }

  private disconnectAll(): void {
    for (const observer of this.observers.values()) observer.disconnect();
    this.observers.clear();
  }

  /** The marker stopped: release every observer. */
  destroy(): void {
    this.disconnectAll();
    this.seenRoots.clear();
  }

  private makeWalker(root: Node): TreeWalker {
    return document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (node.nodeType === Node.TEXT_NODE) return node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        const el = node as Element;
        if (SKIP_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
        return getComputedStyle(el).display === 'none' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      },
    });
  }

  private startWalk(): void {
    this.walks++;
    this.items = [];
    this.tooLarge = false;
    this.seenRoots = new Set();
    this.flags = new WeakMap();
    this.rootTransformed = [document.documentElement, document.body].some((el) => getComputedStyle(el).transform !== 'none');
    this.stack = [{ walker: this.makeWalker(document.body), rootDynamic: false }];
  }

  private walk(deadline: number): void {
    if (!this.stack) this.startWalk();
    const stack = this.stack!;
    let n = 0;
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const node = top.walker.nextNode();
      if (!node) {
        stack.pop();
        continue;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        const parent = node.parentElement;
        this.items.push({ node, opaque: false, dynamic: parent ? (this.flags.get(parent) ?? top.rootDynamic) : top.rootDynamic });
      } else {
        const el = node as Element;
        const cs = getComputedStyle(el);
        // The children of a shadow root have no parent element: they inherit the host's flag.
        const parentDynamic = el.parentElement ? (this.flags.get(el.parentElement) ?? top.rootDynamic) : top.rootDynamic;
        const dynamic = parentDynamic || cs.position === 'fixed' || cs.position === 'sticky' || isScroller(el, cs);
        this.flags.set(el, dynamic);
        if (OPAQUE_TAGS.has(el.tagName) || hasGeneratedContent(el)) this.items.push({ node: el, opaque: true, dynamic });
        const { root, unreadable } = this.shadowOf(el);
        // Walk into the shadow tree: its text can overflow the host (a 1 px host, absolutely positioned lines). The root is
        // watched too: the page-level observer does not see text added to it later. Past the cap, or if the root cannot
        // be read, a band of the viewport around the host counts as occupied.
        if (root && this.observe(root)) stack.push({ walker: this.makeWalker(root), rootDynamic: dynamic });
        else if (root || unreadable) this.items.push({ node: el, opaque: true, dynamic: true, band: true });
      }
      if (this.items.length > MAX_ITEMS) {
        // Too large to map within a sensible budget: every spot counts as occupied, and the storage is released.
        this.giveUp();
        return;
      }
      if ((++n & 31) === 0 && performance.now() > deadline) return;
    }
    this.stack = null;
    this.pruneObservers();
    this.dynamicItems = this.rootTransformed ? this.items : this.items.filter((i) => i.dynamic);
    this.staticItems = this.rootTransformed ? [] : this.items.filter((i) => !i.dynamic);
    this.state = 'measuring';
    this.cursor = 0;
    this.next = new Map();
    this.rectCount = 0;
  }

  // --- measuring -------------------------------------------------------------

  private rectsOf(item: Item): Rect[] {
    const out: Rect[] = [];
    if (item.band) {
      // Unknown extent: the whole width of the viewport, one viewport above and below the host.
      const r = (item.node as Element).getBoundingClientRect();
      out.push({ left: -1e6, right: 1e6, top: r.top - innerHeight, bottom: r.bottom + innerHeight });
    } else if (item.opaque) {
      const el = item.node as Element;
      for (const r of [...el.getClientRects(), el.getBoundingClientRect()]) if (r.width > 0 && r.height > 0) out.push(r);
    } else {
      this.range.selectNodeContents(item.node);
      for (const r of this.range.getClientRects()) if (r.width > 0 && r.height > 0) out.push(r);
    }
    return out;
  }

  private measure(deadline: number): void {
    const sx = window.scrollX;
    const sy = window.scrollY;
    for (; this.cursor < this.staticItems.length; this.cursor++) {
      if ((this.cursor & 31) === 31 && performance.now() > deadline) return;
      for (const r of this.rectsOf(this.staticItems[this.cursor]!)) {
        const doc: Rect = { left: r.left + sx, right: r.right + sx, top: r.top + sy, bottom: r.bottom + sy };
        for (let b = Math.floor(doc.top / BUCKET); b <= Math.floor(doc.bottom / BUCKET); b++) {
          const list = this.next.get(b);
          if (list) list.push(doc);
          else this.next.set(b, [doc]);
          if (++this.rectCount > MAX_RECTS) {
            this.giveUp();
            return;
          }
        }
      }
    }
    this.measures++;
    this.buckets = this.next;
    this.next = new Map();
    this.state = 'ready';
    this.epoch++;
  }
}
