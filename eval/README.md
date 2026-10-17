# Eval corpus

Used by `pnpm eval` (`scripts/eval.mjs`) to pick the default threshold. Results: [`results.json`](results.json) (full-precision score per sample) and [`RESULTS.md`](RESULTS.md).

- `human.json`: 30 paragraphs, all published before 2020 and public domain (US federal works for the three 20th-century speeches). Genres: novels, essays, philosophy, economics, history, political texts, science, psychology, speeches, memoir. Eight of them are formal or academic prose.
- `ai.json`: 26 paragraphs written by an LLM (Claude, 2026) in one session. Styles: business essay, marketing copy, news, academic abstract, technical docs, how-to, review, email, cover letter, fiction, history, encyclopedia, science explainer, blog, travel, recipe, opinion, plain explainers, legal summary, support reply, career advice. Four are written in a plain style without the usual stock phrases.
- The human passages were reproduced from memory of the public-domain texts. Small wording differences from the printed editions are possible.
- The e2e fixtures (`e2e/fixtures/*.html`) only use paragraphs from this corpus. `tests/eval-corpus.test.ts` checks that.

Limits of this corpus:

- All AI samples come from one model family, so they say little about other LLMs.
- The human samples are mostly pre-1930 prose. Modern human writing (blogs, forum posts, news) is under-represented.
- 30 human samples means one false positive is 3.3%. The 95% interval around a 3.3% rate is roughly 0.1% to 17%.
