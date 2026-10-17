import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../lib/settings';
import { countWords, normalizeText } from '../lib/text';

interface Sample {
  id: string;
  split: 'calibration' | 'validation';
  label: 'human' | 'ai';
  group: string;
  words: number;
  text: string;
  textSha256: string;
  source: Record<string, unknown> & { kind: string };
}
interface Scored {
  id: string;
  label: 'human' | 'ai';
  score: number;
}
interface Results {
  chosenThreshold: number;
  targetHumanFpr: number;
  calibration: { samples: Scored[] };
  validation: { samples: Scored[] };
}

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
const calibration = read<Sample[]>('../eval/calibration.json');
const validation = read<Sample[]>('../eval/validation.json');
const results = read<Results>('../eval/results.json');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe.each([
  ['calibration', calibration],
  ['validation', validation],
] as const)('%s set', (name, set) => {
  it('has at least 20 human and 20 AI paragraphs of 40 words or more', () => {
    expect(set.filter((s) => s.label === 'human').length).toBeGreaterThanOrEqual(20);
    expect(set.filter((s) => s.label === 'ai').length).toBeGreaterThanOrEqual(20);
    for (const s of set) expect(countWords(normalizeText(s.text)), s.id).toBeGreaterThanOrEqual(40);
  });

  it('holds only its own split', () => {
    for (const s of set) expect(s.split, s.id).toBe(name);
  });

  it('has text that matches its recorded SHA-256', () => {
    for (const s of set) expect(sha256(s.text), s.id).toBe(s.textSha256);
  });

  it('records where every sample came from', () => {
    for (const s of set) {
      if (s.label === 'human' && s.group === 'literary') {
        expect(s.source, s.id).toMatchObject({ kind: 'gutenberg', url: expect.stringContaining('gutenberg.org') });
        expect(s.source.fileSha256, s.id).toMatch(/^[0-9a-f]{64}$/);
        expect(s.source.rawSha256, s.id).toMatch(/^[0-9a-f]{64}$/);
        expect(s.source.end as number, s.id).toBeGreaterThan(s.source.start as number);
      } else if (s.source.kind === 'mage') {
        expect(s.source.revision, s.id).toMatch(/^[0-9a-f]{40}$/);
        expect(s.source.fileSha256, s.id).toMatch(/^[0-9a-f]{64}$/);
        expect(s.source.row, s.id).toBeGreaterThanOrEqual(0);
      } else {
        expect(s.source.kind, s.id).toBe('authored');
      }
    }
  });
});

describe('split', () => {
  it('shares no id and no text between calibration and validation', () => {
    const ids = new Set(calibration.map((s) => s.id));
    const texts = new Set(calibration.map((s) => s.text));
    for (const s of validation) {
      expect(ids.has(s.id), s.id).toBe(false);
      expect(texts.has(s.text), s.id).toBe(false);
    }
  });

  it('splits literary human text by work: no Gutenberg file is in both sets', () => {
    const files = (set: Sample[]) => new Set(set.filter((s) => s.source.kind === 'gutenberg').map((s) => s.source.url));
    const inCalibration = files(calibration);
    for (const url of files(validation)) expect(inCalibration.has(url as string), String(url)).toBe(false);
  });

  it('has validation samples from AI sources the calibration set does not contain', () => {
    expect(validation.some((s) => s.group === 'ood-gpt4')).toBe(true);
    expect(calibration.some((s) => s.group === 'ood-gpt4')).toBe(false);
  });
});

describe('eval results', () => {
  it('cover every sample of both sets with a full-precision score', () => {
    for (const [set, scored] of [
      [calibration, results.calibration.samples],
      [validation, results.validation.samples],
    ] as const) {
      expect(scored.map((r) => r.id).sort()).toEqual(set.map((s) => s.id).sort());
    }
  });

  it('back the default threshold: calibration human false positives stay within the target', () => {
    expect(results.chosenThreshold).toBe(DEFAULT_SETTINGS.threshold);
    const humans = results.calibration.samples.filter((s) => s.label === 'human');
    const flagged = humans.filter((s) => s.score >= DEFAULT_SETTINGS.threshold).length;
    expect(flagged / humans.length).toBeLessThanOrEqual(results.targetHumanFpr);
  });

  it('chose the lowest threshold that meets the target, on calibration only', () => {
    const humans = results.calibration.samples.filter((s) => s.label === 'human');
    const lower = Math.round((DEFAULT_SETTINGS.threshold - 0.01) * 100) / 100;
    const flaggedAtLower = humans.filter((s) => s.score >= lower).length;
    expect(flaggedAtLower / humans.length).toBeGreaterThan(results.targetHumanFpr);
  });
});

describe('e2e fixtures', () => {
  // Fixture paragraphs come from the calibration set only, never from the validation set.
  const norm = (list: Sample[], label: string) => list.filter((s) => s.label === label).map((s) => normalizeText(s.text));
  const pool = { human: norm(calibration, 'human'), ai: norm(calibration, 'ai') };
  const held = { human: norm(validation, 'human'), ai: norm(validation, 'ai') };
  const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const files = readdirSync(new URL('../e2e/fixtures/', import.meta.url)).filter((f) => f.endsWith('.html') && f !== 'long.html');

  for (const file of files) {
    it(`${file}: every labelled paragraph is a calibration sample`, () => {
      const html = readFileSync(new URL(`../e2e/fixtures/${file}`, import.meta.url), 'utf8');
      const found: { kind: 'human' | 'ai'; text: string }[] = [];
      for (const [, kind, inner] of html.matchAll(/<p id="[^"]+"[^>]*data-kind="(human|ai)"[^>]*>(.*?)<\/p>/gs)) {
        // Hidden inline spans are test input for the hidden-text regression, not paragraph text.
        const visible = (inner ?? '').replace(/<span[^>]*display:none[^>]*>.*?<\/span>/gs, '').replace(/<[^>]+>/g, '');
        found.push({ kind: kind as 'human' | 'ai', text: normalizeText(decode(visible)) });
      }
      // Paragraphs added by script.
      for (const [, literal] of html.matchAll(/p\.textContent = ("(?:[^"\\]|\\.)*");/g)) {
        found.push({ kind: 'ai', text: normalizeText(JSON.parse(literal ?? '""') as string) });
      }
      expect(found.length).toBeGreaterThan(0);
      for (const { kind, text } of found) {
        expect(pool[kind].some((t) => t.includes(text)), `${file}: ${text.slice(0, 50)}`).toBe(true);
        expect(held[kind].some((t) => t.includes(text)), `${file} uses held-out text: ${text.slice(0, 50)}`).toBe(false);
      }
    });
  }
});
