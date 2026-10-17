# AI Text Marker — build plan
Chrome extension (Manifest V3). It scores visible page text with a small local AI-text detector and highlights text above a user threshold. No network calls at runtime. Low CPU use.

This plan must run unattended on any machine: a Mac, a Linux remote, or GitHub Actions. Every check is a command with an exit code.
## Hard requirements
- 100% local inference. The model files ship inside the extension zip. No fetch to any host at runtime.
- Detector: a small sequence-classification model run with Transformers.js (ONNX, WASM backend, q8).
    - First choice: an e5-small AI-text detector (about 33M params, RAID leaderboard). Find a Hugging Face repo that has ONNX weights and a binary human/AI head, or export one with `optimum`.
    - Fallback: `fakespot-ai/roberta-base-ai-text-detection-v1` (quantized).
    - Record the chosen repo, the pinned revision, and SHA-256 of every file in `scripts/model.lock.json`.
- `scripts/fetch-model.mjs` downloads the pinned files to `public/models/` and checks the hashes. The build runs it. Do not commit model weights.
- CPU budget:
    - Score only text blocks with 40 words or more that intersect the viewport (`IntersectionObserver`).
    - Watch new content with a debounced `MutationObserver`.
    - Cache scores by text hash for the session.
    - Run inference in an offscreen document in small batches through `requestIdleCallback`. Use at most 1 WASM thread.
    - Close the offscreen document after 60 s without work.
- Marking: use the CSS Custom Highlight API (`CSS.highlights`), so the page DOM does not change. Use a soft colour by score band. Show the score as a tooltip on hover.
- Popup:
    - threshold slider (default 0.85, stored in `chrome.storage.sync`)
    - global on/off switch
    - "disable on this site" switch
    - count of marked blocks on the current tab
- Text in the UI says "AI-likeness score", not a verdict.
## Stack
- TypeScript, Vite, and WXT (or CRXJS), pnpm, and `@huggingface/transformers`.
- Unit tests use Vitest. E2E tests use Playwright.
## E2E in a real Chromium
- Use Playwright `chromium.launchPersistentContext` with `--disable-extensions-except=<dist>` and `--load-extension=<dist>`. Branded Chrome stable blocks `--load-extension`, so use Playwright's Chromium or Chrome for Testing.
- Headed by default. Use `xvfb-run` on Linux. Also support `--headless=new`.
- Fixture pages in `e2e/fixtures/`:
    - `mixed.html`: 3 known human paragraphs (pre-2020 public-domain text) and 3 known AI paragraphs (LLM output stored as static text).
    - `long.html`: 200 paragraphs, to check that only visible blocks are scored.
    - `dynamic.html`: adds a paragraph after 2 s.
- Assertions:
    1. After load, the AI paragraphs are in `CSS.highlights` and the human paragraphs are not. If the model cannot separate the fixtures, fix the fixtures with honest samples. Do not weaken the assertion. Report the scores.
    2. On `long.html`, the number of scored blocks is at most about 2× the number of visible blocks before scroll. More blocks are scored after scroll.
    3. On `dynamic.html`, the new paragraph is scored.
    4. Set the threshold in the popup page to 0.99 and the marks go away. Set it to 0.5 and they come back.
    5. The "disable on this site" switch removes all marks.
    6. During the whole test run, no network request leaves `localhost` and the extension origin.
    7. A cold scan of `mixed.html` takes less than 5 s, and a warm scan less than 1 s. Print the timings.
- Save screenshots to `e2e/artifacts/`.
## Commands (all must exit 0)
```
pnpm install
pnpm fetch-model
pnpm typecheck && pnpm lint && pnpm test
pnpm build                 # -> .output/chrome-mv3 (or dist/)
pnpm e2e                   # Playwright, real Chromium, extension loaded
pnpm zip                   # -> ai-text-marker-<version>.zip
```
## CI (the remote)
- `.github/workflows/ci.yml`: runs on push and PR, on `ubuntu-latest`. It installs, fetches the model (with a cache), runs typecheck, lint, unit tests, and build, then `xvfb-run pnpm e2e`. It uploads the e2e artifacts.
- `.github/workflows/release.yml`: runs on tag `v*`. It does the same checks, then makes `pnpm zip` and creates a GitHub Release with the zip attached.
## README
- How to install: download the zip from Releases, unzip it, open `chrome://extensions`, turn on Developer mode, and use "Load unpacked".
- Limits: short text is unreliable, text from non-native writers can give false positives, and paraphrased AI text gets through.
- The model and its licence.
## Done when
- Every command above passes on a clean checkout.
- CI is green on GitHub.
- Release `v0.1.0` has the zip attached.
