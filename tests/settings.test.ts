import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, clampThreshold, isActiveOn, isSettingsChange, loadSettings, saveSettings } from '../lib/settings';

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
  it('defaults to threshold 0.94 and enabled', () => {
    expect(DEFAULT_SETTINGS).toEqual({ enabled: true, threshold: 0.94, style: 'outline', disabledSites: [] });
  });

  it('clamps and rounds the threshold', () => {
    expect(clampThreshold(0.2)).toBe(0.5);
    expect(clampThreshold(1)).toBe(0.99);
    expect(clampThreshold(0.8549)).toBe(0.85);
    expect(clampThreshold(Number.NaN)).toBe(0.94);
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
    expect(sync.get).toHaveBeenCalledWith({ enabled: true, threshold: 0.94, style: 'outline' });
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
    expect((await loadSettings()).style).toBe('outline');
    syncStore.style = 'reticle';
    expect((await loadSettings()).style).toBe('reticle');
  });
});
