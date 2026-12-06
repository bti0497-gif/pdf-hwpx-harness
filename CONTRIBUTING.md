# Contributing

Thank you for contributing to **hwpx-reproduction-harness**!

## Core Rules

1. **No real proprietary documents or commercial fonts**:
   - Never commit real customer reports, private PDFs/HWPX files, company/place/person names, tokens, or proprietary font binaries (`.ttf`/`.otf`/`.ttc`).
   - All fixtures and test PDFs must be **synthesized** programmatically (for example via `pdf-lib` / `@napi-rs/canvas` in `tools/generate-synthetic-examples.mjs` or test scripts).
2. **Engine & Harness Scope**:
   - Improvements should follow general typesetting/measurement rules rather than page- or document-specific special cases.
   - Keep `reportReady: false` and `supervisorAccepted: false` in automated harness outputs until independently verified.
   - Do not modify [`LICENSE`](LICENSE) while final OSS license selection (MIT or Apache-2.0) is pending owner decision.
3. **Optional Windows Adapters**:
   - Keep platform-specific office automation (such as `adapters/windows/hancom-com.ps1`) cleanly decoupled and configured via user-supplied config files (`config/hancom-adapter.json`, git-ignored).

## Running Tests

```bash
npm test
npm run examples
```

Before opening a pull request:
- Add a synthetic unit/regression test covering your change under `tests/EngineRepair/` or `tests/WorkerProtocol/`.
- Ensure `npm test` passes completely with zero failures.
- If your bug fix comes from a private PDF that cannot be shared, include a minimal synthetic PDF script reproducing the exact layout symptom.
