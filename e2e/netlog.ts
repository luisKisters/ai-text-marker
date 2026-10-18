/** Reads a Chromium `--log-net-log` file and finds requests that leave localhost and the extension. */

interface NetLogEvent {
  type: number;
  params?: { url?: string; initiator?: string };
}

interface NetLog {
  constants: { logEventTypes: Record<string, number> };
  events?: NetLogEvent[];
}

export interface LoggedRequest {
  url: string;
  /** Origin that started the request. "not an origin" means the browser process itself. */
  initiator: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '']);
const LOCAL_PROTOCOLS = new Set([
  'chrome-extension:',
  'data:',
  'blob:',
  'about:',
  'devtools:',
  'chrome:',
  'chrome-untrusted:',
  'file:',
]);

export function isLocalUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return true;
  }
  if (LOCAL_PROTOCOLS.has(url.protocol)) return true;
  return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && LOCAL_HOSTS.has(url.hostname);
}

/** All real requests (URL_REQUEST_START_JOB) in the log. */
export function allRequests(log: NetLog): LoggedRequest[] {
  const startJob = log.constants.logEventTypes.URL_REQUEST_START_JOB;
  const out: LoggedRequest[] = [];
  for (const event of log.events ?? []) {
    if (event.type !== startJob || !event.params?.url) continue;
    out.push({ url: event.params.url, initiator: event.params.initiator ?? 'not an origin' });
  }
  return out;
}

export const BROWSER_INITIATOR = 'not an origin';

/**
 * Requests that left the allowed set. Requests started by the browser process
 * (Chromium sign-in and component updates) are returned separately: no page, worker
 * or extension document started them.
 */
export function externalRequests(log: NetLog): { offenders: LoggedRequest[]; browserInternal: LoggedRequest[] } {
  const offenders: LoggedRequest[] = [];
  const browserInternal: LoggedRequest[] = [];
  for (const request of allRequests(log)) {
    if (isLocalUrl(request.url)) continue;
    if (request.initiator === BROWSER_INITIATOR) browserInternal.push(request);
    else offenders.push(request);
  }
  return { offenders, browserInternal };
}
