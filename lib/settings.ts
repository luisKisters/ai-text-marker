export interface Settings {
  enabled: boolean;
  threshold: number;
  disabledSites: string[];
}

/** Lowest threshold with at most 5% human false positives on the calibration set (see README and eval/RESULTS.md). */
export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  threshold: 0.94,
  disabledSites: [],
};

export const THRESHOLD_MIN = 0.5;
export const THRESHOLD_MAX = 0.99;

export function clampThreshold(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.threshold;
  return Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, Math.round(value * 100) / 100));
}

/**
 * Threshold and the on/off switch may sync between devices (chrome.storage.sync).
 * The list of sites you disabled is browsing data, so it stays on this device (chrome.storage.local).
 */
export async function loadSettings(): Promise<Settings> {
  const [sync, local] = await Promise.all([
    chrome.storage.sync.get({ enabled: DEFAULT_SETTINGS.enabled, threshold: DEFAULT_SETTINGS.threshold }),
    chrome.storage.local.get({ disabledSites: DEFAULT_SETTINGS.disabledSites }),
  ]);
  return {
    enabled: sync.enabled !== false,
    threshold: clampThreshold(Number(sync.threshold)),
    disabledSites: Array.isArray(local.disabledSites) ? local.disabledSites.map(String) : [],
  };
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  const { disabledSites, ...synced } = patch;
  const writes: Promise<void>[] = [];
  if (Object.keys(synced).length > 0) writes.push(chrome.storage.sync.set(synced));
  if (disabledSites) writes.push(chrome.storage.local.set({ disabledSites }));
  await Promise.all(writes);
}

export function isSettingsChange(changes: Record<string, unknown>, area: string): boolean {
  if (area === 'sync') return 'enabled' in changes || 'threshold' in changes;
  if (area === 'local') return 'disabledSites' in changes;
  return false;
}

export function isActiveOn(settings: Settings, host: string): boolean {
  return settings.enabled && !settings.disabledSites.includes(host);
}
