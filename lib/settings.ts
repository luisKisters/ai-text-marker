import { DEFAULT_STYLE, normalizeStyle, type SlopStyle } from './slop-ui';

export interface Settings {
  enabled: boolean;
  threshold: number;
  style: SlopStyle;
  disabledSites: string[];
}

/** Lowest threshold with at most 1% human false positives on the calibration set (see README and eval/RESULTS.md). */
export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  threshold: 0.93086,
  style: DEFAULT_STYLE,
  disabledSites: [],
};

export const THRESHOLD_MIN = 0.5;
export const THRESHOLD_MAX = 0.99999;

/** Thresholds are probabilities with 5 decimals. */
export function clampThreshold(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.threshold;
  return Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, Math.round(value * 1e5) / 1e5));
}

/**
 * The slider works on the logit axis: 0 is 0.5, 11.5 is 0.99999, in steps of 0.05. Scores of marked text sit between
 * 0.9 and 0.98, where a linear 0.5 to 1 slider would be too coarse.
 */
export const SLIDER_MIN = 0;
export const SLIDER_MAX = 11.5;
export const SLIDER_STEP = 0.05;

export function thresholdToSlider(threshold: number): number {
  const p = clampThreshold(threshold);
  return Math.log(p / (1 - p));
}

export function sliderToThreshold(x: number): number {
  return clampThreshold(1 / (1 + Math.exp(-x)));
}

/** At least two decimals, up to five: 0.50, 0.87, 0.99834. */
export function formatThreshold(threshold: number): string {
  return clampThreshold(threshold).toFixed(5).replace(/0+$/, '').replace(/(\.\d)$/, '$10');
}

/**
 * Threshold, style and the on/off switch may sync between devices (chrome.storage.sync).
 * The list of sites you disabled is browsing data, so it stays on this device (chrome.storage.local).
 */
export async function loadSettings(): Promise<Settings> {
  const [sync, local] = await Promise.all([
    chrome.storage.sync.get({ enabled: DEFAULT_SETTINGS.enabled, threshold: DEFAULT_SETTINGS.threshold, style: DEFAULT_SETTINGS.style }),
    chrome.storage.local.get({ disabledSites: DEFAULT_SETTINGS.disabledSites }),
  ]);
  return {
    enabled: sync.enabled !== false,
    threshold: clampThreshold(Number(sync.threshold)),
    style: normalizeStyle(sync.style),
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
  if (area === 'sync') return 'enabled' in changes || 'threshold' in changes || 'style' in changes;
  if (area === 'local') return 'disabledSites' in changes;
  return false;
}

export function isActiveOn(settings: Settings, host: string): boolean {
  return settings.enabled && !settings.disabledSites.includes(host);
}

/** Versions before this one shipped another detector, whose thresholds mean nothing for the current one. */
export const DETECTOR_CHANGED_IN = '0.2.0';

/** True when an update comes from a version with the previous detector: its stored threshold must be reset. */
export function needsThresholdReset(previousVersion: string | undefined): boolean {
  if (!previousVersion) return false;
  const a = previousVersion.split('.').map(Number);
  const b = DETECTOR_CHANGED_IN.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}
