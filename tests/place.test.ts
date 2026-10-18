import { describe, expect, it } from 'vitest';
import { chooseLabel, stillFree, type Rect } from '../lib/place';

const viewport = { width: 1100, height: 800 };
const text: Rect = { left: 100, top: 100, right: 600, bottom: 220 };
const none = () => false;
const intersects = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

describe('label placement against the real text', () => {
  it('uses the bottom-right corner inside the box when nothing is there', () => {
    const layout = chooseLabel('slime', 0.9993, text, viewport, none);
    expect(layout).toMatchObject({ spot: 'bottom', size: 'normal', padBottom: 6 });
    expect(layout.label!.right).toBeLessThanOrEqual(text.right + 6);
    expect(layout.label!.bottom).toBeLessThanOrEqual(text.bottom + 6);
  });

  it('moves down into an extra padding row when text sits in the corner spot', () => {
    // the last line reaches the right edge: text fills the band of the last line, nothing below it
    const layout = chooseLabel('slime', 0.9993, text, viewport, (r) => r.top < text.bottom + 1 && r.bottom > text.top);
    expect(layout).toMatchObject({ spot: 'bottom', size: 'normal' });
    expect(layout.padBottom).toBeGreaterThan(25);
    expect(layout.label!.top).toBeGreaterThanOrEqual(text.bottom);
  });

  it('uses the compact badge when only that fits', () => {
    // a neighbour starts 25 px below the text: the normal row is blocked, the compact row is not
    const layout = chooseLabel('slime', 0.9993, text, viewport, (r) => (r.top < text.bottom + 1 && r.bottom > text.top) || r.bottom > text.bottom + 25);
    expect(layout).toMatchObject({ spot: 'bottom', size: 'compact' });
  });

  it('goes to the top-right when the whole bottom edge is covered by text', () => {
    const layout = chooseLabel('outline', 0.99, text, viewport, (r) => r.bottom > text.bottom - 25);
    expect(layout.spot).toBe('top');
  });

  it('puts a compact badge in the right gutter when the box is surrounded by text', () => {
    // text everywhere up to the right edge of the box; the page gutter at the right is free
    const layout = chooseLabel('slime', 0.9993, text, viewport, (r) => r.left < text.right + 3);
    expect(layout.spot).toBe('right');
    expect(layout.size).toBe('compact');
    expect(layout.label!.left).toBeGreaterThan(text.right);
  });

  it('uses the left gutter when the right one is off screen', () => {
    const wide: Rect = { left: 200, top: 100, right: 1090, bottom: 220 };
    const layout = chooseLabel('slime', 0.9993, wide, viewport, (r) => r.right > wide.left - 15);
    expect(layout.spot).toBe('left');
    expect(layout.label!.right).toBeLessThan(wide.left);
  });

  it('draws no label when no spot is free of text, and says so', () => {
    expect(chooseLabel('slime', 0.9993, text, viewport, () => true)).toMatchObject({ spot: 'none' });
  });

  it('never returns a rectangle that touches text (checked with a map of text rects)', () => {
    const neighbours: Rect[] = [
      { left: 90, top: 226, right: 610, bottom: 244 }, // the next line, 6 px below
      { left: 90, top: 70, right: 610, bottom: 94 }, // the line above
    ];
    const hasText = (r: Rect) => neighbours.some((n) => intersects(r, n)) || intersects(r, { left: text.left, top: text.top, right: text.right, bottom: text.bottom });
    const layout = chooseLabel('reticle', 0.9993, text, viewport, hasText);
    if (layout.spot !== 'none') expect(hasText(layout.label!)).toBe(false);
  });

  it('checks a chosen spot again at the block\'s new position', () => {
    const chosen = chooseLabel('slime', 0.9993, text, viewport, none);
    expect(chosen.spot).toBe('bottom');
    // 70 px up the page the same relative spot is under fixed text: it is no longer proven free
    const moved: Rect = { left: text.left, right: text.right, top: text.top - 70, bottom: text.bottom - 70 };
    const fixed: Rect = { left: 0, top: moved.bottom - 25, right: 1100, bottom: moved.bottom + 20 };
    expect(stillFree('slime', 0.9993, text, chosen, viewport, none)).toBe(true);
    expect(stillFree('slime', 0.9993, moved, chosen, viewport, (r) => intersects(r, fixed))).toBe(false);
  });

  it('treats a map that cannot answer as occupied everywhere: no label', () => {
    const unknown = () => true; // what the text map returns until it is built, or for a page it cannot read
    expect(chooseLabel('outline', 0.99, text, viewport, unknown).spot).toBe('none');
  });
});
