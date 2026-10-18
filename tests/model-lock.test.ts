import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AI_INDEX } from '../lib/text';

interface Entry {
  path: string;
  from?: 'source' | 'export';
  sha256: string | Record<string, string>;
  size: number;
}

const lock = JSON.parse(readFileSync(new URL('../scripts/model.lock.json', import.meta.url), 'utf8')) as {
  localName: string;
  license: string;
  source: { repo: string; revision: string; weightsSha256: string; labels: Record<string, string>; aiIndex: number };
  export: { script: string; requirements: string; python: string };
  files: Entry[];
  runtime: { files: Entry[] };
};
const text = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const hex64 = /^[0-9a-f]{64}$/;

describe('model.lock.json', () => {
  it('pins the source to a full commit and to the SHA-256 of its weights', () => {
    expect(lock.source.repo).toBe('fakespot-ai/roberta-base-ai-text-detection-v1');
    expect(lock.source.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(lock.source.weightsSha256).toMatch(hex64);
    expect(lock.license).toBe('Apache-2.0');
  });

  it('says which output label means AI, and the code agrees', () => {
    expect(lock.source.labels[String(lock.source.aiIndex)]).toBe('AI');
    expect(lock.source.labels[String(1 - lock.source.aiIndex)]).toBe('Human');
    expect(AI_INDEX).toBe(lock.source.aiIndex);
  });

  it('has a SHA-256 and size for every file', () => {
    for (const file of lock.files) {
      const hashes = typeof file.sha256 === 'string' ? [file.sha256] : Object.values(file.sha256);
      expect(hashes.length, file.path).toBeGreaterThan(0);
      for (const hash of hashes) expect(hash, file.path).toMatch(hex64);
      expect(file.size, file.path).toBeGreaterThan(0);
    }
    for (const file of lock.runtime.files) {
      expect(file.sha256, file.path).toMatch(hex64);
      expect(file.size, file.path).toBeGreaterThan(0);
    }
  });

  it('records the exported int8 file per platform', () => {
    const onnx = lock.files.find((f) => f.path === 'onnx/model_quantized.onnx')!;
    expect(onnx.from).toBe('export');
    expect(typeof onnx.sha256).toBe('object');
    expect(Object.keys(onnx.sha256)).toContain('darwin-arm64');
    expect(onnx.size).toBeGreaterThan(100e6);
    expect(onnx.size).toBeLessThan(140e6);
  });

  it('has an export script and pinned requirements', () => {
    expect(text(`../${lock.export.script}`)).toContain('quantize_dynamic');
    const requirements = text(`../${lock.export.requirements}`).split('\n').filter(Boolean);
    for (const name of ['torch', 'transformers', 'optimum', 'onnx', 'onnxruntime']) {
      expect(requirements.some((line) => line.startsWith(`${name}==`)), name).toBe(true);
    }
    expect(requirements.every((line) => /^[A-Za-z0-9_.-]+(\[.*\])?==\S+$/.test(line))).toBe(true);
  });

  it('is the model the offscreen document and the eval load', () => {
    expect(text('../entrypoints/offscreen/main.ts')).toContain(`MODEL_ID = '${lock.localName}'`);
  });
});
