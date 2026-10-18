import type { Rect } from './place';

/**
 * A map of everything on the page that is, or may be, text: the line rects of every text node, and the rects of elements
 * whose content we cannot read (iframes, embeds, video, canvas, form controls, shadow hosts, generated content).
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
const BUCKET = 256;

interface Item {
  node: Node;
  opaque: boolean;
  dynamic: boolean;
}

export interface MapInfo {
  state: 'walking' | 'measuring' | 'ready';
  items: number;
  dynamicItems: number;
  tooLarge: boolean;
  walks: number;
  measures: number;
  buildMsTotal: number;
}

const intersects = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

function shadowRootOf(el: Element): ShadowRoot | null {
  const dom = (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?: (e: Element) => ShadowRoot | null } } }).chrome?.dom;
  return dom?.openOrClosedShadowRoot ? dom.openOrClosedShadowRoot(el) : el.shadowRoot;
}

/** Generated text (::before, ::after) is not in the DOM. Treat any element that has some as unreadable. */
function hasGeneratedContent(el: Element): boolean {
  for (const pseudo of ['::before', '::after']) {
    const content = getComputedStyle(el, pseudo).content;
    if (content && content !== 'none' && content !== 'normal' && content !== '""' && content !== "''") return true;
  }
  return false;
}

function isScroller(el: Element, cs: CSSStyleDeclaration): boolean {
  const scrolls = (o: string) => o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'overlay';
  if (!scrolls(cs.overflowX) && !scrolls(cs.overflowY)) return false;
  return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
}

export class TextMap {
  private items: Item[] = [];
  private staticItems: Item[] = [];
  private dynamicItems: Item[] = [];
  private walker: TreeWalker | null = null;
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
    this.dynFresh = false;
    if (structure) {
      this.state = 'walking';
      this.walker = null;
    } else if (this.state !== 'walking') {
      this.state = 'measuring';
      this.cursor = 0;
      this.next = new Map();
    }
  }

  /** Scrolling moves everything on a page with a transformed root in a way document coordinates cannot express. */
  onScroll(): void {
    if (this.rootTransformed) this.invalidate(false);
  }

  get ready(): boolean {
    return this.state === 'ready' && !this.tooLarge;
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
    };
  }

  /** Does some work on the map until `deadline` (performance.now() value). Returns true when the map is ready. */
  step(deadline: number): boolean {
    const t0 = performance.now();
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

  private startWalk(): void {
    this.walks++;
    this.items = [];
    this.tooLarge = false;
    this.flags = new WeakMap();
    this.rootTransformed = [document.documentElement, document.body].some((el) => getComputedStyle(el).transform !== 'none');
    this.walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (node.nodeType === Node.TEXT_NODE) return node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        const el = node as Element;
        if (SKIP_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
        return getComputedStyle(el).display === 'none' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      },
    });
  }

  private walk(deadline: number): void {
    if (!this.walker) this.startWalk();
    const walker = this.walker!;
    let n = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) {
        const parent = node.parentElement;
        this.items.push({ node, opaque: false, dynamic: parent ? (this.flags.get(parent) ?? false) : false });
      } else {
        const el = node as Element;
        const cs = getComputedStyle(el);
        const parentDynamic = el.parentElement ? (this.flags.get(el.parentElement) ?? false) : false;
        const dynamic = parentDynamic || cs.position === 'fixed' || cs.position === 'sticky' || isScroller(el, cs);
        this.flags.set(el, dynamic);
        if (OPAQUE_TAGS.has(el.tagName) || shadowRootOf(el) || hasGeneratedContent(el)) this.items.push({ node: el, opaque: true, dynamic });
      }
      if (this.items.length > MAX_ITEMS) {
        // Too large to map within a sensible budget: every spot counts as occupied.
        this.tooLarge = true;
        this.state = 'ready';
        this.walker = null;
        this.epoch++;
        return;
      }
      if ((++n & 31) === 0 && performance.now() > deadline) return;
    }
    this.walker = null;
    this.dynamicItems = this.rootTransformed ? this.items : this.items.filter((i) => i.dynamic);
    this.staticItems = this.rootTransformed ? [] : this.items.filter((i) => !i.dynamic);
    this.state = 'measuring';
    this.cursor = 0;
    this.next = new Map();
  }

  // --- measuring -------------------------------------------------------------

  private rectsOf(item: Item): Rect[] {
    const out: Rect[] = [];
    if (item.opaque) {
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
