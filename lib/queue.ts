/**
 * Keeps at most `max` items. When there are more, the items with the largest `distance` go first
 * (the farthest from the viewport). The kept items stay in their original order.
 */
export function capQueue<T>(items: T[], max: number, distance: (item: T) => number): { kept: T[]; dropped: T[] } {
  if (items.length <= max) return { kept: items, dropped: [] };
  const ranked = items.map((item, index) => ({ item, index, d: distance(item) })).sort((a, b) => a.d - b.d || a.index - b.index);
  const keep = new Set(ranked.slice(0, max).map((r) => r.index));
  const kept: T[] = [];
  const dropped: T[] = [];
  items.forEach((item, index) => (keep.has(index) ? kept : dropped).push(item));
  return { kept, dropped };
}
