export interface Settings {
  enabled: boolean;
  threshold: number;
  disabledSites: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  threshold: 0.85,
  disabledSites: [],
};

export const THRESHOLD_MIN = 0.5;
export const THRESHOLD_MAX = 0.99;

export function clampThreshold(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.threshold;
  return Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, Math.round(value * 100) / 100));
}

export async function loadSettings(): Promise<Settings> {
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS as unknown as Record<string, unknown>);
  return {
    enabled: stored.enabled !== false,
    threshold: clampThreshold(Number(stored.threshold)),
    disabledSites: Array.isArray(stored.disabledSites) ? stored.disabledSites.map(String) : [],
  };
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  await chrome.storage.sync.set(patch);
}

export function isActiveOn(settings: Settings, host: string): boolean {
  return settings.enabled && !settings.disabledSites.includes(host);
}
