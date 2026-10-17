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

## Use

- Click the toolbar icon to open the side panel (Chrome Side Panel). It has:
    - the marked count for the current tab
    - a style picker with three live preview cards
    - the threshold slider (default 0.94)
    - the global on/off switch and the "disable on this site" switch
- Every flagged block gets a box around the whole block (union of its line rects) and a label pinned to the bottom-right corner, always visible: `SLOP 93%`. No hover is needed.
- Three styles. Your choice is saved (`chrome.storage.sync`) and applies to all tabs:
    1. Outline: 1.5 px purple (`#8B5CF6`) rounded box, pill label.
    2. Slime: slop-green box with a faint green tint, monospace stamp label `SLOP · 93%`.
    3. Reticle: amber corner brackets, a score gauge on the left edge (filled to the score), notched amber tab label.
- The side panel follows changes made elsewhere (for example on another synced device) and the active tab.

## How it works

- Only text blocks with 40 words or more that are in or near the viewport are scored (`IntersectionObserver`). A debounced `MutationObserver` picks up new content.
- Scores are cached by text hash for the browser session.
- Boxes are repositioned only on scroll, resize, load and DOM mutation, in one batched `requestAnimationFrame` pass that reads all rects first and writes once. There is no per-frame polling: an idle page does no render passes.
- Inference runs in an offscreen document: ONNX Runtime Web (WASM, one thread), batches of up to 4 blocks, started from `requestIdleCallback`. The offscreen document closes after 60 s without work.
- Text is cut to the first 256 tokens.

## Privacy

- Inference is local. Page text never leaves your computer. The extension makes no network request at run time.
- Settings: the threshold, the style and the on/off switch are stored in `chrome.storage.sync`, so Chrome may sync them between your devices. The list of sites you disabled is stored in `chrome.storage.local` and stays on this device.
- Scores are cached by text hash in `chrome.storage.session` and are gone when the browser closes.

## Default threshold and accuracy

The detector is weak outside its training data. Read this before you trust a mark.

The default threshold (0.94) is the lowest threshold with at most 5% human false positives on a **calibration** set. A separate **validation** set was held out and only scored at the frozen threshold. Both sets use public data that is not RAID (the detector was fine-tuned on RAID):

- Human, literary: Project Gutenberg passages (pre-2020, public domain), fetched by script. The script records URL, character offsets and SHA-256. No text is typed by hand. Calibration and validation use different books.
- Human and AI, modern: [MAGE](https://huggingface.co/datasets/yaful/MAGE) (`yaful/MAGE`, Apache-2.0, pinned revision): 10 human sources (Reddit, Yelp, news, stories, abstracts and more) and text from 9 model families: OPT, LLaMA, FLAN-T5, T0, BLOOM, GPT-J, GPT-NeoX, GLM-130B and OpenAI GPT-3.x. The validation set adds MAGE's out-of-distribution GPT-4 set (news, reviews, PubMed abstracts, dialogues) and its human counterparts. MAGE was chosen because it is labelled, covers many model families and domains, and is not RAID. Many of its machine texts are older, weaker models, and its "continuation" texts start with a human prompt.
- AI, Claude: 26 paragraphs written by Claude for this repo (13 in each set).
- Details, limits and the build script: [`eval/README.md`](eval/README.md). Per-sample scores: [`eval/RESULTS.md`](eval/RESULTS.md) and `eval/results.json`.

**Calibration set** (73 human, 112 AI, AUC 0.742). Used to choose the threshold.

| Threshold | Human false positives | AI marked |
| --- | --- | --- |
| 0.80 | 41.1% | 77.7% |
| 0.90 | 19.2% | 50.9% |
| 0.92 | 8.2% | 33.9% |
| 0.93 | 5.5% | 20.5% |
| **0.94 (default)** | **4.1% (3/73)** | **9.8%** |
| 0.95 | 4.1% | 4.5% |

**Validation set** (98 human, 144 AI, AUC 0.869). Held out. Not used to choose the threshold.

| Threshold | Human false positives | AI marked |
| --- | --- | --- |
| 0.80 | 27.6% | 84.7% |
| 0.90 | 9.2% | 55.6% |
| 0.92 | 2.0% | 30.6% |
| 0.93 | 2.0% | 24.3% |
| **0.94 (default)** | **1.0% (1/98)** | **15.3%** |
| 0.95 | 0.0% | 11.8% |

What this means:

- The frozen default holds its false-positive target on the held-out set (1.0%), but it marks only about one in ten AI paragraphs (9.8% calibration, 15.3% validation). Most AI text goes unmarked.
- Lowering the threshold finds more AI text and flags much more human text. At 0.90, human false positives are 19.2% (calibration) and 9.2% (validation).
- At the default, none of the 26 Claude-written paragraphs is marked. They score 0.77 to 0.94. Per model family at 0.94 (validation): GPT-J 67%, OpenAI GPT-3.x 26%, GPT-4 22%, T0 17%, LLaMA 8%, OPT 4%, FLAN-T5 0%.
- Literary human text rarely scores high (0 of 27 passages at the default). Modern human text is the problem: at 0.50 the detector flags 73% of calibration humans.
- The model's AI scores never exceed 0.96 on this data, so thresholds above 0.96 mark nothing on this corpus.
- Sample sizes are small. One false positive in 98 is 1.0%. The 95% interval is roughly 0.03% to 5.6%. Several model families have only 3 samples per set.
- The e2e fixtures come from the calibration set only. Their AI paragraphs are the highest-scoring calibration AI sample of a model family (paragraph-sized, at most 200 words, for `mixed.html`), because the e2e run tests the extension, not the detector (see `e2e/fixtures/generate.mjs`). Do not read the e2e results as accuracy.

## Model and licence

- Model: [`onnx-community/e5-small-lora-ai-generated-detector-ONNX`](https://huggingface.co/onnx-community/e5-small-lora-ai-generated-detector-ONNX), an ONNX export of [`MayZhou/e5-small-lora-ai-generated-detector`](https://huggingface.co/MayZhou/e5-small-lora-ai-generated-detector). It is `intfloat/e5-small` (33M parameters) fine-tuned with LoRA on the [RAID](https://huggingface.co/datasets/liamdugan/raid) dataset. The author reports 89.0% accuracy and 0.976 AUC on its evaluation set.
- Weights used: `onnx/model_quantized.onnx` (int8, 34 MB).
- The revision and the SHA-256 of every file are pinned in [`scripts/model.lock.json`](scripts/model.lock.json). `pnpm fetch-model` downloads the files and checks the hashes. Weights are not committed.
- Licence of the model: MIT (declared on the base model card; the ONNX export repository does not declare one). This extension is also MIT.
- Side panel font: Instrument Sans, SIL Open Font License 1.1 (`public/fonts/InstrumentSans-OFL.txt`). The side panel follows the Calendr design tokens (ink palette, hairlines, soft corners).
- Runtime: [Transformers.js](https://github.com/huggingface/transformers.js) and ONNX Runtime Web (both MIT / Apache-2.0).

## Limits

- Short text is unreliable. Text under about 100 words gives noisy scores. Blocks under 40 words are not scored.
- Text from non-native English writers can give false positives.
- Paraphrased or lightly edited AI text gets through.
- The model is English-focused.
- The score is not calibrated across styles or models. Modern human writing often scores high, and chatty LLM text often scores too low to mark. See the tables above. Do not treat a mark as proof, or an unmarked paragraph as human.

## Develop

```
pnpm install
pnpm fetch-model
pnpm typecheck && pnpm lint && pnpm test
pnpm build        # .output/chrome-mv3
pnpm e2e          # Playwright, real Chromium, extension loaded (headless)
pnpm zip          # .output/ai-text-marker-<version>.zip
pnpm eval:build   # rebuilds eval/calibration.json and eval/validation.json from the pinned sources and checks them
pnpm eval         # scores both sets, rewrites eval/results.json and eval/RESULTS.md
```

- E2E runs a real Chromium with `--load-extension` in Chromium's new headless mode. No window opens. Set `E2E_HEADED=1` to show the window (on Linux use `xvfb-run -a`).
- First run needs `pnpm exec playwright install chromium`.
- Screenshots go to `e2e/artifacts/`.
