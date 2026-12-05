<p align="center">
  <img src="assets/icon.svg" width="88" height="88" alt="">
</p>

<h1 align="center">AI Text Marker</h1>

<p align="center">
  A Chrome extension that draws a box around text that reads as AI-generated.<br>
  The detector runs on your machine. Page text never leaves the browser.
</p>

<p align="center">
  <img src="assets/screenshot.png" alt="A paragraph written by a model is marked with a green box and a SLOP 99.9% label. The side panel lists the marked block and the marking styles.">
</p>

## Install

1. Download `ai-text-marker-<version>.zip` from [Releases](../../releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.

Works in Chrome and other Chromium browsers. Where there is no side panel (Arc, for example), the toolbar icon opens the same settings as a popup.

## How it works

Visible paragraphs of 40 words or more are scored by a local DeBERTa-v3 model ([`Lukkinen/ai-text-detector`](https://huggingface.co/Lukkinen/ai-text-detector), member `deberta-base-rev2`, 4-bit ONNX, run with [Transformers.js](https://github.com/huggingface/transformers.js)). Blocks at or above the threshold get a box and a `SLOP 93%` label, drawn in an overlay that never changes the page's own layout.

The side panel lists the marked blocks on the current tab and lets you pick a marking style, set the threshold, and turn the extension off globally or per site.

## Accuracy

Treat a mark as a hint, not proof, and an unmarked paragraph as unknown. At the default threshold:

| Text | Marked |
| --- | --- |
| Human writing (held-out sets) | 0–2% |
| Current chat models (Claude, GPT) | about 38% |
| Older models (GPT-3, GPT-4, LLaMA, …) | about 26% |

Short, paraphrased or non-English text is unreliable. The model was trained mostly on academic writing. A lower threshold catches more AI text and flags more human text. Full results and method: [`eval/RESULTS.md`](eval/RESULTS.md), [`eval/README.md`](eval/README.md).

## Privacy

- No network requests at run time. The model ships inside the extension.
- Threshold, style and the on/off switch sync through `chrome.storage.sync`. Disabled sites stay on the device.
- Scores are cached per browser session and cleared when the browser closes.

## Development

Requires Node 22, pnpm and [uv](https://docs.astral.sh/uv/). The model is exported to ONNX at build time and checked against a pinned SHA-256.

```sh
pnpm install
pnpm fetch-model   # export and verify the detector
pnpm build         # .output/chrome-mv3
pnpm test          # unit tests
pnpm e2e           # Playwright, real Chromium
pnpm zip           # release zip
```

Pushing a `v*` tag builds, tests and publishes a release.

## License

[MIT](LICENSE). The detector model is MIT. Instrument Sans is licensed under the [SIL OFL 1.1](public/fonts/InstrumentSans-OFL.txt).
