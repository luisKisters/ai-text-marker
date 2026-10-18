## AI Text Marker

Chrome extension (Manifest V3). It scores the visible text on a page with a local AI-text detector and draws a labelled box (`SLOP 93%`) around every block that scores at or above your threshold. Everything runs on your computer. No network calls at run time.

### Read this first: what it can and cannot do

- **It finds only about 11% of AI text from current chat models** (Claude Sonnet 5.5, Claude Haiku 5.5, GPT-6.1 Sol) at the default threshold, with 0 to 4% false positives on the held-out human sets. It finds about half of the text from older models. An unmarked paragraph is not human, and a mark is not proof. Numbers per set are in the README.
- **A real-size cold scan takes longer than 5 s.** Six paragraphs of 150 to 200 words took 6.4 s in a fresh browser profile on a CI runner (6.3 to 6.5 s on a developer laptop). The 5 s budget holds for short paragraphs (the integration fixture, about 3 to 4 s). The detector is a 125M-parameter model that runs on one WASM thread.
- **A label is sometimes missing.** A label is only drawn where the extension can prove the spot is free of text. In crowded layouts, next to iframes, canvas, video or shadow-DOM content, or on pages with more than 30,000 text nodes, the box stays but the label is left out. The percent is then shown in the side panel, in the list of marked blocks.
- The model is English-focused. Text under about 100 words is noisy, text from non-native writers can give false positives, and paraphrased AI text gets through.

### Install

**Chrome**

1. Download `ai-text-marker-<version>.zip` below and unzip it.
2. Open `chrome://extensions` and turn on Developer mode.
3. Click "Load unpacked" and select the unzipped folder.
4. Click the toolbar icon to open the side panel.

**Arc**

1. Download and unzip the same file.
2. Open `arc://extensions` and turn on Developer mode.
3. Click "Load unpacked" and select the unzipped folder.
4. Arc may not support the Chrome side panel. The toolbar icon then opens the same page as a popup. Arc may print a warning that the `sidePanel` permission is unknown. It can be ignored.

### Model

`fakespot-ai/roberta-base-ai-text-detection-v1` (Apache-2.0), int8 ONNX, 125 MB inside the zip (about 95 MB zipped). The default threshold (0.99826) was chosen on a calibration set only, with at most 5% human false positives.

### Changes

