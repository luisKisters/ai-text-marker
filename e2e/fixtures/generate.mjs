// Writes mixed.html, mutations.html, dynamic.html, busy.html, tight.html, dense.html, nested.html, transform.html, scroll.html, hazards.html, bench.html and perf.html (and manifest.json) from eval/calibration.json.
// Fixture paragraphs come from the calibration set only (never validation, modern or web).
//
// Selection rule for AI paragraphs: calibration AI samples of at most 100 words that the detector scores at least 0.5 logit
// above the default threshold (a margin for Node-vs-WASM numeric noise), highest score first. The e2e run tests the
// extension (scoring, marking, side panel), not the detector: at the default threshold the detector marks only part of the
// calibration AI samples (see eval/RESULTS.md), so a random AI sample would often stay unmarked. Detector accuracy is
// measured by `pnpm eval`, not by these fixtures. The 100-word cap keeps the cold scan of mixed.html inside its 5 s budget
// with the 125M-parameter model (mutations.html and the other pages use them as they are). mixed.html is smaller still,
// at most 85 words per paragraph and 3 human + 3 AI paragraphs (the 5 s budget workload): with 100-word paragraphs and a fourth human
// paragraph the cold scan took 4.8 to 5.6 s on a GitHub runner.
// Human paragraphs: two short literary passages (Gutenberg) and the highest-scoring calibration human sample of at most
// 85 words that is at least 0.5 logit below the default threshold, as a hard negative.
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

const logit = (p) => Math.log(p / (1 - p));
const MARGIN = 0.5;
const MAX_WORDS = 100;
const ai = calibration
  .filter((x) => x.label === 'ai' && x.words <= MAX_WORDS && logit(score.get(x.id)) >= logit(threshold) + MARGIN)
  .sort((a, b) => score.get(b.id) - score.get(a.id));
const MIXED_MAX_WORDS = 85;
const shortAi = ai.filter((x) => x.words <= MIXED_MAX_WORDS);
// Best sample, best sample of another family, next best: two model families in the page.
const first = shortAi[0];
const other = shortAi.find((x) => x.family !== first?.family);
const third = shortAi.find((x) => x !== first && x !== other);
const mixedAi = [first, other, third].filter(Boolean);
if (ai.length < 9 || mixedAi.length < 3) throw new Error('need 9 short AI samples, and 3 of them under 85 words from at least 2 families');
const hard = calibration
  .filter((x) => x.label === 'human' && x.words <= MIXED_MAX_WORDS && logit(score.get(x.id)) <= logit(threshold) - MARGIN)
  .sort((a, b) => score.get(b.id) - score.get(a.id))[0];
console.log('mixed AI  :', mixedAi.slice(0, 3).map((s) => `${s.id} ${s.family} ${score.get(s.id).toFixed(5)} ${s.words}w`).join('\n            '));
console.log('hard human :', hard.id, score.get(hard.id).toFixed(5), `${hard.words}w`);

const page = (title, css, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  body { font: 14px/1.5 Georgia, serif; max-width: 62rem; margin: 1rem auto; padding: 0 1rem; }
  h1 { font-size: 1.2rem; margin: 0 0 0.6rem; }
  p { margin: 0 0 1.5em; }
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
body += human('h1', sample('austen_pride_and_prejudice')) + '\n' + aiP('a1', mixedAi[0]) + '\n' + human('h2', sample('bronte_jane_eyre')) + '\n' + aiP('a2', mixedAi[1]) + '\n';
body += human('h3', hard) + '\n' + aiP('a3', mixedAi[2]);
writeFileSync(join(here, 'mixed.html'), page('Mixed fixture', '', body));

// mutations.html: regression page for text removal, whitespace edits, hidden blocks, hidden inline text.
const splitWords = (text, n) => {
  const w = text.split(' ');
  return [w.slice(0, n).join(' '), w.slice(n).join(' ')];
};
const [m6head, m6tail] = splitWords(ai[5].text, 30); // hiding the tail leaves 30 words: below the 40-word minimum
const [m7head, m7tail] = splitWords(ai[6].text, ai[6].text.split(' ').length - 12); // hiding 12 words keeps the paragraph eligible
const mapping = { mixed: { a1: mixedAi[0].id, a2: mixedAi[1].id, a3: mixedAi[2].id, h3: hard.id }, mutations: { m1: ai[3].id, m2: ai[4].id, m3: ai[7].id, m4: ai[8].id, m5: ai[0].id, m6: ai[5].id, m7: ai[6].id }, dynamic: { late: ai[2].id }, perf: { ai: ['pa1','pa2','pa3'], human: ['ph1','ph2','ph3'] }, tight: Object.fromEntries(ai.slice(0, 5).map((s, i) => [`t${i + 1}`, s.id])), busy: { base: ai[1].id, added: ai[0].id } };
writeFileSync(join(here, 'manifest.json'), `${JSON.stringify(mapping, null, 2)}\n`);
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

// tight.html: browser default styles (16 px, line-height normal, 1em paragraph margin). The gap between paragraphs is
// about 17 px, so labels must pick a compact or beside-the-text placement to stay off the neighbours.
const tight = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Tight fixture</title>
<style>body { width: 560px; margin: 8px; }</style>
</head>
<body>
${ai.slice(0, 5).map((s, i) => `<p id="t${i + 1}" data-kind="ai">${esc(s.text)}</p>`).join('\n')}
</body>
</html>
`;
writeFileSync(join(here, 'tight.html'), tight);

// dense.html: zero paragraph margins and justified text, so every paragraph touches the next one.
// nested.html: the same, with every paragraph the last child of its own wrapper, so nothing below it is a sibling.
const six = [
  ['d1', 'ai', mixedAi[0]],
  ['d2', 'human', sample('austen_pride_and_prejudice')],
  ['d3', 'ai', mixedAi[1]],
  ['d4', 'human', sample('bronte_jane_eyre')],
  ['d5', 'ai', mixedAi[2]],
  ['d6', 'human', hard],
];
const para = (id, kind, s) => `<p id="${id}" data-kind="${kind}">${esc(s.text)}</p>`;
writeFileSync(
  join(here, 'dense.html'),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Dense fixture</title>
<style>
  body { width: 520px; margin: 8px; font: 15px/1.2 Georgia, serif; }
  p { margin: 0; padding: 0; text-align: justify; }
</style>
</head>
<body>
${six.map(([id, kind, s]) => para(id, kind, s)).join('\n')}
</body>
</html>
`,
);
writeFileSync(
  join(here, 'nested.html'),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Nested fixture</title>
<style>
  * { margin: 0; padding: 0; }
  body { width: 520px; margin: 8px; font: 15px/1.2 Georgia, serif; }
  p { text-align: justify; }
</style>
</head>
<body>
${six.map(([id, kind, s]) => `<section><div><div>${para(id.replace('d', 'n'), kind, s)}</div></div></section>`).join('\n')}
</body>
</html>
`,
);

// transform.html: ordinary paragraphs; the tests put transforms on <html> and scroll.
writeFileSync(
  join(here, 'transform.html'),
  page('Transform fixture', '  body { min-height: 2600px; }\n', mixedAi.map((s, i) => aiP(`x${i + 1}`, s)).join('\n') + `<div style="height: 1800px"></div>\n`),
);

// perf.html: the workload the cold-scan budget is measured against in real use: six paragraphs of 150 to 200 words
// (about 256 tokens each, the longest the model reads). Rule: the three highest-scoring calibration AI samples of 150 to 200
// words, and the first three calibration literary passages of 150 to 200 words by id. Fixed, not tuned.
const longAi = calibration
  .filter((x) => x.label === 'ai' && x.words >= 150 && x.words <= 200 && logit(score.get(x.id)) >= logit(threshold) + MARGIN)
  .sort((a, b) => score.get(b.id) - score.get(a.id))
  .slice(0, 3);
const longHuman = calibration
  .filter((x) => x.label === 'human' && x.group === 'literary' && x.words >= 150 && x.words <= 200)
  .sort((a, b) => a.id.localeCompare(b.id))
  .slice(0, 3);
if (longAi.length < 3 || longHuman.length < 3) throw new Error('need 3 AI and 3 human samples of 150 to 200 words for perf.html');
const perfBody = longAi.map((a, i) => `${human(`ph${i + 1}`, longHuman[i])}\n${aiP(`pa${i + 1}`, a)}`).join('\n');
writeFileSync(join(here, 'perf.html'), page('Perf fixture', '', perfBody));
const perfWords = [...longHuman, ...longAi].map((x) => x.words);
console.log('perf.html:', perfWords.join(' '), 'words;', longHuman.map((x) => x.id).join(', '), '|', longAi.map((x) => x.id).join(', '));

// scroll.html: ordinary paragraphs with room beside them. The tests add fixed, sticky and scrolling text next to a label and scroll.
writeFileSync(
  join(here, 'scroll.html'),
  page('Scroll fixture', '  body { width: 640px; min-height: 3200px; margin-left: 40px; }\n  p { margin: 0 0 56px; }\n', mixedAi.map((s, i) => aiP(`s${i + 1}`, s)).join('\n') + '<div style="height: 2400px"></div>\n'),
);

// hazards.html: every AI paragraph has a last line that is full width (text-align-last: justify) and is followed, with no
// margin, by something that hides text from the usual probes (each paragraph also has text of its own in its top-right and
// bottom-right corners, so only the row below it could hold a label): an iframe, an open and a closed shadow root, text with
// pointer-events: none, 3 px text, a canvas, a video, an embed, generated (::before) text. The body is nearly as wide as the
// window, so the page gutters are too narrow for a badge. No spot can be proven free: no label may be drawn.
const hazardKinds = [
  ['iframe', '<iframe srcdoc="<p>text inside an iframe</p>" style="display:block;width:100%;height:46px;border:0"></iframe>'],
  ['shadow-open', '<div class="host" data-mode="open" style="display:block;height:46px"></div>'],
  ['shadow-closed', '<div class="host" data-mode="closed" style="display:block;height:46px"></div>'],
  ['pointer-events-none', '<div style="pointer-events:none;height:46px;font:15px/20px Georgia,serif;text-align:justify;text-align-last:justify">text that ignores the pointer, so a hit test never sees it, but it still fills the whole line</div>'],
  ['tiny-text', '<div style="height:46px;font:3px/3px Georgia,serif;overflow:hidden;text-align:justify;text-align-last:justify">tiny text between any two sample points of a coarse probe, tiny text between any two sample points of a coarse probe, tiny text, tiny text, tiny text, tiny text, tiny</div>'],
  ['canvas', '<canvas width="300" height="46" style="display:block;width:100%;height:46px"></canvas>'],
  ['video', '<video style="display:block;width:100%;height:46px"></video>'],
  ['embed', '<embed type="text/plain" style="display:block;width:100%;height:46px">'],
  ['generated', '<div class="gen" style="height:46px;font:15px/20px Georgia,serif"></div>'],
];
const hazardBody = hazardKinds
  .map(([kind, html], i) => `<div class="wrap">${aiP(`z${i + 1}`, ai[i])}<span class="tl">top-right text</span><span class="br">bottom-right text</span></div><div id="hz${i + 1}" data-hazard="${kind}" style="height:46px">${html}</div>`)
  .join('\n');
writeFileSync(
  join(here, 'hazards.html'),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Hazards fixture</title>
<style>
  body { width: 1060px; margin: 8px 20px; font: 15px/1.3 Georgia, serif; }
  p { margin: 0; text-align: justify; text-align-last: justify; }
  /* Text in the top-right and bottom-right corners of every paragraph, outside the paragraph, so the corner spots are never free. */
  .wrap { position: relative; }
  .wrap span { position: absolute; right: 0; width: 170px; text-align: right; font: 12px/16px sans-serif; background: #fff; }
  .wrap .tl { top: 0; }
  .wrap .br { bottom: 0; }
  .gen::before { content: "generated text lives in the stylesheet, not in the DOM"; }
</style>
</head>
<body>
${hazardBody}
<script>
  for (const host of document.querySelectorAll('.host')) {
    const root = host.attachShadow({ mode: host.dataset.mode });
    root.innerHTML = '<p style="margin:0;font:15px/20px Georgia,serif;text-align:justify;text-align-last:justify">text inside a ' + host.dataset.mode + ' shadow root, spread over the whole line so that it reaches the corner</p>';
  }
</script>
</body>
</html>
`,
);
mapping.hazards = Object.fromEntries(hazardKinds.map(([kind], i) => [`z${i + 1}`, kind]));

// bench.html: 1000 one-line paragraphs, 200 of them in the tall test window. Only three different texts, so three model
// calls score the whole page; the benchmark measures the render and collision cost, not the model.
const benchTexts = ai.slice(0, 3);
const benchParas = Array.from({ length: 1000 }, (_, i) => `<p id="b${i + 1}" data-kind="ai">${esc(benchTexts[i % 3].text)}</p>`).join('\n');
writeFileSync(
  join(here, 'bench.html'),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Bench fixture</title>
<style>
  body { width: 2760px; margin: 4px; font: 11px/13px Georgia, serif; }
  p { margin: 0 0 5px; white-space: nowrap; }
</style>
</head>
<body>
${benchParas}
<div id="far" style="margin-top: 40px">far away</div>
</body>
</html>
`,
);
mapping.bench = { texts: benchTexts.map((x) => x.id) };
writeFileSync(join(here, 'manifest.json'), `${JSON.stringify(mapping, null, 2)}\n`);
