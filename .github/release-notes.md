### Install

1. Download `ai-text-marker-<version>.zip` below and unzip it.
2. Open `chrome://extensions` (in Arc: `arc://extensions`) and turn on Developer mode.
3. Click **Load unpacked** and select the unzipped folder.

### Known limits

- **Finds about 11% of text from current chat models** and about half from older models, with 0–4% false positives on held-out human text. A mark is not proof; no mark is not a sign of human writing.
- **A cold scan of long paragraphs takes longer than 5 s** (6.4 s for six 200-word paragraphs on a CI runner). Later scans are cached.
- **A label is sometimes missing** in crowded layouts. The box stays and the score is listed in the side panel.
- English only. Short or paraphrased text is unreliable.

Model: `fakespot-ai/roberta-base-ai-text-detection-v1` (Apache-2.0), int8 ONNX, about 95 MB zipped.
