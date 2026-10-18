import { SLOP_CSS, createBox, labelFor, setBoxScore, type SlopStyle } from './slop-ui';

export interface BoxRequest {
  key: object;
  /** Viewport rectangle of the block text (union of its line rects). */
  rect: { left: number; top: number; right: number; bottom: number };
  /** Right edge of the text on the first and the last line, to find room for the label next to the text. */
  firstLineRight: number;
  lastLineRight: number;
  /** Free vertical space between the block text and the next element below it (Infinity if nothing follows). */
  gapBelow: number;
  score: number;
  /** For tests: id of the block element. */
  id: string;
}

export interface BoxInfo {
  id: string;
  style: string;
  label: string;
  /** Where the label sits inside the box. */
  pos: 'bottom' | 'top';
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

const PAD_X = 6;
const PAD_TOP = 5;
const PAD_BOTTOM = 6;
const LABEL_INSET = 8;
/** Gap kept between the label and the text next to it. */
const LABEL_GAP = 8;

type Size = 'normal' | 'compact';
/** Label heights. The Slime stamp is rotated 2 degrees, which adds about 4 px to its bounding box (normal size only). */
const heightOf = (size: Size, style: SlopStyle): number => (size === 'compact' ? 13 : style === 'slime' ? 21 : 17);
/** Upper bounds of the label width: characters times the advance (monospace, letter-spacing) plus padding and border. */
const labelWidth = (size: Size, style: SlopStyle, score: number): number =>
  labelFor(style, score).length * (size === 'normal' ? 7.8 : 6.2) + (size === 'normal' ? 22 : 16);

export interface Layout {
  pos: 'bottom' | 'top';
  size: Size;
  padTop: number;
  padBottom: number;
}

/**
 * Decides where the label goes inside the box so that it never lands on text. First fit wins:
 * 1. bottom-right beside the (short) last line, normal size;
 * 2. bottom-right in an extra padding row, when the block is followed by enough free space, normal size;
 * 3. and 4. the same two with the compact label (13 px high) for tight layouts;
 * 5. and 6. top-right beside the first line, normal then compact;
 * 7. last resort: the compact label in an extra bottom row (the box then reaches into the gap below).
 */
export function layoutFor(style: SlopStyle, r: BoxRequest): Layout {
  const beside = (size: Size, lineRight: number) => r.rect.right + PAD_X - LABEL_INSET - labelWidth(size, style, r.score) - lineRight >= LABEL_GAP;
  const row = (size: Size) => ({ pos: 'bottom' as const, size, padTop: PAD_TOP, padBottom: heightOf(size, style) + 7 });
  const rowFits = (size: Size) => r.gapBelow >= heightOf(size, style) + 4;
  for (const size of ['normal', 'compact'] as const) {
    if (beside(size, r.lastLineRight)) return { pos: 'bottom', size, padTop: PAD_TOP, padBottom: PAD_BOTTOM };
    if (rowFits(size)) return row(size);
  }
  for (const size of ['normal', 'compact'] as const) {
    if (beside(size, r.firstLineRight)) return { pos: 'top', size, padTop: PAD_TOP, padBottom: PAD_BOTTOM };
  }
  return row('compact');
}

/**
 * One overlay host on <html> with a closed shadow root. It is fixed, never takes pointer events and holds all boxes,
 * so the page DOM and layout stay untouched. `update` is the only place that writes.
 */
export class Overlay {
  private host?: HTMLElement;
  private root?: HTMLElement;
  private boxes = new Map<object, { el: HTMLElement; id: string }>();
  private style: SlopStyle;

  constructor(style: SlopStyle) {
    this.style = style;
  }

  setStyle(style: SlopStyle): void {
    this.style = style;
    if (this.root) this.root.dataset.style = style;
  }

  /** Draws exactly the requested boxes: creates, moves and removes. Called from one batched rAF pass. */
  update(requests: BoxRequest[]): void {
    if (requests.length === 0 && !this.host) return;
    this.ensure();
    const seen = new Set<object>();
    for (const r of requests) {
      seen.add(r.key);
      let entry = this.boxes.get(r.key);
      if (!entry) {
        const el = createBox(document);
        this.root?.appendChild(el);
        entry = { el, id: r.id };
        this.boxes.set(r.key, entry);
      }
      const layout = layoutFor(this.style, r);
      const left = r.rect.left - PAD_X;
      const top = r.rect.top - layout.padTop;
      const width = r.rect.right - r.rect.left + PAD_X * 2;
      const height = r.rect.bottom - r.rect.top + layout.padTop + layout.padBottom;
      entry.el.dataset.pos = layout.pos;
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
      }
    }
  }

  count(): number {
    return this.boxes.size;
  }

  describe(): BoxInfo[] {
    return [...this.boxes.values()].map(({ el, id }) => {
      const box = el.getBoundingClientRect();
      const label = el.querySelector<HTMLElement>('.aitm-label')!;
      const labelRect = label.getBoundingClientRect();
      const computed = getComputedStyle(el);
      const corner = el.querySelector<HTMLElement>('.aitm-corner');
      const gauge = el.querySelector<HTMLElement>('.aitm-gauge');
      return {
        id,
        style: this.style,
        label: label.textContent ?? '',
        pos: el.dataset.pos === 'top' ? 'top' : 'bottom',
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
    this.boxes.clear();
    this.host?.remove();
    this.host = undefined;
    this.root = undefined;
  }

  private ensure(): void {
    if (this.host?.isConnected) return;
    const host = document.createElement('aitm-overlay');
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; contain: layout style;';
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
    // The host may have been lost (page replaced <html> children): old boxes are gone with it.
    this.boxes.clear();
  }
}
