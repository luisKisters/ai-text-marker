import { describe, expect, it } from 'vitest';
import { externalRequests, isLocalUrl } from '../e2e/netlog';

const log = (events: { url: string; initiator?: string }[]) => ({
  constants: { logEventTypes: { URL_REQUEST_START_JOB: 7 } },
  events: events.map((e) => ({ type: 7, params: e })),
});

describe('netlog check', () => {
  it('accepts localhost, extension and data URLs', () => {
    expect(isLocalUrl('http://localhost:3000/mixed.html')).toBe(true);
    expect(isLocalUrl('chrome-extension://abc/models/x.onnx')).toBe(true);
    expect(isLocalUrl('data:text/plain,hi')).toBe(true);
    expect(isLocalUrl('https://huggingface.co/x')).toBe(false);
    expect(isLocalUrl('https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/x.wasm')).toBe(false);
  });

  it('flags a request from the extension to a remote host', () => {
    const result = externalRequests(
      log([
        { url: 'chrome-extension://abc/ort/x.wasm', initiator: 'chrome-extension://abc' },
        { url: 'https://huggingface.co/model.onnx', initiator: 'chrome-extension://abc' },
        { url: 'https://example.com/', initiator: 'http://localhost:1234' },
        { url: 'https://update.googleapis.com/x', initiator: 'not an origin' },
      ]),
    );
    expect(result.offenders.map((r) => r.url)).toEqual(['https://huggingface.co/model.onnx', 'https://example.com/']);
    expect(result.browserInternal.map((r) => r.url)).toEqual(['https://update.googleapis.com/x']);
  });
});
