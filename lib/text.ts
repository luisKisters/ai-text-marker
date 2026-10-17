export const MIN_WORDS = 40;

export function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function countWords(text: string): number {
  return text === '' ? 0 : text.split(' ').length;
}

/** cyrb53: fast 53-bit string hash. Used as a cache key, not for security. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + text.length.toString(36);
}

export type Band = 'low' | 'mid' | 'high';

export const BAND_NAMES: Record<Band, string> = {
  low: 'aitm-low',
  mid: 'aitm-mid',
  high: 'aitm-high',
};

export function bandFor(score: number): Band {
  if (score >= 0.95) return 'high';
  if (score >= 0.9) return 'mid';
  return 'low';
}

/** Probability of class 1 (AI-generated) from two logits. */
export function aiProbability(logits: ArrayLike<number>): number {
  const human = logits[0] ?? 0;
  const ai = logits[1] ?? 0;
  const max = Math.max(human, ai);
  const a = Math.exp(ai - max);
  const h = Math.exp(human - max);
  return a / (a + h);
}
