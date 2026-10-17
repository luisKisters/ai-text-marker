// Writes mixed.html, mutations.html, dynamic.html and busy.html from eval/calibration.json.
// Fixture paragraphs come from the calibration set only (never the validation set).
//
// Selection rule for AI paragraphs: the highest-scoring calibration AI sample of each model family, because the
// e2e run tests the extension (scoring, marking, popup), not the detector. At the default threshold the detector
// marks only about 10% of the calibration AI samples (see eval/RESULTS.md), so a random AI sample would usually
// stay unmarked. Detector accuracy is measured by `pnpm eval`, not by these fixtures.
// mixed.html uses paragraph-sized samples (at most 200 words) so the cold scan stays inside its 5 s budget on a slow CI
// runner. mutations.html takes the rest of the pool.
// Human paragraphs: three literary passages (Gutenberg) and the highest-scoring calibration human sample that is
// still below the default threshold (at most 120 words), as a hard negative.
// Run: node e2e/fixtures/generate.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const calibration = JSON.parse(readFileSync(join(root, 'eval', 'calibration.json'), 'utf8'));
const results = JSON.parse(readFileSync(join(root, 'eval', 'results.json'), 'utf8'));
const threshold = results.chosenThreshold;
const score = new Map(results.calibration.samples.map((s) => [s.id, s.score]));
const byId = new Map(calibration.map((s) => [s.id, s]));

const sample = (id) => {
  const s = byId.get(id);
  if (!s) throw new Error(`not in the calibration set: ${id}`);
  return s;
};
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Best AI sample per family, with a margin above the threshold for Node-vs-WASM numeric noise.
const bestPerFamily = new Map();
for (const s of calibration.filter((x) => x.label === 'ai' && x.group === 'llm')) {
  const best = bestPerFamily.get(s.family);
  if (!best || score.get(s.id) > score.get(best.id)) bestPerFamily.set(s.family, s);
}
const aiPool = [...bestPerFamily.values()].filter((s) => score.get(s.id) >= threshold + 0.005).sort((a, b) => score.get(b.id) - score.get(a.id));
if (aiPool.length < 4) throw new Error('need at least 4 families with an AI sample above the threshold');
const extraAi = calibration
  .filter((x) => x.label === 'ai' && x.group === 'llm' && score.get(x.id) >= threshold + 0.005 && !aiPool.includes(x))
  .sort((a, b) => score.get(b.id) - score.get(a.id));
const ai = [...aiPool, ...extraAi];
const MIXED_MAX_WORDS = 200;
const mixedAi = [];
for (const family of new Set(ai.map((s) => s.family))) {
  const best = ai.filter((s) => s.family === family && s.words <= MIXED_MAX_WORDS).sort((a, b) => score.get(b.id) - score.get(a.id))[0];
  if (best) mixedAi.push(best);
}
mixedAi.sort((a, b) => score.get(b.id) - score.get(a.id));
if (mixedAi.length < 3) throw new Error('need three families with a paragraph-sized AI sample above the threshold');
const hard = calibration
  .filter((x) => x.label === 'human' && x.words <= 120 && score.get(x.id) < threshold - 0.005)
  .sort((a, b) => score.get(b.id) - score.get(a.id))[0];
console.log('mixed AI  :', mixedAi.slice(0, 3).map((s) => `${s.id} ${s.family} ${score.get(s.id).toFixed(4)} ${s.words}w`).join('\n            '));
console.log('AI fixtures:', ai.slice(0, 9).map((s) => `${s.id} ${s.family} ${score.get(s.id).toFixed(4)}`).join('\n            '));
console.log('hard human :', hard.id, score.get(hard.id).toFixed(4));

const page = (title, css, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  body { font: 14px/1.4 Georgia, serif; max-width: 62rem; margin: 1rem auto; padding: 0 1rem; }
  h1 { font-size: 1.2rem; margin: 0 0 0.6rem; }
  p { margin: 0 0 0.8rem; }
${css}</style>
</head>
<body>
<h1>${title}</h1>
${body}</body>
</html>
`;
const human = (id, s) => `<!-- Human: ${s.work ?? s.genre}. ${s.source.kind === 'gutenberg' ? 'Project Gutenberg, public domain' : `MAGE ${s.source.src}`}. Sample ${s.id}. -->\n<p id="${id}" data-kind="human">${esc(s.text)}</p>\n`;
const aiP = (id, s, inner) => `<!-- AI: ${s.family} (${s.model ?? s.group}). Sample ${s.id}, score ${score.get(s.id).toFixed(3)}. -->\n<p id="${id}" data-kind="ai"${inner?.attrs ?? ''}>${inner?.html ?? esc(s.text)}</p>\n`;

// mixed.html
let body = '<p>Short paragraphs stay unscored because they have fewer than forty words.</p>\n\n';
body += human('h1', sample('thoreau_walden')) + '\n' + aiP('a1', mixedAi[0]) + '\n' + human('h2', sample('darwin_origin_of_species')) + '\n' + aiP('a2', mixedAi[1]) + '\n';
body += human('h3', sample('dickens_tale_of_two_cities')) + '\n' + aiP('a3', mixedAi[2]) + '\n' + human('h4', hard);
writeFileSync(join(here, 'mixed.html'), page('Mixed fixture', '', body));

// mutations.html: regression page for text removal, whitespace edits, hidden blocks, hidden inline text.
const splitWords = (text, n) => {
  const w = text.split(' ');
  return [w.slice(0, n).join(' '), w.slice(n).join(' ')];
};
const [m6head, m6tail] = splitWords(ai[5].text, 30); // hiding the tail leaves 30 words: below the 40-word minimum
const [m7head, m7tail] = splitWords(ai[6].text, ai[6].text.split(' ').length - 12); // hiding 12 words keeps the paragraph eligible
let mut = '<!-- Every AI paragraph is a calibration sample. -->\n';
mut += aiP('m1', ai[3]) + aiP('m2', ai[4]);
mut += `<!-- AI, hidden at first. -->\n<p id="m3" class="later" data-kind="ai">${esc(sample(ai[7].id).text)}</p>\n`;
mut += `<!-- AI paragraph with a hidden inline span in front. The hidden literary text must not reach the model. -->\n<p id="m4" data-kind="ai"><span id="hidden-span" style="display:none">${esc(sample('melville_moby_dick').text)}</span>${esc(ai[8].text)}</p>\n`;
mut += aiP('m5', ai[0]);
mut += aiP('m6', ai[5], { html: `${esc(m6head)} <span id="inline-6">${esc(m6tail)}</span>` });
mut += aiP('m7', ai[6], { html: `${esc(m7head)} <span id="inline-7">${esc(m7tail)}</span>` });
writeFileSync(join(here, 'mutations.html'), page('Mutations fixture', '  .later { visibility: hidden; }\n  .later.show { visibility: visible; }\n', mut));

// dynamic.html: an AI paragraph is added two seconds after load.
const [dynHuman] = splitWords(sample('thoreau_walden').text, 60);
const dyn = `<p id="static" data-kind="human">${esc(dynHuman)}</p>
<div id="slot"></div>
<script>
  // Adds an AI paragraph (calibration sample ${ai[2].id}) two seconds after load.
  setTimeout(() => {
    const p = document.createElement('p');
    p.id = 'late';
    p.dataset.kind = 'ai';
    p.textContent = ${JSON.stringify(ai[2].text)};
    document.getElementById('slot').appendChild(p);
  }, 2000);
</script>
`;
writeFileSync(join(here, 'dynamic.html'), page('Dynamic fixture', '', dyn));

// busy.html: an unrelated element is animated every 100 ms. A paragraph is added on request.
const busy = `<p id="base" data-kind="ai">${esc(ai[1].text)}</p>
<div id="spinner" style="display:inline-block">*</div>
<div id="slot"></div>
<script>
  // Transform animation driven from script: an attribute mutation every 100 ms, forever.
  let angle = 0;
  setInterval(() => {
    angle = (angle + 15) % 360;
    document.getElementById('spinner').style.transform = 'rotate(' + angle + 'deg)';
  }, 100);
  window.addParagraph = () => {
    const p = document.createElement('p');
    p.id = 'added';
    p.dataset.kind = 'ai';
    p.textContent = ${JSON.stringify(ai[0].text)};
    document.getElementById('slot').appendChild(p);
  };
</script>
`;
writeFileSync(join(here, 'busy.html'), page('Busy fixture', '', busy));
