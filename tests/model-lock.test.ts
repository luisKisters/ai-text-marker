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
  source: { repo: string; subfolder: string; revision: string; weightsSha256: string; labels: Record<string, string>; aiIndex: number };
  export: { script: string; requirements: string; python: string };
  files: Entry[];
  runtime: { files: Entry[] };
};
const text = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const hex64 = /^[0-9a-f]{64}$/;

describe('model.lock.json', () => {
  it('pins the source to a full commit and to the SHA-256 of its weights', () => {
    expect(lock.source.repo).toBe('Lukkinen/ai-text-detector');
    expect(lock.source.subfolder).toBe('deberta-base-rev2');
    expect(lock.source.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(lock.source.weightsSha256).toMatch(hex64);
    expect(lock.license).toBe('MIT');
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

  it('records the exported 4-bit file by SHA-256 per platform, and its config by one SHA-256', () => {
    const onnx = lock.files.find((f) => f.path === 'onnx/model_q4.onnx')!;
    expect(onnx.from).toBe('export');
    expect(Object.keys(onnx.sha256).sort()).toEqual(['darwin-arm64', 'linux-x64']);
    expect(onnx.size).toBeGreaterThan(200e6);
    expect(onnx.size).toBeLessThan(220e6);
    const config = lock.files.find((f) => f.path === 'config.json')!;
    expect(config.from).toBe('export');
    expect(typeof config.sha256).toBe('string');
  });

  it('has an export script and pinned requirements', () => {
    expect(text(`../${lock.export.script}`)).toContain('MatMulNBitsQuantizer');
    const requirements = text(`../${lock.export.requirements}`).split('\n').filter(Boolean);
    for (const name of ['torch', 'transformers', 'onnx', 'onnxruntime', 'onnx-ir']) {
      expect(requirements.some((line) => line.startsWith(`${name}==`)), name).toBe(true);
    }
    expect(requirements.every((line) => /^[A-Za-z0-9_.-]+(\[.*\])?==\S+$/.test(line))).toBe(true);
  });

  it('is the model the offscreen document and the eval load', () => {
    expect(text('../entrypoints/offscreen/main.ts')).toContain(`MODEL_ID = '${lock.localName}'`);
    expect(text('../entrypoints/offscreen/main.ts')).toContain("dtype: 'q4'");
    expect(text('../scripts/eval.mjs')).toContain("dtype: 'q4'");
  });
});
