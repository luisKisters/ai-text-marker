import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const notes = read('../.github/release-notes.md');
const workflow = read('../.github/workflows/release.yml');
const results = JSON.parse(read('../eval/results.json')) as { modern: { tpr: number } };

describe('release notes', () => {
  it('are passed to the release next to the generated notes', () => {
    expect(workflow).toContain('--notes-file .github/release-notes.md');
    expect(workflow).toContain('--generate-notes');
  });

  it('state the limits', () => {
    // about 11% of modern AI text, from the eval
    expect(Math.round(results.modern.tpr * 100)).toBe(11);
    expect(notes).toMatch(/about 11%/);
    // a real-size cold scan over 5 s
    expect(notes).toMatch(/6\.4 s/);
    expect(notes).toMatch(/longer than 5 s/);
    // a label sometimes missing, with the percent in the side panel
    expect(notes).toMatch(/label is sometimes missing/i);
    expect(notes).toMatch(/side panel/);
  });

  it('give the install steps for Chrome and Arc', () => {
    expect(notes).toContain('chrome://extensions');
    expect(notes).toContain('arc://extensions');
    expect(notes).toMatch(/Load unpacked/);
  });
});
