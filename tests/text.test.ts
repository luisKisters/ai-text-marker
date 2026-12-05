import { describe, expect, it } from 'vitest';
import { aiProbability, countWords, hashText, normalizeText, truncateKeepingEnd } from '../lib/text';

describe('text helpers', () => {
  it('normalizes whitespace', () => {
    expect(normalizeText('  a \n\t b   c ')).toBe('a b c');
  });

  it('counts words on normalized text', () => {
    expect(countWords('')).toBe(0);
    expect(countWords('one two three')).toBe(3);
  });

  it('hashes equal text equally and different text differently', () => {
    expect(hashText('hello world')).toBe(hashText('hello world'));
    expect(hashText('hello world')).not.toBe(hashText('hello worle'));
    expect(hashText('')).not.toBe(hashText(' '));
  });

  it('turns logits into the probability of class 1', () => {
    expect(aiProbability([0, 0])).toBeCloseTo(0.5);
    expect(aiProbability([-3, 3])).toBeGreaterThan(0.99);
    expect(aiProbability([3, -3])).toBeLessThan(0.01);
    expect(aiProbability([1000, 1001])).toBeCloseTo(0.7311, 3);
  });

  it('truncates token ids and keeps the closing special token', () => {
    expect(truncateKeepingEnd([1, 5, 6, 7, 2], 4)).toEqual([1, 5, 6, 2]);
    expect(truncateKeepingEnd([1, 5, 2], 4)).toEqual([1, 5, 2]);
  });
});
