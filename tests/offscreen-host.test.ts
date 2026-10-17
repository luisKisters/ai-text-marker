import { describe, expect, it, vi } from 'vitest';
import { OffscreenHost, type OffscreenDeps } from '../lib/offscreen-host';

/** Fake offscreen document with controllable timing. */
function setup(opts: { idle?: boolean; closeMs?: number } = {}) {
  let exists = true;
  const log: string[] = [];
  const deps: OffscreenDeps = {
    hasDocument: async () => exists,
    createDocument: async () => {
      log.push('create');
      exists = true;
    },
    closeDocument: async () => {
      log.push('close-start');
      await new Promise((resolve) => setTimeout(resolve, opts.closeMs ?? 0));
      exists = false;
      log.push('close-end');
    },
    send: vi.fn(async (message: unknown) => {
      const m = message as { type: string; texts?: string[] };
      if (!exists) throw new Error('Receiving end does not exist');
      if (m.type === 'close-if-idle') return { idle: opts.idle ?? true } as never;
      log.push('score');
      return { scores: (m.texts ?? []).map(() => 0.5) } as never;
    }),
  };
  return { host: new OffscreenHost(deps), deps, log, exists: () => exists };
}

describe('OffscreenHost', () => {
  it('closes an idle document', async () => {
    const { host, exists } = setup();
    await host.closeIfIdle();
    expect(exists()).toBe(false);
  });

  it('does not close when the document says it is not idle', async () => {
    const { host, exists } = setup({ idle: false });
    await host.closeIfIdle();
    expect(exists()).toBe(true);
  });

  it('does not close while a request is running', async () => {
    const { host, deps, exists } = setup();
    let release: () => void = () => undefined;
    (deps.send as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ scores: [0.9] }))),
    );
    const pending = host.score(['text']);
    await vi.waitFor(() => expect(deps.send).toHaveBeenCalledTimes(1));
    await host.closeIfIdle();
    expect(exists()).toBe(true);
    release();
    await expect(pending).resolves.toEqual([0.9]);
  });

  it('a request that arrives during a close waits, then gets a fresh document', async () => {
    const { host, log, exists } = setup({ closeMs: 20 });
    const closing = host.closeIfIdle();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const scores = await host.score(['late request']);
    await closing;
    expect(scores).toEqual([0.5]);
    expect(exists()).toBe(true);
    expect(log).toEqual(['close-start', 'close-end', 'create', 'score']);
  });

  it('retries once when the document disappears between check and send', async () => {
    const { host, deps, log } = setup();
    const send = deps.send as ReturnType<typeof vi.fn>;
    send.mockRejectedValueOnce(new Error('Receiving end does not exist'));
    await expect(host.score(['x'])).resolves.toEqual([0.5]);
    expect(log).toContain('score');
  });
});
