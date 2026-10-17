# AI Text Marker

Chrome extension (Manifest V3). It scores the visible text on a page with a small AI-text detector and highlights text above your threshold.

- 100% local. The model ships inside the extension. No request leaves your computer at run time.
- The page DOM does not change. Marks use the CSS Custom Highlight API.
- The UI says "AI-likeness score". It is a statistical estimate, not a verdict.

## Install

1. Download `ai-text-marker-<version>.zip` from [Releases](../../releases).
2. Unzip it.
3. Open `chrome://extensions` and turn on Developer mode.
4. Click "Load unpacked" and select the unzipped folder.

## Use

- Hover a marked block to see its AI-likeness score.
- Popup: threshold slider (default 0.87), global on/off switch, "disable on this site" switch, and the number of marked blocks on the tab.
- Colour bands: yellow below 0.90, orange from 0.90, red from 0.95.
- The popup follows changes made elsewhere (for example on another synced device).

## How it works

- Only text blocks with 40 words or more that are in or near the viewport are scored (`IntersectionObserver`). A debounced `MutationObserver` picks up new content.
- Scores are cached by text hash for the browser session.
- Inference runs in an offscreen document: ONNX Runtime Web (WASM, one thread), batches of up to 4 blocks, started from `requestIdleCallback`. The offscreen document closes after 60 s without work.
- Text is cut to the first 256 tokens.

## Privacy

- Inference is local. Page text never leaves your computer. The extension makes no network request at run time.
- Settings: the threshold and the on/off switch are stored in `chrome.storage.sync`, so Chrome may sync them between your devices. The list of sites you disabled is stored in `chrome.storage.local` and stays on this device.
- Scores are cached by text hash in `chrome.storage.session` and are gone when the browser closes.

## Default threshold

The default (0.87) comes from `pnpm eval`: the lowest threshold with at most 5% human false positives on the corpus in [`eval/`](eval/README.md) (30 human paragraphs, 26 AI paragraphs, AUC 0.978). Per-sample scores are in [`eval/RESULTS.md`](eval/RESULTS.md).

| Threshold | Human false positives | AI paragraphs marked |
| --- | --- | --- |
| 0.80 | 20.0% (6/30) | 92.3% |
| 0.85 | 6.7% (2/30) | 92.3% |
| 0.86 | 6.7% (2/30) | 92.3% |
| **0.87 (default)** | **3.3% (1/30)** | **88.5%** |
| 0.88 | 0.0% (0/30) | 84.6% |
| 0.90 | 0.0% (0/30) | 69.2% |
| 0.92 | 0.0% (0/30) | 38.5% |
| 0.94 | 0.0% (0/30) | 0.0% |

- The model's AI scores top out near 0.94. A threshold above 0.94 marks nothing.
- At the default, the one human paragraph marked is Gibbon's *Decline and Fall* (0.875). The next highest human scores are the Declaration of Independence (0.861), *A Tale of Two Cities* (0.850) and Darwin's *Origin of Species* (0.845).
- With 30 human samples, a measured 3.3% is not a precise rate. Expect more false positives on formal or archaic prose and on text from non-native writers.

## Model and licence

- Model: [`onnx-community/e5-small-lora-ai-generated-detector-ONNX`](https://huggingface.co/onnx-community/e5-small-lora-ai-generated-detector-ONNX), an ONNX export of [`MayZhou/e5-small-lora-ai-generated-detector`](https://huggingface.co/MayZhou/e5-small-lora-ai-generated-detector). It is `intfloat/e5-small` (33M parameters) fine-tuned with LoRA on the [RAID](https://huggingface.co/datasets/liamdugan/raid) dataset. The author reports 89.0% accuracy and 0.976 AUC on its evaluation set.
- Weights used: `onnx/model_quantized.onnx` (int8, 34 MB).
- The revision and the SHA-256 of every file are pinned in [`scripts/model.lock.json`](scripts/model.lock.json). `pnpm fetch-model` downloads the files and checks the hashes. Weights are not committed.
- Licence of the model: MIT (declared on the base model card; the ONNX export repository does not declare one). This extension is also MIT.
- Runtime: [Transformers.js](https://github.com/huggingface/transformers.js) and ONNX Runtime Web (both MIT / Apache-2.0).

## Limits

- Short text is unreliable. Text under about 100 words gives noisy scores. Blocks under 40 words are not scored.
- Text from non-native English writers can give false positives.
- Paraphrased or lightly edited AI text gets through.
- The model is English-focused.
- The score is not calibrated across styles. Formal, archaic or rhetorical human prose scores high (see the table above). Do not treat a mark as proof.

## Develop

```
pnpm install
pnpm fetch-model
pnpm typecheck && pnpm lint && pnpm test
pnpm build        # .output/chrome-mv3
pnpm e2e          # Playwright, real Chromium, extension loaded (headless)
pnpm zip          # .output/ai-text-marker-<version>.zip
pnpm eval         # re-scores eval/ and rewrites eval/results.json and eval/RESULTS.md
```

- E2E runs a real Chromium with `--load-extension` in Chromium's new headless mode. No window opens. Set `E2E_HEADED=1` to show the window (on Linux use `xvfb-run -a`).
- First run needs `pnpm exec playwright install chromium`.
- Screenshots go to `e2e/artifacts/`.
