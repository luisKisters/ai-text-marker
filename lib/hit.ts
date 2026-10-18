import type { Rect } from './place';

const STEP_X = 8;
const STEP_Y = 5;

/**
 * Returns a function that says whether any text is drawn inside a viewport rectangle. It samples points across the
 * rectangle and asks the browser which text is under each point (`caretRangeFromPoint`), then checks the point against the
 * real line rects of that text node. The overlay never takes pointer events, so it is not in the way of the hit test.
 * Create one probe per render pass: it caches the rects of each text node.
 */
export function createTextProbe(doc: Document): (rect: Rect) => boolean {
  const cache = new Map<Node, DOMRect[]>();
  const rectsOf = (node: Node): DOMRect[] => {
    let rects = cache.get(node);
    if (!rects) {
      const range = doc.createRange();
      range.selectNodeContents(node);
      rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      cache.set(node, rects);
    }
    return rects;
  };
  const width = doc.documentElement.clientWidth;
  const height = doc.documentElement.clientHeight;
  return (rect) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let x = rect.left; x < rect.right; x += STEP_X) xs.push(x);
    xs.push(rect.right);
    for (let y = rect.top; y < rect.bottom; y += STEP_Y) ys.push(y);
    ys.push(rect.bottom);
    for (const y of ys) {
      if (y < 0 || y >= height) continue;
      for (const x of xs) {
        if (x < 0 || x >= width) continue;
        const caret = doc.caretRangeFromPoint(x, y);
        const node = caret?.startContainer;
        if (node?.nodeType !== Node.TEXT_NODE) continue;
        if (rectsOf(node).some((r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1)) return true;
      }
    }
    return false;
  };
}
