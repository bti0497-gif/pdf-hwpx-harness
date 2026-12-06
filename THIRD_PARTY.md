# Third-Party Components

This standalone repository includes no private desktop UI, cloud credentials, commercial fonts, or real documents. Third-party runtime dependencies preserve their respective licenses and copyright notices:

| Package | Version | License | Notes |
|---|---:|---|---|
| `@napi-rs/canvas` | `0.1.100` | MIT | Headless 2D canvas rasterization and glyph metric inspection |
| `@resvg/resvg-js` | `2.6.2` | MPL-2.0 | SVG rendering used during visual verification and figure processing |
| `@rhwp/core` | `0.8.7` | MIT | WebAssembly HWP/HWPX parser and layout renderer (RHWP) |
| `@tesseract.js-data/eng` | `1.0.0` | MIT | English tessdata package (upstream tessdata Apache-2.0) |
| `@tesseract.js-data/kor` | `1.0.0` | MIT | Korean tessdata package (upstream tessdata Apache-2.0) |
| `cfb` | `1.2.2` | Apache-2.0 | Compound File Binary container parsing |
| `fast-xml-parser` | `5.11.2` | MIT | XML inspection utilities |
| `fflate` | `0.8.3` | MIT | Fast ZIP packaging and extraction for HWPX containers |
| `nasjidwg` | `0.18.0` | MIT | CAD/drawing geometry parsing helper |
| `pdf-lib` | `1.17.1` | MIT | PDF generation and synthetic test fixture tooling |
| `pdfjs-dist` | `5.4.624` | Apache-2.0 | PDF parsing, text/operator extraction, and canvas rendering |
| `tesseract.js` | `7.0.0` | Apache-2.0 | Optional client/Node OCR engine for raster text bands |

- **Node.js**: Provided by the local Node.js runtime (`>= 22`). See https://github.com/nodejs/node/blob/main/LICENSE.
- Notice on `@resvg/resvg-js`: Licensed under MPL-2.0; modifications to MPL-covered files, if any, remain under MPL-2.0.
- Full transitive dependency metadata is preserved by `npm install` inside `node_modules`.
