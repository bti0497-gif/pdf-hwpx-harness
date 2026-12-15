# PDF → HWPX Reproduction & Typesetting Harness

> **License / 라이선스:** [Apache License 2.0](LICENSE). Third-party components keep their own licenses; see [`THIRD_PARTY.md`](THIRD_PARTY.md).

---

## Overview (한국어 / English)

**PDF → HWPX 재현 하네스**는 원본 PDF의 본문 흐름·표·그림/캡션·머리말/꼬리말·쪽 번호·조판 매개변수(글자 크기, 장평, 자간, 줄간격, 문단 간격, 여백)를 분석해 편집 가능한 한글(`.hwpx`) 문서로 재구성하고, RHWP(`@rhwp/core`) 물리 조판 렌더러와 원본 PDF를 같은 기준의 측정기·점수표로 대조·보정하는 독립 실행형 Node.js 엔진 및 하네스입니다.

An independent Node.js **PDF-to-HWPX reconstruction, typography measurement, and scorecard harness**. It analyzes source PDFs (text runs, vector/raster graphics, recovered tables, captions, and page furniture), writes editable HWPX packages, measures typography/layout residuals between the source PDF and RHWP (`@rhwp/core`) renders, runs iterative style fitting (`--fit`), and emits machine-readable (`scorecard.json`, `fit.json`) and Markdown reports.

---

## 장 단위 작성과 재현을 시험하기

보고서를 고칠 때는 문장 한 줄을 지워도 다음 문단과 표가 자연스럽게 따라와야 합니다. 아래 실험용 명령은 새 장과 PDF에서 가져온 장에 공통 작성기를 사용합니다. 제목·본문·표의 관계와 문서 순서를 먼저 정하고 역할에 맞는 서식을 적용합니다. 원본과 쪽 수가 달라지는 것만으로 실패 처리하지 않습니다. 기존 조판 비교와 `--fit` 명령은 아래에 따로 설명합니다.

Node.js 22.12 이상에서 이 저장소를 내려받아 루트에서 실행하세요. 출력 폴더는 실행마다 새 이름을 쓰세요.

```sh
npm ci
node tools/compose-chapter.mjs examples/chapter.json artifacts/new-chapter
node tools/compose-chapter.mjs examples/synthetic-basic.pdf artifacts/from-pdf
```

1. 각 폴더의 `chapter.hwpx`를 열어 제목, 본문과 표를 살펴보세요. [예제 JSON](examples/chapter.json)의 본문을 한 문단 늘려 새 폴더에 다시 출력하면 배치 변화를 비교할 수 있습니다. 같은 문서 안에서 각 항목의 `id`는 고유하게 유지하세요.
2. `review.json`의 `links`는 입력 객체와 출력 위치를 연결합니다. `hints`는 확인할 부분을, `stages`는 각 단계의 쪽 수·겹침·내용 검사 결과와 채택 여부를 보여 줍니다. 앞 단계보다 문제가 늘면 변경을 보류할 수 있습니다.
3. 한 문단을 줄이고 저장한 뒤 다시 열어 보세요. 엔진은 문단 길이와 맞지 않는 줄 시작 위치를 검사합니다. 인쇄 결과와 복잡한 표·수식은 사용하는 한글 환경에서 확인해 주세요.

이 명령은 로컬에서 실행하며 AI 계정이 필요 없습니다. PDF는 텍스트가 있는 문서를 대상으로 하며 이 경로에서는 OCR을 실행하지 않습니다. RHWP 측정 결과는 한글에서의 최종 교정이나 인쇄 승인을 의미하지 않습니다. 검토 파일에 원문 일부가 포함될 수 있어 공유 전에 내용을 확인하세요.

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
