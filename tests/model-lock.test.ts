import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface Entry {
  path: string;
  sha256: string;
  size: number;
}

const lock = JSON.parse(readFileSync(new URL('../scripts/model.lock.json', import.meta.url), 'utf8')) as {
  repo: string;
  revision: string;
  files: Entry[];
  runtime: { files: Entry[] };
};

describe('model.lock.json', () => {
  it('pins a full commit revision', () => {
    expect(lock.revision).toMatch(/^[0-9a-f]{40}$/);
  });

  it('has a SHA-256 and size for every file', () => {
    for (const file of [...lock.files, ...lock.runtime.files]) {
      expect(file.sha256, file.path).toMatch(/^[0-9a-f]{64}$/);
      expect(file.size, file.path).toBeGreaterThan(0);
    }
  });

  it('includes the quantized weights', () => {
    expect(lock.files.map((f) => f.path)).toContain('onnx/model_quantized.onnx');
  });
});
