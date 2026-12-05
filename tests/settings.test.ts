import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SLIDER_MAX,
  SLIDER_MIN,
  SLIDER_STEP,
  clampThreshold,
  formatThreshold,
  isActiveOn,
  isSettingsChange,
  loadSettings,
  needsThresholdReset,
  saveSettings,
  sliderToThreshold,
  thresholdToSlider,
} from '../lib/settings';

type Store = Record<string, unknown>;

function area(store: Store) {
  return {
    get: vi.fn(async (defaults: Store) => ({ ...defaults, ...store })),
    set: vi.fn(async (items: Store) => {
      Object.assign(store, items);
    }),
  };
}

let sync: ReturnType<typeof area>;
let local: ReturnType<typeof area>;
let syncStore: Store;
let localStore: Store;

beforeEach(() => {
  syncStore = {};
  localStore = {};
  sync = area(syncStore);
  local = area(localStore);
  vi.stubGlobal('chrome', { storage: { sync, local } });
});

describe('settings', () => {
  it('defaults to threshold 0.93086 and enabled', () => {
    expect(DEFAULT_SETTINGS).toEqual({ enabled: true, threshold: 0.93086, style: 'slime', disabledSites: [] });
  });

  it('clamps and rounds the threshold to five decimals', () => {
    expect(clampThreshold(0.2)).toBe(0.5);
    expect(clampThreshold(1)).toBe(0.99999);
    expect(clampThreshold(0.854944)).toBe(0.85494);
    expect(clampThreshold(0.930864)).toBe(0.93086);
    expect(clampThreshold(Number.NaN)).toBe(0.93086);
  });

  it('maps the slider on the logit axis so thresholds near 1 can be set', () => {
    expect(sliderToThreshold(0)).toBe(0.5);
    expect(sliderToThreshold(SLIDER_MAX)).toBe(0.99999);
    expect(sliderToThreshold(2.6)).toBe(DEFAULT_SETTINGS.threshold);
    // every step of the slider gives a distinct, increasing threshold
    let last = 0;
    for (let x = SLIDER_MIN; x <= SLIDER_MAX + 1e-9; x += SLIDER_STEP) {
      const t = sliderToThreshold(x);
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
    // the default round-trips through the slider
    expect(sliderToThreshold(Math.round(thresholdToSlider(DEFAULT_SETTINGS.threshold) / SLIDER_STEP) * SLIDER_STEP)).toBe(DEFAULT_SETTINGS.threshold);
  });

  it('shows at least two and at most four decimals', () => {
    expect(formatThreshold(0.5)).toBe('0.50');
    expect(formatThreshold(0.87)).toBe('0.87');
    expect(formatThreshold(0.998)).toBe('0.998');
    expect(formatThreshold(0.99999)).toBe('0.99999');
    expect(formatThreshold(0.93086)).toBe('0.93086');
  });

  it('is inactive when globally off or disabled for the host', () => {
    const base = { ...DEFAULT_SETTINGS };
    expect(isActiveOn(base, 'example.com')).toBe(true);
    expect(isActiveOn({ ...base, enabled: false }, 'example.com')).toBe(false);
    expect(isActiveOn({ ...base, disabledSites: ['example.com'] }, 'example.com')).toBe(false);
    expect(isActiveOn({ ...base, disabledSites: ['example.com'] }, 'other.org')).toBe(true);
  });

  it('keeps disabled hostnames out of synced storage', async () => {
    await saveSettings({ disabledSites: ['news.example'] });
    expect(local.set).toHaveBeenCalledWith({ disabledSites: ['news.example'] });
    expect(sync.set).not.toHaveBeenCalled();
    expect(syncStore).toEqual({});
  });

  it('syncs only the threshold, the style and the on/off switch', async () => {
    await saveSettings({ threshold: 0.9, enabled: false, style: 'slime', disabledSites: ['a.example'] });
    expect(sync.set).toHaveBeenCalledWith({ threshold: 0.9, enabled: false, style: 'slime' });
    expect(Object.keys(syncStore).sort()).toEqual(['enabled', 'style', 'threshold']);
    expect(localStore).toEqual({ disabledSites: ['a.example'] });
  });

  it('reads hostnames from local storage and ignores a stale synced list', async () => {
    syncStore.disabledSites = ['stale.example'];
    localStore.disabledSites = ['kept.example'];
    expect((await loadSettings()).disabledSites).toEqual(['kept.example']);
    expect(sync.get).toHaveBeenCalledWith({ enabled: true, threshold: 0.93086, style: 'slime' });
  });

  it('reacts to the right storage areas', () => {
    expect(isSettingsChange({ threshold: {} }, 'sync')).toBe(true);
    expect(isSettingsChange({ style: {} }, 'sync')).toBe(true);
    expect(isSettingsChange({ disabledSites: {} }, 'local')).toBe(true);
    expect(isSettingsChange({ disabledSites: {} }, 'sync')).toBe(false);
    expect(isSettingsChange({ threshold: {} }, 'local')).toBe(false);
    expect(isSettingsChange({ threshold: {} }, 'session')).toBe(false);
  });
});

describe('style setting', () => {
  it('falls back to the default for unknown stored values', async () => {
    syncStore.style = 'rainbow';
    expect((await loadSettings()).style).toBe('slime');
    syncStore.style = 'reticle';
    expect((await loadSettings()).style).toBe('reticle');
  });

  it('resets the stored threshold only on updates from the previous detector', () => {
    expect(needsThresholdReset('0.1.0')).toBe(true);
    expect(needsThresholdReset('0.1.1')).toBe(true);
    expect(needsThresholdReset('0.2.0')).toBe(false);
    expect(needsThresholdReset('0.2.1')).toBe(false);
    expect(needsThresholdReset('1.0.0')).toBe(false);
    expect(needsThresholdReset(undefined)).toBe(false);
  });
});
