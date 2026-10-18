import { describe, expect, it } from 'vitest';
import { capQueue } from '../lib/queue';

describe('capQueue', () => {
  it('keeps everything under the cap', () => {
    const items = [1, 2, 3];
    expect(capQueue(items, 5, (x) => x)).toEqual({ kept: items, dropped: [] });
  });

  it('drops the farthest items first and keeps the original order', () => {
    const items = [{ id: 'a', d: 50 }, { id: 'b', d: 5 }, { id: 'c', d: 900 }, { id: 'd', d: 1 }, { id: 'e', d: 300 }];
    const { kept, dropped } = capQueue(items, 3, (x) => x.d);
    expect(kept.map((x) => x.id)).toEqual(['a', 'b', 'd']);
    expect(dropped.map((x) => x.id)).toEqual(['c', 'e']);
  });

  it('is stable for equal distances', () => {
    const { kept } = capQueue(['x', 'y', 'z'], 2, () => 0);
    expect(kept).toEqual(['x', 'y']);
  });

  it('holds a queue of 250 at 200 and drops the 50 farthest', () => {
    const items = Array.from({ length: 250 }, (_, i) => ({ i, d: Math.abs(i - 125) }));
    const { kept, dropped } = capQueue(items, 200, (x) => x.d);
    expect(kept).toHaveLength(200);
    expect(dropped).toHaveLength(50);
    expect(Math.max(...kept.map((x) => x.d))).toBeLessThanOrEqual(Math.min(...dropped.map((x) => x.d)));
  });
});
