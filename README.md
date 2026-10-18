# AI Text Marker

Chrome extension (Manifest V3). It scores the visible text on a page with a small AI-text detector and draws a box around every block that scores at or above your threshold.

- 100% local. The model ships inside the extension. No request leaves your computer at run time.
- The page's own DOM and layout do not change. Boxes live in one overlay element (closed shadow root, `pointer-events: none`) on `<html>`.
- The side panel says "AI-likeness score". It is a statistical estimate, not a verdict. The box label says "SLOP" with the same score as a percent.

## Install

1. Download `ai-text-marker-<version>.zip` from [Releases](../../releases).
2. Unzip it.
3. Open `chrome://extensions` and turn on Developer mode.
4. Click "Load unpacked" and select the unzipped folder.

### Install in Arc

1. Download and unzip the release as above.
2. Open `arc://extensions` and turn on Developer mode.
3. Click "Load unpacked" and select the unzipped folder.

Arc may not implement the Chrome side panel API, so the toolbar icon would do nothing there. The extension checks at start-up: if `chrome.sidePanel` is missing or throws, it sets the toolbar icon to open the same page as a popup (about 360 px wide). Arc may print a warning that the `sidePanel` permission is unknown. It can be ignored.

## Use

- Click the toolbar icon to open the side panel (Chrome Side Panel; a popup with the same page in browsers without one, such as Arc). It has:
    - the marked count for the current tab
    - a style picker with three live preview cards
    - the threshold slider (default 0.99826, on a logit axis)
    - the global on/off switch and the "disable on this site" switch
- Every flagged block gets a box around the whole block (union of its line rects) and a label: `SLOP 93%`. No hover is needed.
    - Default label position: inside the box, in its bottom-right corner, beside a short last line.
    - Fallbacks, in this order: the same corner in an extra padding row under the text, the same with a compact label, the top-right corner, a compact badge in the right page gutter, a compact badge in the left gutter.
    - A label is only drawn where the extension can prove the spot is free of text. If it cannot, no label is drawn, the box stays, and the percent is shown in the side panel list (the marked blocks of the tab with their percent).
- Three styles (Slime is the default). Your choice is saved (`chrome.storage.sync`) and applies to all tabs:
    1. Outline: 1.5 px purple (`#8B5CF6`) rounded box, pill label.
    2. Slime (default): slop-green box with a faint green tint, monospace stamp label `SLOP · 93%`.
    3. Reticle: amber corner brackets, a score gauge on the left edge (filled to the score), notched amber tab label.
- The side panel follows changes made elsewhere (for example on another synced device) and the active tab.

## How it works

- Only text blocks with 40 words or more that are in or near the viewport are scored (`IntersectionObserver`). A debounced `MutationObserver` picks up new content.
- Scores are cached by text hash for the browser session.
- The overlay host is a manual popover on `<html>`, so it sits in the browser's top layer: it is positioned against the viewport whatever transform the page puts on `<html>` or `<body>`. If the page removes the host, it is rebuilt in one pass.
- Label placement is conservative. The extension keeps a map of the page: the line rects of every text node (`Range.getClientRects`, so tiny text and `pointer-events: none` text count), and the rects of everything it cannot read: iframes, embeds, objects, video, audio, canvas, form controls and elements with generated (`::before`, `::after`) content. It walks into shadow roots, open and closed (`chrome.dom.openOrClosedShadowRoot`), nested ones included, and maps their real text rects with the same rules, so text that overflows a tiny shadow host is seen. Each root it walks into is watched with its own mutation observer (the page-level observer cannot see into shadow trees), so text added to an existing root later marks the map dirty and the labels are checked again. At most 5,000 roots are watched; the hosts of further roots, and of roots that cannot be read, count as occupied over a band of the viewport around them. A candidate spot is used only if no rect touches it. Anything the map cannot establish counts as occupied: a map that is still being built, an unreadable root, a page with more than 30,000 text nodes or more than 150,000 text rects (then every stored array is released, the page is not mapped again for 3 s, and the side panel says "Page too large to place labels safely").
- The map reuses its geometry. Text rects are kept in document coordinates, so scrolling does not invalidate them. Text under fixed or sticky elements, inside scrolling containers, or on a page with a transformed `<html>` or `<body>` is measured again on every pass, and every label is checked again after every scroll. A change to the page (DOM mutation, resize, load) maps it again. Mapping and measuring run in slices of at most 8 ms per frame; until they finish, boxes have no label yet.
- The overlay draws nothing while a modal dialog or fullscreen content is on screen, and comes back when it closes. The host has `aria-hidden="true"`.
- At most 200 blocks wait to be scored. Beyond that the ones farthest from the viewport are dropped and queued again when the queue is empty.
- Boxes are repositioned only on scroll, resize, load and DOM mutation, in one batched `requestAnimationFrame` pass that reads all rects first and writes once. There is no per-frame polling: an idle page does no render passes.
- Inference runs in an offscreen document: ONNX Runtime Web (WASM, one thread), up to 2 blocks per request (the first box appears after the first paragraph), one text per forward pass, started from `requestIdleCallback`. The offscreen document closes after 60 s without work.
- Text is cut to the first 256 tokens. One paragraph takes about 0.5 s of one CPU thread in WASM (about 0.25 s with the previous 34 MB model); the offscreen document closes when idle.

## Performance

Single WASM thread, one paragraph per forward pass. The cold scan is the time from navigation to every paragraph in view being scored.

| Workload | What it is | Cold scan | Budget |
| --- | --- | --- | --- |
| `mixed.html` (the integration fixture) | 6 paragraphs, 3 human + 3 AI, at most 85 words each | median of three fresh-profile runs: 2.9 s on the author's Mac, 3.9 s on GitHub runners (two runs); earlier single runs on runners took 3.9 to 5.5 s | **5 s: this is the workload the budget covers. e2e asserts the median of three fresh-profile runs** (one run on a shared runner is too noisy) |
| `perf.html` (real-size workload) | 6 paragraphs, 3 human + 3 AI, 150 to 200 words each (about 256 tokens, the longest the model reads) | true cold (first page load in a fresh browser profile: empty caches, model not loaded): **6.3 and 6.5 s** (two runs) on the author's Mac and **6.4 and 6.6 s** on two GitHub runs. Earlier runs that reused a loaded model: 5.9 to 7.3 s (Mac), 2.9 and 4.4 s (two GitHub runs) | not asserted, reported (`e2e/artifacts/perf.json`) |

The budget in `PLAN.md` is for `mixed.html`. A real article paragraph is closer to `perf.html`, and that workload exceeds 5 s in a true cold run on the author's Mac (a busy machine, load average about 6) and on GitHub runners. Timing varies a lot between machines and runs. The first box appears after about 2 to 2.5 s because 2 paragraphs go in each request. The cost is the 125M-parameter model: about 1 s per 256-token paragraph in WASM on one thread. Warm scans (scores cached) take well under 1 s. The previous 34 MB model was about twice as fast and could not find modern AI text at all. Real-size performance is not a release blocker for v0.1.0, and it is disclosed here.

**Render cost** (`bench.html`: 1000 one-line paragraphs, three distinct texts, a 2800 x 3800 window, 214 boxes; `renderBench` in `perf.json`). Placing a label needs the text map, which is built in slices of at most 8 ms per frame.

| Case | Per render pass (average, maximum) | Collision work per pass (maximum) |
| --- | --- | --- |
| 40 scroll passes | 2.0 ms, 2.6 ms (GitHub runner: 5.9 to 6.1 ms, 13.2 ms) | 0.1 ms |
| 20 mutations far from every box (the page is mapped again after each) | 7.5 ms, 10.4 ms (GitHub runner: 11.0 ms, 19.8 to 23.4 ms) | 8.1 ms (runner: 8.3 to 11.7 ms) |

After a mutation the labels of all boxes are pending until the map is rebuilt (about 7 ms of work per rebuild here, spread over a few frames; the labels were back 48 ms after the last mutation); the boxes stay. A reviewer measured 414 ms per pass for 200 boxes with the previous design.

## Privacy

- Inference is local. Page text never leaves your computer. The extension makes no network request at run time.
- Settings: the threshold, the style and the on/off switch are stored in `chrome.storage.sync`, so Chrome may sync them between your devices. The list of sites you disabled is stored in `chrome.storage.local` and stays on this device.
- Scores are cached by text hash in `chrome.storage.session` and are gone when the browser closes.

## Default threshold and accuracy

The detector is weak on text from current chat models. Read this before you trust a mark, or an unmarked paragraph.

The default threshold (0.99826) is the lowest threshold with at most 5% human false positives on a **calibration** set. Nothing else was used to choose it. **Validation**, **modern** and **web** are held out and only scored at the frozen threshold. None of the data is RAID.

| Set | Human | AI | Source |
| --- | --- | --- | --- |
| Calibration | 73: 13 Gutenberg passages, 60 MAGE | 112: 99 MAGE (9 older model families), 13 Claude Sonnet 5.5 paragraphs written for this repo | [`eval/README.md`](eval/README.md) |
| Validation | 98: 14 Gutenberg, 60 MAGE, 24 MAGE out-of-distribution | 144: 99 MAGE, 32 MAGE GPT-4, 13 Claude | same |
| Modern | 60 MAGE (new rows) and 60 raw web paragraphs (Yelp, Reddit, student essays, CNN) | 180: Claude Sonnet 5.5, Claude Haiku 5.5, GPT-6.1 Sol, 60 each | `eval/modern.json`, `eval/web-human.json` |

The modern AI paragraphs were written by the models through `claude -p` and `codex exec` (one call each, same 60 seeds, 7 genres, 80 to 200 words, a prompt that asks for natural writing, not "AI-sounding" writing). The prompt, the raw output and the SHA-256 of each are kept in `eval/modern/raw.jsonl`. They are short and clean: the hard case for any detector.

**Calibration** (AUC 0.772). Used to choose the threshold.

| Threshold | Human false positives | AI marked |
| --- | --- | --- |
| 0.50 | 43.8% | 78.6% |
| 0.90 | 26.0% | 66.1% |
| 0.99 | 12.3% | 50.0% |
| 0.998 | 5.5% | 39.3% |
| **0.99826 (default)** | **2.7% (2/73)** | **38.4%** |
| 0.9995 | 0.0% | 30.4% |

**Validation** (AUC 0.834). Held out. At the frozen 0.99826: human false positives **1.0% (1/98)**, AI marked **48.6%**.

| Group at 0.99826 | Result |
| --- | --- |
| Human, Gutenberg | 0 of 14 marked |
| Human, MAGE | 0 of 60 marked |
| Human, MAGE out-of-distribution (news, reviews, abstracts, dialogues) | 1 of 24 marked (4.2%) |
| AI, GPT-4 (out-of-distribution set) | 81.3% marked |
| AI, OpenAI GPT-3.x | 81.5% |
| AI, Claude Sonnet 5.5 (13 paragraphs written for this repo in a stock-phrase style) | 76.9% |
| AI, GPT-J / GPT-NeoX / LLaMA / OPT / T0 / FLAN-T5 | 67% / 67% / 25% / 11% / 17% / 0% (3 to 27 samples each) |

**Modern** (AI from current chat models). At the frozen 0.99826:

| | Result |
| --- | --- |
| AI marked, all 180 | **11.1%** (19.4% with typographic quotes folded to ASCII) |
| Claude Sonnet 5.5 / Claude Haiku 5.5 / GPT-6.1 Sol | 8.3% / 11.7% / 13.3% (GPT-6.1 Sol: 38.3% with ASCII-folded quotes) |
| Human false positives, MAGE (60) / web (60) | 1.7% / 0.0% |
| AUC, AI vs MAGE humans / vs web humans | 0.614 / 0.797 (ASCII-folded: 0.671 / 0.830) |

| Threshold | Modern AI marked | MAGE human FPR | Web human FPR |
| --- | --- | --- | --- |
| 0.50 | 62.2% | 51.7% | 16.7% |
| 0.90 | 40.6% | 30.0% | 8.3% |
| 0.99 | 20.0% | 8.3% | 5.0% |
| **0.99826 (default)** | **11.1%** | **1.7%** | **0.0%** |
| 0.9995 | 5.0% | 0.0% | 0.0% |

What this means:

- The default holds its false-positive target on every held-out human set (0 to 4.2%). It finds about half of the older-model AI text (48.6% on validation) and only about one in ten paragraphs from current chat models (11.1%). Most modern AI text goes unmarked. The detector is close to chance on it: AUC 0.61 to 0.80.
- Lowering the threshold finds more AI text and flags much more human text. At 0.99 you mark 20% of modern AI text and 8.3% of MAGE humans.
- GPT-6.1 Sol writes curly quotes and the MAGE humans have none. Part of the model's signal on GPT text is that punctuation, not style.
- Scores crowd near 1 (a marked paragraph scores between 0.998 and 0.9999). The side panel slider is therefore on a logit axis, from 0.5 to 0.99999. Labels show one decimal from 99.5% up (`SLOP 99.9%`) and never 100%.
- Sample sizes are small. One false positive in 98 is 1.0%, with a 95% interval of roughly 0.03% to 5.6%. Several model families have only 3 samples.
- The e2e fixtures come from the calibration set only. Their AI paragraphs are the highest-scoring calibration AI samples of at most 100 words, because the e2e run tests the extension, not the detector (see `e2e/fixtures/generate.mjs`). Do not read the e2e results as accuracy.
- Not applied: the model card suggests a `clean_text` helper that strips Markdown. Page text is rendered text, not Markdown, and the thresholds above were measured without it.

## Model and licence

- Model: [`fakespot-ai/roberta-base-ai-text-detection-v1`](https://huggingface.co/fakespot-ai/roberta-base-ai-text-detection-v1), RoBERTa-base (125M parameters) fine-tuned by Fakespot to tell human from AI-generated English text. Licence: **Apache-2.0** (model card and repository metadata). This extension is MIT.
- Output labels (`config.json`): `0` = Human, `1` = AI. The score is the softmax probability of label 1. `scripts/model.lock.json` records the index, `fetch-model` checks it against `config.json`, and a unit test checks that the code uses the same index.
- Shipped file: `onnx/model_quantized.onnx`, int8, **125.4 MB**. The extension zip is about 95 MB (94.6 MB).
- Where it comes from. The source weights are pinned to revision `f9cdb14d1f8b105f597d80fa7b56f20c6ea0e9db` and to the SHA-256 of `model.safetensors`. The int8 file is built, not downloaded: `scripts/export-model/export.py` checks the source hash, exports to ONNX with `optimum`, and quantizes the weights to int8 with `onnxruntime`. Tool versions are pinned in `scripts/export-model/requirements.txt` (Python 3.12). `pnpm fetch-model` runs it when the file is missing (it needs [`uv`](https://docs.astral.sh/uv/); about a minute) and compares the result with the SHA-256 in [`scripts/model.lock.json`](scripts/model.lock.json). The bytes are the same on macOS arm64 (the author's Mac) and Linux x64 (GitHub Actions), and on repeated runs. Weights are not committed.
- A community int8 build of the same model exists, but its scores differ from this export (mean 0.5 logits), so it is not used.
- Side panel font: Instrument Sans, SIL Open Font License 1.1 (`public/fonts/InstrumentSans-OFL.txt`). The side panel follows the Calendr design tokens (ink palette, hairlines, soft corners).
- Runtime: [Transformers.js](https://github.com/huggingface/transformers.js) and ONNX Runtime Web (both MIT / Apache-2.0).

## Limits

- It misses most text from current chat models (11.1% found at the default, see the accuracy section). An unmarked paragraph is not human.
- A mark is not proof. Human text is flagged in 0 to 4.2% of the held-out samples at the default, and in far more at lower thresholds. Formal, rhetorical and non-native English writing is the likely trouble.
- Short text is unreliable. Blocks under 40 words are not scored, and text under about 100 words gives noisy scores.
- Paraphrased or lightly edited AI text gets through.
- The model is English-focused.
- Labels are conservative by design: next to iframes, shadow hosts, canvas, video and generated text, in crowded layouts, and on pages with more than 30,000 text nodes there may be no label. The percent is then in the side panel list (with the reason: no room, or page too large). Text that moves only through a CSS animation or transition, without a scroll or DOM change, is not tracked.
- Each paragraph costs about half a second of one CPU thread. The first scan after the browser starts loads a 125 MB model (about 0.5 s on a fast machine).

## Develop

```
pnpm install
pnpm fetch-model  # needs uv: exports the detector (pinned tools, SHA-256 checked)
pnpm typecheck && pnpm lint && pnpm test
pnpm build        # .output/chrome-mv3
pnpm e2e          # Playwright, real Chromium, extension loaded (headless)
pnpm zip          # .output/ai-text-marker-<version>.zip
pnpm eval:build   # rebuilds eval/calibration.json and eval/validation.json from the pinned sources and checks them
pnpm eval         # scores calibration, validation, modern and web; rewrites eval/results.json and eval/RESULTS.md
```

- E2E runs a real Chromium with `--load-extension` in Chromium's new headless mode. No window opens. Set `E2E_HEADED=1` to show the window (on Linux use `xvfb-run -a`).
- First run needs `pnpm exec playwright install chromium`.
- Screenshots go to `e2e/artifacts/`.
