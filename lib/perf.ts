const seen = new Set<string>();

/**
 * Records the first time per context that `name` happened, in session storage under `perf:<name>`.
 * The e2e test reads these to print a timeline. Offscreen documents have no storage API,
 * so they ask the background to write the value.
 */
export function mark(name: string): void {
  if (seen.has(name)) return;
  seen.add(name);
  const value = { [`perf:${name}`]: Date.now() };
  if (chrome.storage?.session) chrome.storage.session.set(value).catch(() => undefined);
  else chrome.runtime.sendMessage({ type: 'perf', value }).catch(() => undefined);
}
