import { describe, expect, it } from 'vitest';
import { isBlankContent } from '../lib/textmap';

describe('generated content that draws nothing', () => {
  it('ignores none, normal and empty strings', () => {
    for (const c of ['', 'none', 'normal', '""', "''"]) expect(isBlankContent(c)).toBe(true);
  });

  it('ignores clearfix whitespace', () => {
    for (const c of ['" "', "' '", '"  "', '" "', '" " " "']) expect(isBlankContent(c)).toBe(true);
  });

  it('keeps real generated text', () => {
    for (const c of ['"."', '"generated text"', '" x "', 'counter(item)', 'attr(data-label)', 'url("a.png")', '"" counter(n)'])
      expect(isBlankContent(c)).toBe(false);
  });
});
