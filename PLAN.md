# AI Text Marker — build plan
Chrome extension (Manifest V3). It scores visible page text with a local AI-text detector and draws a labelled box around every block that scores at or above a user threshold. No network calls at runtime. Low CPU use.

This plan must run unattended on any machine: a Mac, a Linux remote, or GitHub Actions. Every check is a command with an exit code.
This file describes what is built. Where an earlier version of the plan said something else (e5-small model, CSS highlights, popup), the build changed on purpose; the sections below are the current requirements.
## Hard requirements
- 100% local inference. The model files ship inside the extension zip. No fetch to any host at runtime.
- Detector: `fakespot-ai/roberta-base-ai-text-detection-v1` (RoBERTa-base, 125M parameters, Apache-2.0), int8 ONNX, run with Transformers.js (WASM backend, q8, 256 tokens, one text per forward pass).
    - Label `0` is Human, label `1` is AI. The score is the softmax probability of label `1`. The lock records the index, `fetch-model` checks it against `config.json`, and a unit test checks the code.
    - The int8 file (125.4 MB) is built by `scripts/export-model/export.py` from the pinned source revision: it checks the SHA-256 of the source weights, exports with `optimum`, and quantizes with `onnxruntime`. Tool versions are pinned in `scripts/export-model/requirements.txt`. The export gives the same bytes on repeated runs, on macOS arm64 and on Linux x64.
    - Record the source repo and revision, the SHA-256 of the source weights, and the SHA-256 and size of every shipped file in `scripts/model.lock.json`.
    - Why this model: it was the model the owner chose after `bench/detectors` compared 11 candidates. It is not the most accurate one on current chat-model text. The README reports its numbers.
- `scripts/fetch-model.mjs` prepares `public/models/` (source files downloaded and hash-checked, the int8 file exported and hash-checked) and copies the ONNX Runtime WASM files to `public/ort/`. The build runs it. Needs `uv`. Do not commit model weights.
- CPU budget:
    - Score only text blocks with 40 words or more that intersect the viewport (`IntersectionObserver`, plus a synchronous check on the first scan).
    - Watch new content with a debounced `MutationObserver` (500 ms debounce, 2 s maximum wait).
    - Cache scores by text hash for the session.
    - Run inference in an offscreen document, up to 2 blocks per request, started through `requestIdleCallback`. Use at most 1 WASM thread. At most 200 blocks wait in the queue; the ones farthest from the viewport are dropped first. Collision work (building and measuring the text map) takes at most 8 ms per frame.
    - Close the offscreen document after 60 s without work. A close never overlaps a request.
- Marking: one overlay host (a manual popover on `<html>`, so it is in the top layer and unaffected by page transforms) with a closed shadow root and `pointer-events: none`, so the page DOM and layout do not change. For every flagged block it draws a box around the union of the block's line rects and a label `SLOP <percent>%` inside the box at the bottom-right corner, always visible. Boxes are repositioned only on scroll, resize, load and DOM mutation, in one batched `requestAnimationFrame` pass. The label must not intersect any text: a label is only drawn where a map of the page's text proves the spot free (line rects of every text node, including text inside open and closed shadow roots, nested ones too; plus the rects of iframes, embeds, video, canvas, form controls and generated content, all counted as occupied; every shadow root it walks into is watched by its own mutation observer (cap 5,000; hosts past the cap and unreadable roots count a band of the viewport as occupied); more than 30,000 text nodes or 150,000 rects releases the map and counts everything as occupied, and the side panel says the page is too large). Anything it cannot establish counts as occupied. Fallbacks in order: extra padding row, compact label, top-right, a compact badge in the page gutter. If no spot is proven free there is no label at all and the percent is in the side panel list. Placements are checked again after every scroll. The overlay draws nothing while a modal dialog or fullscreen content is on screen, and its host has `aria-hidden="true"`.
    - Three styles, chosen in the side panel and saved in `chrome.storage.sync`. Default: Slime.
        1. Outline: 1.5 px `#8B5CF6` rounded box, pill label.
        2. Slime: slop-green box with a faint green tint, monospace stamp label `SLOP · 93%`.
        3. Reticle: amber corner brackets, a score gauge on the left edge, notched amber tab label.
- Side panel (Chrome Side Panel, opens from the toolbar icon; no popup). Styled with the Calendr ink palette (`design/DESIGN.md`, `design/LOCKED.md` of the calendr project: ink-800 panel, ink-700 controls, paper text, haze secondary text, act `#8B5CF6`, hairlines, Instrument Sans). Contents:
    - style picker with three live preview cards
    - threshold slider (default from the calibration, stored in `chrome.storage.sync`; logit axis from 0.5 to 0.99999 because the model's scores crowd near 1)
    - global on/off switch
    - "disable on this site" switch (stored in `chrome.storage.local`)
    - count of marked blocks on the current tab
- Where the browser has no working `chrome.sidePanel` (for example Arc), the background sets `chrome.action.setPopup({ popup: 'sidepanel.html' })` at start-up, so the toolbar icon opens the same page as a popup. The page works at about 360 px.
- The side panel says "AI-likeness score", not a verdict. The box label says "SLOP" with the same score.
## Threshold
- The default threshold is the lowest threshold with at most 5% human false positives on the calibration set, and nothing else. Validation, modern and web sets are held out and reported at the frozen threshold. `pnpm eval` writes `eval/results.json` and `eval/RESULTS.md`. A unit test checks that the default matches the eval.
- The README reports calibration, validation and modern numbers as they are, including that the detector finds only about one in ten paragraphs from current chat models.
## Stack
- TypeScript, Vite, WXT, pnpm, and `@huggingface/transformers`.
- Unit tests use Vitest. E2E tests use Playwright.
## E2E in a real Chromium
- Use Playwright `chromium.launchPersistentContext` with `--disable-extensions-except=<dist>` and `--load-extension=<dist>`. Branded Chrome stable blocks `--load-extension`, so use Playwright's Chromium.
- Headless by default (Chromium's new headless mode, no window). `E2E_HEADED=1` shows the window; CI sets it under `xvfb-run`. Nothing opens a visible window on a developer machine.
- Fixture pages in `e2e/fixtures/` (generated by `e2e/fixtures/generate.mjs` from the calibration set only):
    - `perf.html`: the real-size workload described above.
    - `scroll.html`, `hazards.html`, `bench.html`: label regressions and the render-cost benchmark.
    - `dense.html`, `nested.html`: zero margins, justified text, paragraphs that are the last child of their wrapper. `transform.html`: transforms on `<html>`.
    - `mixed.html`: 3 human paragraphs (2 pre-2020 public-domain passages, 1 hard negative from MAGE) and 3 AI paragraphs, each at most 85 words.
    - `long.html`: 200 paragraphs, to check that only visible blocks are scored.
    - `dynamic.html`: adds a paragraph after 2 s.
    - `mutations.html`, `busy.html`, `tight.html`: regression pages for text edits, hidden text, a page that mutates every 100 ms, and tight paragraph spacing.
- Assertions:
    1. After load, the AI paragraphs have a box and the human paragraphs do not. If the model cannot separate the fixtures, fix the fixtures with honest samples. Do not weaken the assertion. Report the scores. (The fixtures use calibration AI samples the detector marks. They test the extension, not the detector.)
    2. On `long.html`, the number of scored blocks is at most about 2× the number of visible blocks before scroll. More blocks are scored after scroll.
    3. On `dynamic.html`, the new paragraph is scored.
    4. In the side panel, set the threshold to its maximum and the boxes go away. Set it to its minimum and they come back. Nothing is boxed below the threshold.
    5. The "disable on this site" switch removes all boxes.
    6. During the whole test run, no request starts from a page, a worker or the extension to a host other than `localhost`. (Chromium's own sign-in and update requests are listed separately.)
    7. A cold scan of `mixed.html` (6 paragraphs of at most 85 words) takes less than 5 s, and a warm scan less than 1 s. Print the timings. The cold time is the **median of three runs, each in a fresh browser profile** (empty caches, model not loaded): one run on a shared CI runner is too noisy (the same page took 3.9 to 5.5 s there). All three numbers are printed and stored in `e2e/artifacts/cold-mixed.json`. **The 5 s budget covers `mixed.html` only.** The real-size workload `perf.html` (6 paragraphs of 150 to 200 words, about 256 tokens each) is measured and reported (`e2e/artifacts/perf.json`, the e2e log, the README) but not asserted against 5 s: with the 125M-parameter model it took 6.3 to 6.5 s in true cold runs (fresh browser profile) on the author's Mac (busy machine) and 6.4 and 6.6 s on two GitHub runs (earlier runs that reused a loaded model: 5.9 to 7.3 s on the Mac, 2.9 to 4.4 s on GitHub). It exceeds the budget in some runs; this is disclosed, not hidden, and is not a release blocker for v0.1.0. The test also writes a render-cost benchmark (`renderBench`: 1000 paragraphs, about 200 boxes) to `perf.json`. Do not tune the fixtures to hide that number.
    8. For each style the box and the label render, the label shows the right percent, sits inside the box at the bottom-right on the normal fixture, and never intersects any text rect on any fixture (including zero-margin justified text and nested parents; a label with no free spot is not drawn and is listed with its percent in the side panel). The style choice persists.
    9. Boxes stay on their text under transforms on `<html>`, a resize and a scroll. The overlay is rebuilt in one pass if the page removes it.
    10. Labels are checked again after every scroll (regressions with fixed text, sticky text and a scrolling container). Hazards that hide text from a hit test (iframe, open, closed and nested shadow roots including text that overflows a 1 px host, `pointer-events: none` text, 3 px text, canvas, video, embed, generated text) leave no label. Nothing is drawn while a modal dialog or fullscreen content is open.
- Save screenshots to `e2e/artifacts/` (`styles-1.png`, `styles-2.png`, `styles-3.png` and others).
## Commands (all must exit 0)
```
pnpm install
pnpm fetch-model           # needs uv
pnpm typecheck && pnpm lint && pnpm test
pnpm build                 # -> .output/chrome-mv3
pnpm e2e                   # Playwright, real Chromium, extension loaded, headless
pnpm zip                   # -> .output/ai-text-marker-<version>.zip
```
## CI (the remote)
- `.github/workflows/ci.yml`: runs on push and PR, on `ubuntu-latest`. It installs, installs `uv`, fetches the model (with a cache), runs typecheck, lint, unit tests, and build, then `xvfb-run pnpm e2e`. It uploads the e2e artifacts.
- `.github/workflows/release.yml`: runs on tag `v*`. It does the same checks, then makes `pnpm zip` and creates a GitHub Release with the zip attached.
## README
- How to install: download the zip from Releases, unzip it, open `chrome://extensions`, turn on Developer mode, and use "Load unpacked".
- Accuracy with real numbers per set, limits (it misses most modern AI text, short text is unreliable, non-native writers can give false positives, paraphrased AI text gets through), privacy, and the model and its licence.
## Done when
- Every command above passes on a clean checkout.
- CI is green on GitHub.
- Release `v0.1.0` has the zip attached.
