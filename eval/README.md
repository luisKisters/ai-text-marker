# Eval data

Used by `pnpm eval` (`scripts/eval.mjs`) to choose the default threshold (calibration only) and to check it on held-out data (validation, modern, web). Results: [`RESULTS.md`](RESULTS.md) and `results.json` (full-precision score for every sample).

## Sets

- `calibration.json`: used to choose the threshold (lowest threshold with at most 5% human false positives). The e2e fixtures come from here.
- `validation.json`: held out. Scored at the frozen threshold. Never used to choose it. It shares no id, no text and no Gutenberg book with the calibration set.

Every sample has `text`, `textSha256` and a `source` record.

| Group | Label | Source | Calibration | Validation |
| --- | --- | --- | --- | --- |
| literary | human | Project Gutenberg plain-text files, different books in each set. `source` has the URL, the SHA-256 of the whole file, character offsets and the SHA-256 of the raw slice. | 13 | 14 |
| modern-human | human | MAGE `valid.csv` / `test.csv`: 6 per human source (Reddit CMV and ELI5, Yelp, XSum, TLDR, WritingPrompts, ROC stories, HellaSwag, SciGen, SQuAD). | 60 | 60 |
| ood-human | human | MAGE `test_ood_set_gpt.csv`: CNN, IMDB, PubMed and DialogSum human texts, 8 per source. | 0 | 24 |
| llm | AI | MAGE `valid.csv` / `test.csv`: 3 per model, rotating through domains. OPT, LLaMA, FLAN-T5, T0, BLOOM, GPT-J, GPT-NeoX, GLM-130B, OpenAI GPT-3.x. | 99 | 99 |
| ood-gpt4 | AI | MAGE `test_ood_set_gpt.csv`: GPT-4 on CNN, IMDB, PubMed and DialogSum prompts, 8 per source. | 0 | 32 |
| claude | AI | Written by Claude (Sonnet 5.5) for this repo, `claude-ai.json`. Split 13 / 13 before any scoring. | 13 | 13 |

## Provenance

- Gutenberg: `eval/sources.json` lists each work, its Gutenberg number and the phrase where the passage starts. `scripts/build-eval.mjs` downloads the file, checks its SHA-256, takes whole paragraphs from the start phrase until the passage has 60 words (cut at a sentence end above 200 words), removes `_` italic marks and collapses whitespace. The offsets and hashes are stored in each sample. Early drafts of this corpus typed passages from memory. The verified text differed in places (for example "improvements" in Smith, "Christian Æra" in Gibbon) and scored very differently, so only fetched text is used now.
- MAGE (`yaful/MAGE`, Apache-2.0, revision pinned in `sources.json`): the script downloads `valid.csv`, `test.csv` and `test_ood_set_gpt.csv`, checks the SHA-256 of each file, and takes rows in file order with 40 to 300 words: the first 6 per human source, the first 3 per model (new domain each time), the first 8 per out-of-distribution source. The selection never looks at a detector score. `source` has the row index.
- `pnpm eval:build` rebuilds both sets from the sources and fails if they differ from the committed files. `pnpm eval:build --update` rewrites them. The unit tests check the SHA-256 of every sample, the split, and that the fixtures use calibration text only.
- The RAID dataset is not used. The detector was fine-tuned on it.

## Limits

- MAGE machine texts mostly come from older, weaker models than today's chat models. "Continuation" texts start with a human prompt and continue with model text.
- MAGE human texts are normalised and short for some sources (stories, reviews, abstracts). Pre-1930 literary prose is the only literary human text.
- The Claude texts come from one model and one session.
- 73 / 98 human samples: one false positive is 1.4% / 1.0%. The intervals are wide.
- Scores come from Node (onnxruntime-node, same int8 weights, same 256-token cut, one text per forward pass). The extension runs the same model on WASM; the logits differ by a few hundredths.

## Modern and web sets (report only)

Added from the detector benchmark (branch `bench/detectors`). They never choose the threshold.

- `modern.json`: 180 AI paragraphs from current chat models, 60 each from Claude Sonnet 5.5, Claude Haiku 5.5 and GPT-6.1 Sol, written through `claude -p` and `codex exec` (one independent call per paragraph, the same 60 seeds, 7 genres and 80 to 200 word targets for each model, a prompt that asks for natural writing), plus 60 human MAGE paragraphs that are not in calibration or validation. `modern/raw.jsonl` keeps the prompt, the raw output and the SHA-256 of both for every paragraph. `modern/manifest.json` has the CLI versions and the file hashes. Built by `scripts/bench/gen-modern.mjs`; it depends on the CLIs, so use the stored `raw.jsonl` instead of regenerating.
- `web-human.json`: 60 raw human paragraphs (Yelp reviews, Reddit post bodies, student essays, CNN articles) from the Hugging Face datasets-server, first rows that pass the length filter, no detector score looked at. Built by `scripts/bench/build-web-human.mjs`. It is a second human pool without MAGE's normalisation.
- Confound: GPT-6.1 Sol writes curly quotes in most paragraphs, and MAGE human text has none. `pnpm eval` also scores the AI text with typographic punctuation folded to ASCII and reports both.
- Limit: the modern AI text is short, clean and was asked to read naturally. It is not the stock-phrase style of the 26 Claude samples in calibration and validation. This is the hard case for any detector.
