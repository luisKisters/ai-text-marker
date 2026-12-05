// Prepares public/models/<localName>/ and public/ort/ from scripts/model.lock.json.
//   from "source": downloaded from the pinned Hugging Face revision and checked against its SHA-256
//   from "export": built by scripts/export-model/export.py (pinned tool versions, needs `uv` and Python 3.12),
//                  then checked against its SHA-256 (the same bytes on macOS arm64 and Linux x64)
// Weights are not committed. Run with --update to rewrite the hashes in the lock (maintainers only).
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lockPath = join(root, 'scripts', 'model.lock.json');
const update = process.argv.includes('--update');
const platform = `${process.platform}-${process.arch}`;

const sha256 = async (path) => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};
const exists = (path) => stat(path).then(() => true, () => false);

const lock = JSON.parse(await readFile(lockPath, 'utf8'));
const modelDir = join(root, 'public', 'models', lock.localName);
const ortDir = join(root, 'public', 'ort');

/** A file hash is one string. An object keyed by platform is also accepted, for a build output that differs per platform. */
const expectedHash = (file) => (typeof file.sha256 === 'string' ? file.sha256 || undefined : file.sha256?.[platform]);

async function download(url, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
      await pipeline(Readable.fromWeb(res.body), createWriteStream(to));
      return;
    } catch (error) {
      if (attempt >= 4) throw error;
      console.warn(`retry ${attempt} for ${url}: ${error}`);
      await new Promise((r) => setTimeout(r, attempt * 1500));
    }
  }
}

let exported; // directory of one export run, shared by all "export" files
function runExport() {
  if (exported) return exported;
  const venv = join(root, '.venv-export');
  const python = join(venv, 'bin', 'python');
  try {
    execFileSync('uv', ['--version'], { stdio: 'ignore' });
  } catch {
    throw new Error('The detector is exported at build time and needs `uv` (https://docs.astral.sh/uv/). Install it and run again.');
  }
  const run = (args) => execFileSync(args[0], args.slice(1), { stdio: 'inherit', cwd: root });
  return (async () => {
    if (!(await exists(python))) {
      run(['uv', 'venv', '--python', lock.export.python, venv]);
      run(['uv', 'pip', 'install', '--python', python, '--torch-backend', 'cpu', '-r', join(root, lock.export.requirements)]);
    }
    const out = await mkdtemp(join(tmpdir(), 'aitm-export-'));
    console.log('exporting the detector (about a minute) ...');
    run([python, '-I', join(root, lock.export.script), out]);
    exported = out;
    return out;
  })();
}

for (const file of lock.files) {
  const dest = join(modelDir, file.path);
  const expected = expectedHash(file);
  if (!update && expected && (await exists(dest)) && (await sha256(dest)) === expected) continue;
  await mkdir(dirname(dest), { recursive: true });
  if (file.from === 'source') {
    const prefix = lock.source.subfolder ? `${lock.source.subfolder}/` : '';
    const url = `https://huggingface.co/${lock.source.repo}/resolve/${lock.source.revision}/${prefix}${file.path}`;
    console.log(`download ${url}`);
    await download(url, dest);
  } else {
    const dir = await runExport();
    await copyFile(join(dir, file.path), dest);
  }
  const actual = await sha256(dest);
  if (update) {
    if (typeof file.sha256 === 'string') file.sha256 = actual;
    else file.sha256 = { ...file.sha256, [platform]: actual };
    file.size = (await stat(dest)).size;
  } else if (!expected) {
    throw new Error(`No SHA-256 recorded for ${file.path} on ${platform}. The export gave ${actual}. Check the scores, then add it with --update.`);
  } else if (actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${dest}\n  expected ${expected}\n  actual   ${actual}`);
  }
}

// The AI class index in the lock must match the model config (label order is easy to get backwards).
const config = JSON.parse(await readFile(join(modelDir, 'config.json'), 'utf8'));
if (config.id2label?.[String(lock.source.aiIndex)] !== 'AI') {
  throw new Error(`config.json id2label does not put "AI" at index ${lock.source.aiIndex}: ${JSON.stringify(config.id2label)}`);
}

const ortPkg = join(root, 'node_modules', 'onnxruntime-web');
for (const file of lock.runtime.files) {
  const dest = join(ortDir, file.path);
  if (!update && (await exists(dest)) && (await sha256(dest)) === file.sha256) continue;
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(join(ortPkg, 'dist', file.path), dest);
  const actual = await sha256(dest);
  if (update) {
    file.sha256 = actual;
    file.size = (await stat(dest)).size;
  } else if (actual !== file.sha256) {
    throw new Error(`SHA-256 mismatch for ${dest}\n  expected ${file.sha256}\n  actual   ${actual}`);
  }
}

if (update) {
  lock.runtime.version = JSON.parse(await readFile(join(ortPkg, 'package.json'), 'utf8')).version;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  console.log('lock updated');
} else {
  console.log(`model ok: ${lock.source.repo}@${lock.source.revision.slice(0, 7)} (${platform})`);
}
