import { createTextProbe } from './hit';
import { PAD_X, chooseLabel, type Layout, type Rect } from './place';
import { SLOP_CSS, createBox, setBoxScore, type SlopStyle } from './slop-ui';

export interface BoxRequest {
  key: object;
  /** Viewport rectangle of the block text (union of its line rects). */
  rect: Rect;
  score: number;
  /** For tests: id of the block element. */
  id: string;
}

export interface BoxInfo {
  id: string;
  style: string;
  label: string;
  /** Where the label sits: inside the box (bottom, top), in the page gutter (right, left), or nowhere (none). */
  pos: 'bottom' | 'top' | 'right' | 'left' | 'none';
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
  private layouts = new Map<object, { sig: string; layout: Layout }>();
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
   * `generation` changes whenever the page layout may have changed (mutation, resize, load); while it stays the same
   * (scrolling) label placements are reused, so no hit tests run.
   */
  update(requests: BoxRequest[], generation: number): void {
    if (requests.length === 0 && !this.host) return;
    this.ensure();
    // Read phase: everything that asks the page for layout comes before the first write.
    const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
    const origin = this.host!.getBoundingClientRect(); // (0, 0) in the top layer; compensates a transformed containing block otherwise
    let probe: ((r: Rect) => boolean) | undefined;
    const decided: { r: BoxRequest; layout: Layout }[] = requests.map((r) => {
      const width = r.rect.right - r.rect.left;
      const height = r.rect.bottom - r.rect.top;
      const sig = [this.style, r.score.toFixed(6), width.toFixed(1), height.toFixed(1), generation].join('|');
      const cached = this.layouts.get(r.key);
      if (cached?.sig === sig) return { r, layout: cached.layout };
      probe ??= createTextProbe(document);
      const layout = chooseLabel(this.style, r.score, r.rect, viewport, probe);
      this.layouts.set(r.key, { sig, layout });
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

  count(): number {
    return this.boxes.size;
  }

  /** 'shown', 'hidden' (no spot free of text: only the side panel list shows the percent) or 'offscreen' (no box now). */
  labelState(key: object): 'shown' | 'hidden' | 'offscreen' {
    if (!this.boxes.has(key)) return 'offscreen';
    return this.layouts.get(key)?.layout.spot === 'none' ? 'hidden' : 'shown';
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
        pos: pos === 'top' || pos === 'right' || pos === 'left' || pos === 'none' ? pos : 'bottom',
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
    try {
      host.showPopover();
    } catch {
      // No popover support: the host stays a fixed element and `update` compensates for a transformed containing block.
    }
    this.host = host;
    this.root = root;
  }
}
