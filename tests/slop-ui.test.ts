import { describe, expect, it } from 'vitest';
import { layoutFor } from '../lib/overlay';
import { DEFAULT_STYLE, SLOP_CSS, SLOP_STYLES, formatPercent, labelFor, normalizeStyle } from '../lib/slop-ui';

describe('slop ui', () => {
  it('offers three styles and defaults to Slime', () => {
    expect(SLOP_STYLES.map((s) => s.id)).toEqual(['outline', 'slime', 'reticle']);
    expect(DEFAULT_STYLE).toBe('slime');
  });

  it('shows a whole percent, and one decimal from 99.5% up, never 100%', () => {
    expect(formatPercent(0.9349)).toBe('93');
    expect(formatPercent(0.935)).toBe('94');
    expect(formatPercent(0.9949)).toBe('99');
    expect(formatPercent(0.9983)).toBe('99.8');
    expect(formatPercent(0.99999)).toBe('99.9');
    expect(formatPercent(1)).toBe('99.9');
  });

  it('labels each style with SLOP and the percent', () => {
    expect(labelFor('outline', 0.93)).toBe('SLOP 93%');
    expect(labelFor('slime', 0.93)).toBe('SLOP · 93%');
    expect(labelFor('reticle', 0.9987)).toBe('SLOP 99.8%');
  });

  it('normalizes unknown styles to the default', () => {
    expect(normalizeStyle('outline')).toBe('outline');
    expect(normalizeStyle('nope')).toBe('slime');
    expect(normalizeStyle(undefined)).toBe('slime');
  });

  it('never lets a box take pointer events or cover text with a fill other than a faint tint', () => {
    expect(SLOP_CSS).toContain('pointer-events: none');
    expect(SLOP_CSS).toContain('#8b5cf6');
    expect(SLOP_CSS).toMatch(/rgba\(132, 204, 22, 0\.07\)/);
  });

  it('puts the label inside the box, not on its edge', () => {
    expect(SLOP_CSS).toMatch(/\.aitm-label \{[^}]*bottom: 5px/);
    expect(SLOP_CSS).not.toMatch(/translateY\(50%\)/);
    expect(SLOP_CSS).not.toMatch(/bottom: -\d/);
  });
});

describe('label placement', () => {
  const base = { key: {}, id: 'p', score: 0.93, rect: { left: 100, top: 100, right: 600, bottom: 220 } };

  it('uses the free space beside a short last line, without extra padding', () => {
    const layout = layoutFor('slime', { ...base, firstLineRight: 600, lastLineRight: 300, gapBelow: 2 });
    expect(layout).toEqual({ pos: 'bottom', size: 'normal', padTop: 5, padBottom: 6 });
  });

  it('adds a padding row when the last line is full and there is free space below', () => {
    const layout = layoutFor('slime', { ...base, firstLineRight: 600, lastLineRight: 600, gapBelow: 40 });
    expect(layout).toMatchObject({ pos: 'bottom', size: 'normal', padBottom: 28 });
    expect(layoutFor('outline', { ...base, firstLineRight: 600, lastLineRight: 600, gapBelow: 30 })).toMatchObject({ size: 'normal', padBottom: 24 });
  });

  it('uses the compact label in a tight gap', () => {
    const layout = layoutFor('slime', { ...base, firstLineRight: 600, lastLineRight: 600, gapBelow: 18 });
    expect(layout).toMatchObject({ pos: 'bottom', size: 'compact', padBottom: 20 });
  });

  it('moves the label to the top-right when the last line is full and the gap below is tiny', () => {
    const layout = layoutFor('slime', { ...base, firstLineRight: 300, lastLineRight: 600, gapBelow: 4 });
    expect(layout).toMatchObject({ pos: 'top', padBottom: 6 });
  });

  it('keeps a compact bottom row as the last resort when nothing else fits', () => {
    const layout = layoutFor('slime', { ...base, firstLineRight: 600, lastLineRight: 600, gapBelow: 4 });
    expect(layout).toMatchObject({ pos: 'bottom', size: 'compact' });
  });

  it('never picks a spot beside text that is too close', () => {
    // 100 px of free space is not enough for a normal label (about 100 px wide) plus the gaps
    const layout = layoutFor('slime', { ...base, firstLineRight: 600, lastLineRight: 500, gapBelow: 2 });
    expect(layout.size === 'compact' || layout.pos === 'top' || layout.padBottom > 6).toBe(true);
  });
});
