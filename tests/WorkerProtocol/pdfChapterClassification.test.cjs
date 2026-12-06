const test = require('node:test');
const assert = require('node:assert/strict');

test('PDF contents corroborate chapter ownership while repeated body titles do not create dividers', async () => {
    const root = '../../src/engine/';
    const {buildPdfAnalysis} = await import(root + 'pdfStructure.js');
    const {buildWorkflowAnalysis} = await import(root + 'workflowAnalysis.js');
    const line = (text, top, size = 11) => ({text, size, bbox: [78, top, 430, top + size], baseline: top + size});
    const page = (number, ...lines) => ({number, lines, widthPt: 595, heightPt: 842, drawings: 0,
        images: [], tables: [], warnings: [], decorationLines: [], decorationFills: []});
    const source = {format: 'pdf', sha256: 'a'.repeat(64)};
    const projectId = 'project:chapter-test';
    const pdf = buildPdfAnalysis([
        page(1, line('목차', 100, 18), line('제1장 개요 ........ 3', 140), line('제2장 일반현황 ........ 5', 160)),
        page(2),
        page(3, line('제1장 개요', 210, 20)),
        page(4, line('제1장 개요', 85, 20), line('1.1 목적', 140, 13)),
        page(5, line('제2장 일 반 현 황', 210, 20)),
        page(6),
        page(7, line('제2장 일반현황', 41, 11), line('제2장 일반현황', 85, 20),
            line('2.1 시설 현황', 140, 13), line('- 7 -', 790)),
        page(8, line('제1장 개요', 41), line('제1장 개요', 212, 20), line('본문', 385)),
        page(9, line('제3장 운영 결과', 85, 20), line('3.1 분석', 140)),
    ], source, projectId);
    const analysis = buildWorkflowAnalysis({pdf, material: source, projectId});
    assert.deepEqual(analysis.parts.filter(p => p.kind === 'divider').map(p => [p.chapterId, p.pages]),
        [['chapter:1', [3]], ['chapter:2', [5]]]);
    assert.deepEqual(analysis.parts.filter(p => p.kind === 'body').map(p => [p.chapterId, p.pages]),
        [['chapter:1', [4]], ['chapter:2', [7, 8]], ['chapter:3', [9]]]);
    assert.equal(analysis.parts.find(p => p.kind === 'contents').chapterId, 'chapter:unassigned');
    assert.equal(analysis.chapters.find(c => c.number === 2).title, '제2장 일반현황');
    assert.match(pdf.pages[4].classificationReason, /목차 일치/);
    assert.equal(analysis.sections.find(row => row.target.page === 8 && row.text === '제1장 개요').chapterId, 'chapter:2');
});
