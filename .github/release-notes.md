### Install

1. Download `ai-text-marker-<version>.zip` below and unzip it.
2. Open `chrome://extensions` (in Arc: `arc://extensions`) and turn on Developer mode.
3. Click **Load unpacked** and select the unzipped folder.

### Known limits

- **Finds about 38% of text from current chat models** and about a quarter from older models, with 0–2% false positives on held-out human text. A mark is not proof; no mark is not a sign of human writing.
- **A cold scan of long paragraphs takes longer than 5 s** (about 9 s for six 250-word paragraphs). Later scans are cached.
- **A label is sometimes missing** in crowded layouts. The box stays and the score is listed in the side panel.
- English only, trained mostly on academic writing. Short or paraphrased text is unreliable.

Model: `Lukkinen/ai-text-detector` (`deberta-base-rev2`, MIT), 4-bit ONNX, about 180 MB zipped.
