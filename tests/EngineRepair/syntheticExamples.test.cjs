const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DOMMatrix, Path2D, ImageData } = require('@napi-rs/canvas');

Object.assign(globalThis, { DOMMatrix, Path2D, ImageData });

const repoRoot = path.resolve(__dirname, '../..');

test('synthetic PDF examples exist and complete end-to-end analyze, restore, visual compare, and scorecard', async () => {
    const { createReportEngine } = await import('../../src/engine/engineFacade.js');
    const { scanPdfDirect, hwpxPixelHash } = await import('../../src/worker/node-harness-pdf.mjs');
    const { checkVisualReview } = await import('../../src/worker/node-visual-review.mjs');
    const { checkLineLayout } = await import('../../src/worker/node-line-layout.mjs');
    const { extractNodePdfPictures } = await import('../../src/worker/node-pictures.mjs');
    const { installedFontFamilies } = await import('../../src/worker/node-installed-fonts.mjs');
    const { scoreReproduction } = await import('../../src/engine/reproductionScorecard.js');

    for (const filename of ['synthetic-basic.pdf', 'synthetic-typesetting.pdf', 'synthetic-mixed-figure.pdf']) {
        const pdfPath = path.join(repoRoot, 'examples', filename);
        const bytes = new Uint8Array(await fs.readFile(pdfPath));
        const engine = createReportEngine({
            scanPdfDirect,
            hwpxPixelHash,
            checkVisual: checkVisualReview,
            checkLineLayout,
            extractPictures: extractNodePdfPictures,
            installedFontFamilies,
        });
        const projectId = `project:${filename}`;
        const analyzed = await engine.analyze({ bytes, filename, projectId });
        assert.equal(analyzed.ok, true, `${filename} analyze failed`);
        const pages = [1, 2];
        const restored = await engine.restore({
            bytes,
            bundle: analyzed.value,
            projectId,
            chapterId: analyzed.value.analysis.chapters[0].id,
            sourcePages: pages,
            spec: { flowBodyPages: true, headingPagination: 'hybrid' },
        });
        assert.equal(restored.ok, true, `${filename} restore failed`);
        const score = await scoreReproduction({
            pdfBytes: bytes,
            pages,
            draftBytes: restored.value.bytes,
            inventory: restored.value.review.inventory,
            harness: restored.value.review.harness,
        });
        assert.ok(score.total >= 80, `${filename} scored unexpectedly low: ${score.total}`);
        assert.equal(score.reportReady, false);
        assert.equal(score.supervisorAccepted, false);
    }
});

test('optional Windows Hancom COM adapter fails closed cleanly when unconfigured', () => {
    if (process.platform !== 'win32') return;
    const script = path.join(repoRoot, 'adapters', 'windows', 'hancom-com.ps1');
    const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const result = spawnSync(ps, [
        '-NoProfile', '-NonInteractive', '-File', script,
        '-InputPath', 'artifacts/missing.hwpx',
        '-ReceiptPath', 'artifacts/receipt.json',
        '-ConfigPath', path.join(repoRoot, 'config', 'nonexistent-hancom-adapter.json'),
    ], { encoding: 'utf8', windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /not configured/i);
});
