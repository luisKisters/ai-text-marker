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
- Popup: threshold slider (default 0.85), global on/off switch, "disable on this site" switch, and the number of marked blocks on the tab.
- Colour bands: yellow below 0.90, orange from 0.90, red from 0.95.

## How it works

- Only text blocks with 40 words or more that are in or near the viewport are scored (`IntersectionObserver`). A debounced `MutationObserver` picks up new content.
- Scores are cached by text hash for the browser session.
- Inference runs in an offscreen document: ONNX Runtime Web (WASM, one thread), batches of up to 4 blocks, started from `requestIdleCallback`. The offscreen document closes after 60 s without work.
- Text is cut to the first 256 tokens.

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
- The score is not calibrated across styles. Some human text scores high: in our tests, a passage from Darwin's *Origin of Species* scored 0.845, the opening of *A Tale of Two Cities* 0.850, and a short blog-style paragraph 0.815. LLM-written fixture paragraphs scored 0.92 to 0.94. Do not treat a mark as proof.

## Develop

```
pnpm install
pnpm fetch-model
pnpm typecheck && pnpm lint && pnpm test
pnpm build        # .output/chrome-mv3
pnpm e2e          # Playwright, real Chromium, extension loaded (headed)
pnpm zip          # .output/ai-text-marker-<version>.zip
```

- E2E opens a real Chromium with `--load-extension`. Run it headed on a desktop. On Linux use `xvfb-run -a pnpm e2e`. Set `E2E_HEADLESS=1` for `--headless=new`.
- First run needs `pnpm exec playwright install chromium`.
- Screenshots go to `e2e/artifacts/`.
