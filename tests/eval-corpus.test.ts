import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../lib/settings';
import { normalizeText, countWords } from '../lib/text';

interface Sample {
  id: string;
  text: string;
}
interface Results {
  chosenThreshold: number;
  targetHumanFpr: number;
  humanCount: number;
  aiCount: number;
  samples: { id: string; label: 'human' | 'ai'; score: number }[];
}

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
const human = read<Sample[]>('../eval/human.json');
const ai = read<Sample[]>('../eval/ai.json');
const results = read<Results>('../eval/results.json');

describe('eval corpus', () => {
  it('has at least 20 human and 20 AI paragraphs of 40 words or more', () => {
    expect(human.length).toBeGreaterThanOrEqual(20);
    expect(ai.length).toBeGreaterThanOrEqual(20);
    for (const sample of [...human, ...ai]) expect(countWords(normalizeText(sample.text)), sample.id).toBeGreaterThanOrEqual(40);
  });

  it('has unique ids', () => {
    const ids = [...human, ...ai].map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('eval results', () => {
  it('cover every corpus sample with a full-precision score', () => {
    expect(results.samples).toHaveLength(human.length + ai.length);
    for (const sample of [...human, ...ai]) {
      expect(results.samples.find((r) => r.id === sample.id), sample.id).toBeDefined();
    }
  });

  it('back the default threshold: human false positives stay within the target', () => {
    expect(results.chosenThreshold).toBe(DEFAULT_SETTINGS.threshold);
    const humans = results.samples.filter((s) => s.label === 'human');
    const flagged = humans.filter((s) => s.score >= DEFAULT_SETTINGS.threshold).length;
    expect(flagged / humans.length).toBeLessThanOrEqual(results.targetHumanFpr);
  });
});

describe('e2e fixtures', () => {
  // The fixtures are samples from the evaluated corpus, so the e2e run cannot be tuned by picking easy text.
  const corpus = { human: human.map((s) => normalizeText(s.text)), ai: ai.map((s) => normalizeText(s.text)) };
  const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

  for (const file of readdirSync(new URL('../e2e/fixtures/', import.meta.url)).filter((f) => f.endsWith('.html') && f !== 'long.html')) {
    it(`${file}: every labelled paragraph comes from the corpus`, () => {
      const html = readFileSync(new URL(`../e2e/fixtures/${file}`, import.meta.url), 'utf8');
      const paragraphs = [...html.matchAll(/<p id="[^"]+"[^>]*data-kind="(human|ai)"[^>]*>(.*?)<\/p>/gs)];
      expect(paragraphs.length).toBeGreaterThan(0);
      for (const [, kind, inner] of paragraphs) {
        // Hidden inline spans are test input for the hidden-text regression, not paragraph text.
        const visible = normalizeText(decode((inner ?? '').replace(/<span[^>]*display:none[^>]*>.*?<\/span>/gs, '').replace(/<[^>]+>/g, '')));
        const list = kind === 'ai' ? corpus.ai : corpus.human;
        expect(list.some((text) => text.includes(visible)), `${file}: ${visible.slice(0, 50)}`).toBe(true);
      }
    });
  }
});
