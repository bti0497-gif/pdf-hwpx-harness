# Optional Windows Hancom COM Adapter

This directory contains an **optional**, Windows-only COM automation adapter (`hancom-com.ps1`) for printing a generated `.hwpx` file to PDF through a locally installed Hangul/Hancom Office binary. The core reproduction engine, HWPX writer, typography measurement, RHWP preview, and reproduction scorecard do **not** require Hancom Office or Windows.

## Configuration

Machine-specific registry and security module settings are intentionally excluded from source control:

1. Copy `../../config/hancom-adapter.example.json` to `../../config/hancom-adapter.json` (git-ignored).
2. Set `securityModuleName` and `securityModulePath` to match your registered Hancom file-path checker module.
3. Adjust `registryPath`, `comProgId`, and `automationExecutablePattern` if your installed Office version differs.
4. Optionally point `HWPX_HANCOM_CONFIG` or `-ConfigPath` to a custom JSON path.
