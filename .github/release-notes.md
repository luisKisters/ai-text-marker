### Install

1. Download `ai-text-marker-<version>.zip` below and unzip it.
2. Open `chrome://extensions` (in Arc: `arc://extensions`) and turn on Developer mode.
3. Click **Load unpacked** and select the unzipped folder.

### What changed

New detector: it finds about 3.5 times as much text from current chat models as 0.1.x. A threshold you saved in 0.1.x is reset on update.

### Known limits

- **Finds about 38% of text from current chat models** and about a quarter from older models, with 0–2% false positives on held-out human text. A mark is not proof; no mark is not a sign of human writing.
- **The first scan of a page is slower than in 0.1.x**: about 5 s for six short paragraphs on a fast laptop, up to 12 s on slower machines, and about twice that for long paragraphs. Later scans are cached and take well under a second.
- **A label is sometimes missing** in crowded layouts. The box stays and the score is listed in the side panel.
- English only, trained mostly on academic writing. Short or paraphrased text is unreliable.

Model: `Lukkinen/ai-text-detector` (`deberta-base-rev2`, MIT), 4-bit ONNX, about 180 MB zipped.
