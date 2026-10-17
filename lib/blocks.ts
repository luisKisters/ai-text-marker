import { MIN_WORDS, countWords, normalizeText } from './text';

const SKIP_SELECTOR =
  'script, style, noscript, template, textarea, input, select, option, button, code, pre, svg, canvas, iframe, [contenteditable=""], [contenteditable="true"], aitm-tooltip';

export interface TextBlock {
  el: Element;
  nodes: Text[];
  text: string;
}

/** Nearest ancestor that lays out as a block, so inline markup stays part of its paragraph. */
export function blockAncestor(start: Element | null, styleCache?: Map<Element, string>): Element | null {
  let el = start;
  while (el && el !== document.body && el !== document.documentElement) {
    let display = styleCache?.get(el);
    if (display === undefined) {
      display = getComputedStyle(el).display;
      styleCache?.set(el, display);
    }
    if (!display.startsWith('inline') && display !== 'contents') return el;
    el = el.parentElement;
  }
  return el;
}

/** Groups the text nodes under `root` by their block ancestor and keeps blocks with enough words. */
export function collectBlocks(root: Node): TextBlock[] {
  const styleCache = new Map<Element, string>();
  const groups = new Map<Element, Text[]>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || node.nodeValue.trim() === '') return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent || parent.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const block = blockAncestor(node.parentElement, styleCache);
    if (!block) continue;
    const list = groups.get(block);
    if (list) list.push(node as Text);
    else groups.set(block, [node as Text]);
  }
  const blocks: TextBlock[] = [];
  for (const [el, nodes] of groups) {
    const text = normalizeText(nodes.map((node) => node.data).join(''));
    if (countWords(text) >= MIN_WORDS) blocks.push({ el, nodes, text });
  }
  return blocks;
}

export function isRendered(el: Element): boolean {
  return el.checkVisibility({ checkVisibilityCSS: true, contentVisibilityAuto: true });
}
