# PDF → HWPX Reproduction & Typesetting Harness

> **License / 라이선스:** [Apache License 2.0](LICENSE). Third-party components keep their own licenses; see [`THIRD_PARTY.md`](THIRD_PARTY.md).

---

## Overview (한국어 / English)

**PDF → HWPX 재현 하네스**는 원본 PDF의 본문 흐름·표·그림/캡션·머리말/꼬리말·쪽 번호·조판 매개변수(글자 크기, 장평, 자간, 줄간격, 문단 간격, 여백)를 분석해 편집 가능한 한글(`.hwpx`) 문서로 재구성하고, RHWP(`@rhwp/core`) 물리 조판 렌더러와 원본 PDF를 같은 기준의 측정기·점수표로 대조·보정하는 독립 실행형 Node.js 엔진 및 하네스입니다.

An independent Node.js **PDF-to-HWPX reconstruction, typography measurement, and scorecard harness**. It analyzes source PDFs (text runs, vector/raster graphics, recovered tables, captions, and page furniture), writes editable HWPX packages, measures typography/layout residuals between the source PDF and RHWP (`@rhwp/core`) renders, runs iterative style fitting (`--fit`), and emits machine-readable (`scorecard.json`, `fit.json`) and Markdown reports.

---

## What it looks like / 결과 예시

Left: source PDF. Right: the reproduced, **editable** HWPX rendered by RHWP — headers, outline headings, native tables, figures with captions and page numbers are rebuilt as real HWPX objects, not page images. (Bundled synthetic examples; scorecard total for `synthetic-basic`: **97.3 / 100**.)

왼쪽은 원본 PDF, 오른쪽은 재현한 **편집 가능한** 한글(HWPX) 문서를 RHWP로 그린 화면입니다. 머리말·제목·표·그림·캡션·쪽 번호가 쪽 이미지가 아니라 실제 한글 개체로 다시 만들어집니다. (동봉된 합성 예제, `synthetic-basic` 점수표 총점 **97.3 / 100**.)

![Source PDF vs reproduced HWPX — basic layout](docs/images/comparison-basic.png)

![Source PDF vs reproduced HWPX — multi-panel figures and table](docs/images/comparison-mixed.png)

Regenerate these images with `node tools/render-comparison.mjs --pdf <pdf> --hwpx <candidate.hwpx> --page 1 --out <png>`.

---
## Features / 주요 기능

- **PDF Structure & Layout Analysis (`src/engine/pdfStructure.js`, `pdfAnalysis.js`)**: Extracts glyph positions, `spacingPercent` / `widthPercent`, tables, vector decorations, captions, and running headers/footers.
- **Editable HWPX Writer (`src/engine/pdfHwpxWriter.js`, `src/engine/pdfTypesetting/`)**: Generates clean, editable HWPX XML (paragraphs, native tables, nested images/charts, outline headings, odd/even headers/footers, normalized Hangul tracking runs, hanging-list justification).
- **Physical Typography Measurement & Style-Fit Loop (`src/engine/styleFitMeasurement.js`, `styleFitLoop.js`, `src/worker/node-style-fit.mjs`)**: Measures paired source vs. rendered metrics (`page.bodyTop/Bottom`, `page.headerBandOverflow`, `body.pitch`, `body.paragraphGap`, `body.rightInset`, `body.trackingHangul`, `caption.*`, `tableBody.*`) and fits style profiles without page-specific hardcoding.
- **Reproduction Scorecard (`src/engine/reproductionScorecard.js`, `tools/reproduce-scorecard.mjs`)**: Computes 100-point weighted structural, textual, visual-position, font/weight, and pagination fidelity scorecards (`reportReady=false` and `supervisorAccepted=false` until separately audited).
- **Optional OCR & Windows Office Adapter**:
  - Raster text-band recovery via Node/`tesseract.js` (`--ocr`).
  - Optional Windows Hancom COM print verification separated into [`adapters/windows/hancom-com.ps1`](adapters/windows/hancom-com.ps1) with external JSON config ([`config/hancom-adapter.example.json`](config/hancom-adapter.example.json)).

---

## Installation / 설치

Requirements: **Node.js >= 22**

```bash
npm install
```

*(Note: commercial Korean HWP fonts are not bundled; the harness runs headlessly using installed system/fallback fonts and RHWP WASM.)*

---

## Quickstart with Synthetic Examples / 합성 예제로 실행하기

Generate the three bundled synthetic example PDFs (`examples/*.pdf`):

```bash
npm run examples
```

Included synthetic examples:
1. `examples/synthetic-basic.pdf` — 2-page technical layout with chapter banner, header rule, body paragraphs, native grid table, vector figure + caption, and page numbers.
2. `examples/synthetic-typesetting.pdf` — 2-page layout exercising compressed Hangul tracking (`-4%` to `-6%`), hanging-indent numbered list items, shaded formula box, and split/multi-row tables.
3. `examples/synthetic-mixed-figure.pdf` — 2-page layout with rasterized plate/chart bitmaps, multi-column data tables, and figure/table captions.

Run reproduction + RHWP visual verification + reproduction scorecard (single pass or `--fit`):

```bash
# Example 1: basic reproduction + scorecard
node tools/reproduce-scorecard.mjs --pdf examples/synthetic-basic.pdf --pages 1-2 --headings hybrid --out artifacts/example-basic

# Example 2: iterative typography & margin fitting (--fit)
node tools/reproduce-scorecard.mjs --pdf examples/synthetic-typesetting.pdf --pages 1-2 --fit --headings hybrid --out artifacts/example-typesetting

# Example 3: mixed figure/raster example
node tools/reproduce-scorecard.mjs --pdf examples/synthetic-mixed-figure.pdf --pages 1-2 --headings hybrid --out artifacts/example-mixed
```

Inspect generated outputs under `artifacts/<run>/`:
- `candidate.hwpx` — Editable reconstructed HWPX document (and `fit/candidate.hwpx` when `--fit` runs)
- `scorecard.json` / `scorecard.md` — 100-point reproduction scorecard & per-page breakdown
- `fit/fit.json` / `fit/fit.md` — Per-stage style-fit deltas and residuals (`--fit`)

---

## Scorecard Metrics / 채점 지표 설명

`tools/reproduce-scorecard.mjs` evaluates reconstruction on a weighted **100-point** scale across structural, textual, visual, and typographic dimensions:

| Metric | Weight | Description |
|---|---:|---|
| `characters` | 20 | Text-layer character preservation per matched page (outside images) |
| `tokens` | 15 | Numeric & unit token fidelity per page |
| `table` | 12 | Recovered/linked native table structural match |
| `pictures` | 12 | Picture / figure / chart extraction and placement parity |
| `overlaps` | 10 | Line overlaps and object overlaps (`0` expected) |
| `cell` | 8 | Native table cell count & span structure |
| `captions` | 5 | Linked figure and table captions |
| `furniture` | 5 | Running headers, footers, and page numbers |
| `pagination` | 4 | Page count and 1:1 page correspondence (`RHWP`) |
| `position` | 3 | Bounding-box origin alignment error (`meanPt`, `p95Pt`) |
| `font` | 2 | Font family match rate across measured runs |
| `weight` | 2 | Bold/regular weight preservation |
| `rasterRecovery` | 2 | Raster text-band match & independent corroboration (`--ocr`) |

Separate typography fit residuals in `fit.json` track `page.bodyTop`, `page.bodyBottom`, `page.firstBlock`, `page.headerBandOverflow`, `body.pitch`, `body.paragraphGap`, `body.rightInset`, `body.trackingHangul`, `caption.trackingHangul`, and `tableBody.trackingHangul`.

---

## Limitations / 한계

1. **RHWP vs. Native Office Renderers**: Automated headless fitting uses `@rhwp/core` + `@napi-rs/canvas` system/fallback fonts. Minor font-metric deltas can persist when opened in external Office suites unless calibrated with an external printed PDF (`--printed`) or the optional Windows adapter ([`adapters/windows/README.md`](adapters/windows/README.md)).
2. **Scoped PDF Restoration**: Very complex vector CAD illustrations or non-standard encoded glyphs without ToUnicode mappings may fall back to clipped vector/raster figures rather than editable runs.
3. **Raster OCR Accuracy**: `--ocr` quality depends on `tesseract.js` / local OCR models and dpi; numeric/unit tokens are explicitly flagged for verification.
4. **No Desktop Shell / Cloud Services**: This repository intentionally excludes GUI editors, login/project storage, and AI API clients. All automated runs report `reportReady=false` and `supervisorAccepted=false`.

---

## Testing

```bash
npm test
```
