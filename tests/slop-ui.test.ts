import { describe, expect, it } from 'vitest';
import { SLOP_CSS, SLOP_STYLES, labelFor, normalizeStyle, percent } from '../lib/slop-ui';

describe('slop ui', () => {
  it('offers three styles', () => {
    expect(SLOP_STYLES.map((s) => s.id)).toEqual(['outline', 'slime', 'reticle']);
  });

  it('rounds the score to a percent', () => {
    expect(percent(0.9349)).toBe(93);
    expect(percent(0.935)).toBe(94);
    expect(percent(1)).toBe(100);
  });

  it('labels each style with SLOP and the percent', () => {
    expect(labelFor('outline', 0.93)).toBe('SLOP 93%');
    expect(labelFor('slime', 0.93)).toBe('SLOP · 93%');
    expect(labelFor('reticle', 0.9487)).toBe('SLOP 95%');
  });

  it('normalizes unknown styles to outline', () => {
    expect(normalizeStyle('slime')).toBe('slime');
    expect(normalizeStyle('nope')).toBe('outline');
    expect(normalizeStyle(undefined)).toBe('outline');
  });

  it('never lets a box take pointer events or cover text with a fill other than a faint tint', () => {
    expect(SLOP_CSS).toContain('pointer-events: none');
    expect(SLOP_CSS).toContain('#8b5cf6');
    expect(SLOP_CSS).toMatch(/rgba\(132, 204, 22, 0\.07\)/);
  });
});
