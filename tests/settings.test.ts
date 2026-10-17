import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, clampThreshold, isActiveOn } from '../lib/settings';

describe('settings', () => {
  it('defaults to threshold 0.85 and enabled', () => {
    expect(DEFAULT_SETTINGS).toEqual({ enabled: true, threshold: 0.85, disabledSites: [] });
  });

  it('clamps and rounds the threshold', () => {
    expect(clampThreshold(0.2)).toBe(0.5);
    expect(clampThreshold(1)).toBe(0.99);
    expect(clampThreshold(0.8549)).toBe(0.85);
    expect(clampThreshold(Number.NaN)).toBe(0.85);
  });

  it('is inactive when globally off or disabled for the host', () => {
    const base = { ...DEFAULT_SETTINGS };
    expect(isActiveOn(base, 'example.com')).toBe(true);
    expect(isActiveOn({ ...base, enabled: false }, 'example.com')).toBe(false);
    expect(isActiveOn({ ...base, disabledSites: ['example.com'] }, 'example.com')).toBe(false);
    expect(isActiveOn({ ...base, disabledSites: ['example.com'] }, 'other.org')).toBe(true);
  });
});
