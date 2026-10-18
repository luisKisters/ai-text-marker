import { labelFor, type SlopStyle } from './slop-ui';

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const PAD_X = 6;
export const PAD_TOP = 5;
export const PAD_BOTTOM = 6;
const LABEL_INSET = 8;
const LABEL_EDGE = 5;
const GUTTER_GAP = 6;
/** The Reticle gauge sits 8 px left of the box, so the left gutter badge keeps further away. */
const GUTTER_GAP_LEFT = 14;
/** Clear space kept around the label. */
const MARGIN = 3;

export type Size = 'normal' | 'compact';
export type Spot = 'bottom' | 'top' | 'right' | 'left' | 'none' | 'pending' | 'toolarge';

export interface Layout {
  spot: Spot;
  size: Size;
  padTop: number;
  padBottom: number;
  /** Predicted label rectangle in viewport coordinates (absent for 'none'). */
  label?: Rect;
}

/** Label heights. The Slime stamp is rotated 2 degrees, which adds about 4 px to its bounding box (normal size only). */
export const heightOf = (size: Size, style: SlopStyle): number => (size === 'compact' ? 13 : style === 'slime' ? 21 : 17);
/** Upper bounds of the label width: characters times the advance (monospace, letter-spacing) plus padding and border. */
export const widthOf = (size: Size, style: SlopStyle, score: number): number =>
  labelFor(style, score).length * (size === 'normal' ? 7.8 : 6.2) + (size === 'normal' ? 22 : 16);

const row = (size: Size, style: SlopStyle) => heightOf(size, style) + 10;

/** All candidate spots, best first, with the label rectangle each one would have (viewport coordinates). */
export function candidates(style: SlopStyle, score: number, text: Rect): Layout[] {
  const boxLeft = text.left - PAD_X;
  const boxRight = text.right + PAD_X;
  const inside = (size: Size, spot: 'bottom' | 'top', padTop: number, padBottom: number): Layout => {
    const w = widthOf(size, style, score);
    const h = heightOf(size, style);
    const right = boxRight - LABEL_INSET;
    const label: Rect =
      spot === 'bottom'
        ? { left: right - w, right, bottom: text.bottom + padBottom - LABEL_EDGE, top: text.bottom + padBottom - LABEL_EDGE - h }
        : { left: right - w, right, top: text.top - padTop + LABEL_EDGE, bottom: text.top - padTop + LABEL_EDGE + h };
    return { spot, size, padTop, padBottom, label };
  };
  const gutter = (side: 'right' | 'left'): Layout => {
    const w = widthOf('compact', style, score);
    const h = heightOf('compact', style);
    const bottom = text.bottom + PAD_BOTTOM - LABEL_EDGE;
    const left = side === 'right' ? boxRight + GUTTER_GAP : boxLeft - GUTTER_GAP_LEFT - w;
    return { spot: side, size: 'compact', padTop: PAD_TOP, padBottom: PAD_BOTTOM, label: { left, right: left + w, bottom, top: bottom - h } };
  };
  return [
    inside('normal', 'bottom', PAD_TOP, PAD_BOTTOM),
    inside('normal', 'bottom', PAD_TOP, row('normal', style)),
    inside('compact', 'bottom', PAD_TOP, PAD_BOTTOM),
    inside('compact', 'bottom', PAD_TOP, row('compact', style)),
    inside('normal', 'top', PAD_TOP, PAD_BOTTOM),
    inside('compact', 'top', PAD_TOP, PAD_BOTTOM),
    gutter('right'),
    gutter('left'),
  ];
}

/**
 * Is this spot proven free? `occupied(rect)` must answer true whenever it cannot prove the rectangle is empty. A gutter badge
 * must also be fully on screen.
 */
function isFree(c: Layout, viewport: { width: number; height: number }, occupied: (r: Rect) => boolean): boolean {
  const r = c.label!;
  if ((c.spot === 'right' || c.spot === 'left') && (r.left < 2 || r.right > viewport.width - 2)) return false;
  return !occupied({ left: r.left - MARGIN, top: r.top - MARGIN, right: r.right + MARGIN, bottom: r.bottom + MARGIN });
}

export const NONE: Layout = { spot: 'none', size: 'compact', padTop: PAD_TOP, padBottom: PAD_BOTTOM };

/**
 * Finds a spot for the label that is proven free of text. First fit wins:
 *   1. to 4.  inside the box at the bottom-right: beside a short last line, or in an extra padding row, normal then compact
 *   5. and 6. inside the box at the top-right, beside the first line
 *   7. and 8. a compact badge in the page gutter, right of the box, then left of it
 *   none      no spot is proven free: no label is drawn, and the percentage shows in the side panel list. The box stays.
 * `occupied` is conservative: anything it cannot prove empty counts as occupied.
 */
export function chooseLabel(style: SlopStyle, score: number, text: Rect, viewport: { width: number; height: number }, occupied: (r: Rect) => boolean): Layout {
  for (const c of candidates(style, score, text)) if (isFree(c, viewport, occupied)) return c;
  return NONE;
}

/** Is a spot chosen earlier still proven free at the block's current position? Run after every scroll. */
export function stillFree(style: SlopStyle, score: number, text: Rect, layout: Layout, viewport: { width: number; height: number }, occupied: (r: Rect) => boolean): boolean {
  if (layout.spot === 'none') return true;
  const c = candidates(style, score, text).find((x) => x.spot === layout.spot && x.size === layout.size && x.padBottom === layout.padBottom);
  return !!c && isFree(c, viewport, occupied);
}
