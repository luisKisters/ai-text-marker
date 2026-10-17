// Generates long.html: 200 unique paragraphs of public-domain prose (Austen, Thoreau, Melville, Doyle, Twain).
// Run: node e2e/fixtures/gen-long.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sentences = [
  'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.',
  'I went to the woods because I wished to live deliberately, to front only the essential facts of life.',
  'Call me Ishmael, and let it be said that I had little or no money in my purse.',
  'To Sherlock Holmes she is always the woman, and I have seldom heard him mention her under any other name.',
  'You do not know about me without you have read a book by the name of The Adventures of Tom Sawyer.',
  'The mind of a man is a curious thing, and it will wander where it likes when the evening comes on.',
  'We walked slowly along the river, talking of nothing in particular, while the light failed behind the hills.',
  'There was a great deal of laughter in the house that winter, and not all of it was kind.',
  'He had a way of looking at one that made the simplest question feel like an accusation.',
  'The old clock in the hall struck nine, and the whole household seemed to draw a breath and hold it.',
  'Nobody could say exactly when the quarrel began, though everybody agreed that it had lasted too long.',
  'She kept her letters in a small tin box, and she read them again whenever the weather turned.',
  'The road ran straight for three miles and then lost itself among the poplars, as though it were ashamed.',
  'It rained for six days, and on the seventh the farmers came out to look at what remained of the wheat.',
  'My uncle was a man of few words, and those he had he spent carefully, like coins in a foreign town.',
  'In the evening the lamps were lit, the shutters were closed, and the village settled into its usual quiet.',
];

let seed = 12345;
const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);

const paragraphs = [];
for (let i = 1; i <= 200; i++) {
  const picks = [];
  while (picks.length < 4) {
    const s = sentences[next() % sentences.length];
    if (!picks.includes(s)) picks.push(s);
  }
  paragraphs.push(`<p id="p${i}">Section ${i}. ${picks.join(' ')} Entry number ${i * 7 + 3} closes here.</p>`);
}

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Long fixture</title>
<style>
  body { font: 18px/1.5 Georgia, serif; max-width: 42rem; margin: 2rem auto; padding: 0 1rem; }
  p { margin: 0 0 1.5rem; }
</style>
</head>
<body>
<h1>Long fixture</h1>
${paragraphs.join('\n')}
</body>
</html>
`;
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'long.html'), html);
