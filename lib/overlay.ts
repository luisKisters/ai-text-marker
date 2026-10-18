import { PAD_BOTTOM, PAD_TOP, PAD_X, chooseLabel, stillFree, type Layout } from './place';
import type { TextMap } from './textmap';
import { SLOP_CSS, createBox, setBoxScore, type SlopStyle } from './slop-ui';

export interface BoxRequest {
  key: object;
  /** Viewport rectangle of the block text (union of its line rects). */
  rect: { left: number; top: number; right: number; bottom: number };
  score: number;
  /** For tests: id of the block element. */
  id: string;
}

export interface BoxInfo {
  id: string;
  style: string;
  label: string;
  /** Where the label sits: inside the box (bottom, top), in the page gutter (right, left), nowhere (none: no spot proven free) or not yet (pending: the text map is being built). */
  pos: 'bottom' | 'top' | 'right' | 'left' | 'none' | 'pending' | 'toolarge';
  size: 'normal' | 'compact';
  rect: { x: number; y: number; width: number; height: number };
  labelRect: { x: number; y: number; width: number; height: number };
  /** Computed box-shadow of the box: the ring for Outline and Slime. */
  ring: string;
  background: string;
  pointerEvents: string;
  cornersVisible: boolean;
  gaugeVisible: boolean;
}

/** Everything one pass needs from the marker. */
export interface PassContext {
  map: TextMap;
  /** The map finished its slice for this pass and the dynamic text was measured: labels can be validated. */
  mapReady: boolean;
  /** A modal dialog or a fullscreen element is on screen: draw nothing. */
  suppressed: boolean;
  /** The page has too much text to map: no label is placed (the box stays). */
  tooLarge: boolean;
}

const PENDING: Layout = { spot: 'pending', size: 'compact', padTop: PAD_TOP, padBottom: PAD_BOTTOM };
const TOO_LARGE: Layout = { spot: 'toolarge', size: 'compact', padTop: PAD_TOP, padBottom: PAD_BOTTOM };

interface Entry {
  el: HTMLElement;
  id: string;
}

/**
 * One overlay host in the top layer (a manual popover on <html>) with a closed shadow root. The top layer is positioned
 * against the viewport whatever transform the page puts on <html> or <body>, it never takes pointer events, and the page DOM
 * and layout stay untouched. `update` is the only place that writes.
 */
export class Overlay {
  private host?: HTMLElement;
  private root?: HTMLElement;
  private boxes = new Map<object, Entry>();
  private layouts = new Map<object, { sig: string; epoch: number; layout: Layout }>();
  private style: SlopStyle;

  constructor(style: SlopStyle) {
    this.style = style;
  }

  setStyle(style: SlopStyle): void {
    this.style = style;
    if (this.root) this.root.dataset.style = style;
  }

  /** True for the host element: the marker uses it to ignore its own writes and to notice a removal. */
  owns(node: Node): boolean {
    return node === this.host;
  }

  /** The host was removed from the page: forget it and every box in it. The next `update` builds a new one. */
  reset(): void {
    this.boxes.clear();
    this.layouts.clear();
    this.host = undefined;
    this.root = undefined;
  }

  /**
   * Draws exactly the requested boxes: creates, moves and removes. Called from one batched rAF pass.
   * A label is drawn only where the text map proves the spot free. The choice is checked again on every pass, so a scroll
   * that brings fixed, sticky or scrolling text under a label moves or removes the label. While the map is not ready a box
   * has no label yet ('pending').
   */
  update(requests: BoxRequest[], ctx: PassContext): void {
    if (ctx.suppressed) {
      // A modal dialog or fullscreen content is on top of the page: draw nothing, keep nothing.
      this.clearBoxes();
      if (this.host) this.host.style.display = 'none';
      return;
    }
    if (requests.length === 0 && !this.host) return;
    this.ensure();
    this.host!.style.display = 'block';
    if (!this.host!.matches(':popover-open')) this.showTopLayer();
    // Read phase: everything that asks the page for layout comes before the first write.
    const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
    const origin = this.host!.getBoundingClientRect(); // (0, 0) in the top layer; compensates a transformed containing block otherwise
    const occupied = (r: { left: number; top: number; right: number; bottom: number }) => ctx.map.occupied(r);
    const decided = requests.map((r) => {
      if (ctx.tooLarge) return { r, layout: TOO_LARGE };
      if (!ctx.mapReady) return { r, layout: PENDING };
      const sig = [this.style, r.score.toFixed(6), (r.rect.right - r.rect.left).toFixed(1), (r.rect.bottom - r.rect.top).toFixed(1)].join('|');
      const prev = this.layouts.get(r.key);
      if (prev?.sig === sig && prev.epoch === ctx.map.epoch && prev.layout.spot !== 'none' && stillFree(this.style, r.score, r.rect, prev.layout, viewport, occupied)) {
        return { r, layout: prev.layout };
      }
      const layout = chooseLabel(this.style, r.score, r.rect, viewport, occupied);
      this.layouts.set(r.key, { sig, epoch: ctx.map.epoch, layout });
      return { r, layout };
    });
    // Write phase.
    const seen = new Set<object>();
    for (const { r, layout } of decided) {
      seen.add(r.key);
      let entry = this.boxes.get(r.key);
      if (!entry) {
        const el = createBox(document);
        this.root?.appendChild(el);
        entry = { el, id: r.id };
        this.boxes.set(r.key, entry);
      }
      const left = r.rect.left - PAD_X - origin.left;
      const top = r.rect.top - layout.padTop - origin.top;
      const width = r.rect.right - r.rect.left + PAD_X * 2;
      const height = r.rect.bottom - r.rect.top + layout.padTop + layout.padBottom;
      entry.el.dataset.pos = layout.spot;
      entry.el.dataset.size = layout.size === 'compact' ? 's' : 'm';
      const { style } = entry.el;
      style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
      style.width = `${width.toFixed(1)}px`;
      style.height = `${height.toFixed(1)}px`;
      entry.id = r.id;
      setBoxScore(entry.el, this.style, r.score);
    }
    for (const [key, entry] of this.boxes) {
      if (!seen.has(key)) {
        entry.el.remove();
        this.boxes.delete(key);
        this.layouts.delete(key);
      }
    }
  }

  private clearBoxes(): void {
    for (const entry of this.boxes.values()) entry.el.remove();
    this.boxes.clear();
    this.layouts.clear();
  }

  count(): number {
    return this.boxes.size;
  }

  /** 'shown', 'hidden' (no spot proven free: only the side panel list shows the percent), 'pending' (map not ready) or 'offscreen' (no box now). */
  labelState(key: object): 'shown' | 'hidden' | 'pending' | 'toolarge' | 'offscreen' {
    if (!this.boxes.has(key)) return 'offscreen';
    const spot = this.boxes.get(key)!.el.dataset.pos;
    if (spot === 'pending') return 'pending';
    if (spot === 'toolarge') return 'toolarge';
    return spot === 'none' ? 'hidden' : 'shown';
  }

  describe(): BoxInfo[] {
    return [...this.boxes.values()].map(({ el, id }) => {
      const box = el.getBoundingClientRect();
      const label = el.querySelector<HTMLElement>('.aitm-label')!;
      const labelRect = label.getBoundingClientRect();
      const computed = getComputedStyle(el);
      const corner = el.querySelector<HTMLElement>('.aitm-corner');
      const gauge = el.querySelector<HTMLElement>('.aitm-gauge');
      const pos = el.dataset.pos;
      return {
        id,
        style: this.style,
        label: label.textContent ?? '',
        pos: pos === 'top' || pos === 'right' || pos === 'left' || pos === 'none' || pos === 'pending' || pos === 'toolarge' ? pos : 'bottom',
        size: el.dataset.size === 's' ? 'compact' : 'normal',
        rect: { x: box.x, y: box.y, width: box.width, height: box.height },
        labelRect: { x: labelRect.x, y: labelRect.y, width: labelRect.width, height: labelRect.height },
        ring: computed.boxShadow,
        background: computed.backgroundColor,
        pointerEvents: getComputedStyle(label).pointerEvents,
        cornersVisible: corner ? getComputedStyle(corner).display !== 'none' : false,
        gaugeVisible: gauge ? getComputedStyle(gauge).display !== 'none' : false,
      };
    });
  }

  destroy(): void {
    const host = this.host;
    this.reset();
    host?.remove();
  }

  private ensure(): void {
    if (this.host?.isConnected) return;
    // The host may have been lost (the page removed it or replaced the <html> children): its boxes are gone with it.
    this.boxes.clear();
    this.layouts.clear();
    const host = document.createElement('aitm-overlay');
    host.setAttribute('popover', 'manual');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText =
      'all: initial; display: block; position: fixed; inset: 0; width: 100vw; height: 100vh; margin: 0; padding: 0; border: 0; background: transparent; overflow: visible; z-index: 2147483647; pointer-events: none;';
    const shadow = host.attachShadow({ mode: 'closed' });
    const root = document.createElement('div');
    root.style.cssText = 'position: fixed; inset: 0; overflow: hidden; pointer-events: none;';
    root.dataset.style = this.style;
    shadow.append(root);
    try {
      // A constructed stylesheet is not subject to the page's style-src CSP.
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(SLOP_CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      const style = document.createElement('style');
      style.textContent = SLOP_CSS;
      shadow.prepend(style);
    }
    document.documentElement.appendChild(host);
    this.host = host;
    this.root = root;
    this.showTopLayer();
  }

  private showTopLayer(): void {
    try {
      this.host?.showPopover();
    } catch {
      // No popover support: the host stays a fixed element and `update` compensates for a transformed containing block.
    }
  }
}
