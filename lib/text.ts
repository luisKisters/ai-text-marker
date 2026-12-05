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

/** Index of the AI class in the model output (config.json id2label: 0 Human, 1 AI). Checked against the lock in tests. */
export const AI_INDEX = 1;

/** Probability of the AI class from two logits. */
export function aiProbability(logits: ArrayLike<number>): number {
  const ai = logits[AI_INDEX] ?? 0;
  const human = logits[1 - AI_INDEX] ?? 0;
  const max = Math.max(human, ai);
  const a = Math.exp(ai - max);
  const h = Math.exp(human - max);
  return a / (a + h);
}

/**
 * Cuts token ids to `max`, keeping the final special token ([SEP]) as the Python tokenizer does. Transformers.js drops it
 * when it truncates, and this model's mean-pooled score moves by up to 3 logits without it.
 */
export function truncateKeepingEnd<T>(ids: readonly T[], max: number): T[] {
  if (ids.length <= max) return [...ids];
  return [...ids.slice(0, max - 1), ids[ids.length - 1]!];
}
