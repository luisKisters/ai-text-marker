// Downloads the pinned detector files into public/models/ and copies the ONNX
// Runtime WASM files into public/ort/. Every file is checked against
// scripts/model.lock.json. Run with --update to rewrite the lock (maintainers only).
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lockPath = join(root, 'scripts', 'model.lock.json');
const update = process.argv.includes('--update');

const sha256 = async (path) => {
  const hash = createHash('sha256');
  const { createReadStream } = await import('node:fs');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};

const exists = (path) =>
  stat(path).then(
    () => true,
    () => false,
  );

const lock = JSON.parse(await readFile(lockPath, 'utf8'));
const modelDir = join(root, 'public', 'models', lock.localName);
const ortDir = join(root, 'public', 'ort');

async function ensureFile(dest, expected, fetcher) {
  if (!update && (await exists(dest)) && (await sha256(dest)) === expected) return;
  await mkdir(dirname(dest), { recursive: true });
  await fetcher(dest);
  const actual = await sha256(dest);
  if (update) return actual;
  if (actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${dest}\n  expected ${expected}\n  actual   ${actual}`);
  }
}

for (const file of lock.files) {
  const dest = join(modelDir, file.path);
  const url = `https://huggingface.co/${lock.repo}/resolve/${lock.revision}/${file.path}`;
  const actual = await ensureFile(dest, file.sha256, async (to) => {
    console.log(`download ${url}`);
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url, { redirect: 'follow' });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
        await pipeline(Readable.fromWeb(res.body), createWriteStream(to));
        break;
      } catch (error) {
        if (attempt >= 4) throw error;
        console.warn(`retry ${attempt} for ${url}: ${error}`);
        await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
      }
    }
  });
  if (update) {
    file.sha256 = actual;
    file.size = (await stat(dest)).size;
  }
}

const ortPkg = join(root, 'node_modules', 'onnxruntime-web');
for (const file of lock.runtime.files) {
  const dest = join(ortDir, file.path);
  const actual = await ensureFile(dest, file.sha256, (to) => copyFile(join(ortPkg, 'dist', file.path), to));
  if (update) {
    file.sha256 = actual;
    file.size = (await stat(dest)).size;
  }
}

if (update) {
  lock.runtime.version = JSON.parse(await readFile(join(ortPkg, 'package.json'), 'utf8')).version;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  console.log('lock updated');
} else {
  console.log(`model ok: ${lock.repo}@${lock.revision.slice(0, 7)}`);
}
