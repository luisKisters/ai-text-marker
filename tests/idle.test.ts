import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdleGate } from '../lib/idle';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('IdleGate', () => {
  it('fires after the idle time when no work ran', () => {
    const onIdle = vi.fn();
    const gate = new IdleGate(60_000, onIdle, Date.now);
    gate.arm();
    vi.advanceTimersByTime(59_999);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('never fires while work is running, even when the work outlasts the idle time', () => {
    const onIdle = vi.fn();
    const gate = new IdleGate(60_000, onIdle, Date.now);
    gate.arm();
    vi.advanceTimersByTime(30_000);
    gate.begin();
    vi.advanceTimersByTime(300_000);
    expect(onIdle).not.toHaveBeenCalled();
    expect(gate.isIdle()).toBe(false);
  });

  it('restarts the full idle time after the work ends', () => {
    const onIdle = vi.fn();
    const gate = new IdleGate(60_000, onIdle, Date.now);
    gate.begin();
    vi.advanceTimersByTime(120_000);
    gate.end();
    vi.advanceTimersByTime(59_000);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_500);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('counts overlapping jobs', () => {
    const onIdle = vi.fn();
    const gate = new IdleGate(1_000, onIdle, Date.now);
    gate.begin();
    gate.begin();
    gate.end();
    vi.advanceTimersByTime(5_000);
    expect(onIdle).not.toHaveBeenCalled();
    gate.end();
    vi.advanceTimersByTime(1_100);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('reports not idle right after work, so a close request can be refused', () => {
    const gate = new IdleGate(60_000, () => undefined, Date.now);
    gate.begin();
    gate.end();
    expect(gate.isIdle()).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(gate.isIdle()).toBe(true);
  });
});
