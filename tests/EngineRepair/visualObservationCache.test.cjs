const assert = require('node:assert/strict');
const test = require('node:test');
const {createHash} = require('node:crypto');
const {PDFDocument, StandardFonts} = require('pdf-lib');
const {DOMMatrix, Path2D, ImageData} = require('@napi-rs/canvas');

test('a one-page text repair preserves the full audit and score when the other page is reused', async () => {
    Object.assign(globalThis, {DOMMatrix, Path2D, ImageData});
    const worker = '../../src/worker/';
    const {writePdfHwpx} = await import(worker + '../engine/pdfHwpxWriter.js');
    const {indexCandidate} = await import(worker + '../engine/harnessNative.js');
    const {scoreReproduction} = await import(worker + '../engine/reproductionScorecard.js');
    const {checkVisualReview} = await import(worker + 'node-visual-review.mjs');
    const {visualObservationRun} = await import(worker + 'node-visual-observation-cache.mjs');
    const {visualPageCache} = await import(worker + 'node-visual-regions.mjs');
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const lines = ['Site 12 kW', 'Meter 88 kW'];
    for (const text of lines) pdf.addPage([595, 842]).drawText(text, {font, x: 80, y: 754, size: 12});
    const pdfBytes = await pdf.save();
    const sourceSha256 = createHash('sha256').update(pdfBytes).digest('hex');
    const pages = [1, 2];
    const items = lines.map((text, i) => ({id: `line-${i}`, kind:'paragraph', text, source:{page:i + 1, bbox:[79, 74, 155, 91]}}));
    const disk = new Map();
    const pageCache = visualPageCache();

    function build(second) {
        return writePdfHwpx({schema:'hwpx-harness-pdf-authoring/1', projectId:'project:observation-fixture',
            source:{sha256:sourceSha256}, mode:'reference', mapping:[], warnings:[], blocks:[
                {kind:'paragraph', text:'Site 13 kW'}, {kind:'paragraph', text:second, pageBreak:true}
            ]}).bytes;
    }

    async function measure(bytes, observationRun, sourceItems=items) {
        const index = await indexCandidate(bytes);
        const addresses = index.items.filter(item=>item.kind==='paragraph' && /^(Site|Meter) /u.test(item.text));
        assert.equal(addresses.length, 2);
        const links = sourceItems.map((item,i)=>({id:item.id, address:addresses[i].address, status:'linked'}));
        const visual = await checkVisualReview({pdfBytes,bytes,inventory:{sourceSha256,pages,items:sourceItems},
            index,links,issues:[],pageCache,observationRun});
        const score = await scoreReproduction({pdfBytes,pages,draftBytes:bytes,
            inventory:{sourceFormat:'pdf',scope:'pdf-pages/1,2',sourceSha256,draftSha256:index.candidateSha256,
                items:sourceItems.map(row=>({itemId:row.id,kind:row.kind,facts:{}}))},
            harness:{sourceSha256,candidateSha256:index.candidateSha256,items:sourceItems,visual:[visual],links,issues:[],counts:{}}});
        const {timing,...report} = visual;
        return {timing,report,score};
    }

    const original = build('Meter 83 kW'), candidate = build('Meter 88 kW');
    await measure(original,visualObservationRun(disk));
    const incremental = await measure(candidate,visualObservationRun(disk));
    const independent = await measure(candidate);
    assert.deepEqual(incremental.timing.observationReuse, {reused:1,fresh:1,witnessed:0});
    assert.equal(incremental.timing.draftCache.renders,1);
    assert.equal(independent.timing.draftCache.renders,2);
    assert.deepEqual(incremental.report,independent.report);
    assert.deepEqual(incremental.score,independent.score);
    assert.equal(incremental.report.reviewRequest.pairs[0].itemId,'line-0');

    const changed = [{...items[0],text:'Site 13 kW'},items[1]];
    const expectedChange = await measure(candidate,visualObservationRun(disk),changed);
    assert.deepEqual(expectedChange.timing.observationReuse,{reused:1,fresh:1,witnessed:0});
    assert.deepEqual(expectedChange.report,(await measure(candidate,undefined,changed)).report);
});

test('a witness survives a draft edit but cannot cross an original crop or pixel change', async () => {
    const {visualObservationRun} = await import('../../src/worker/node-visual-observation-cache.mjs');
    const disk = new Map(), first = visualObservationRun(disk);
    const input = ['source digest', 2, 'page pixels'];
    const witness = {text:'1.25 kW', confidence:98};
    first.witness(input,[10,10,60,25]).save(witness);
    first.commit();
    const next = visualObservationRun(disk);
    assert.deepEqual(next.witness(input,[10,10,60,25]).cached,witness);
    assert.equal(next.witness(input,[10,10,60,26]).cached,undefined);
    assert.equal(next.witness(['source digest',2,'changed pixels'],[10,10,60,25]).cached,undefined);
});

test('a cached PDF source audit matches a fresh read and stays scoped to its original pages', async () => {
    const {mkdtemp,readdir} = require('node:fs/promises');
    const {tmpdir} = require('node:os');
    const {join} = require('node:path');
    const worker = '../../src/worker/';
    const {scanPdfSourceCached} = await import(worker + 'node-pdf-source-audit-cache.mjs');
    const {scanPdfDirect} = await import(worker + 'node-harness-pdf.mjs');
    const folder = await mkdtemp(join(tmpdir(),'hwpx-harness-pdf-source-audit-'));
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([200,120]).drawText('First', {font,x:30,y:70,size:12});
    pdf.addPage([200,120]).drawText('Second', {font,x:30,y:70,size:12});
    const bytes = await pdf.save();
    const independentlyRead = await scanPdfDirect(bytes,[1,2]);
    assert.deepEqual(await scanPdfSourceCached(bytes,[1,2],{},folder),independentlyRead);
    const cache = join(folder,'source-audit');
    if(process.platform==='win32')assert.equal((await readdir(cache)).length,2);
    assert.deepEqual(await scanPdfSourceCached(bytes,[2],{},folder),[independentlyRead[1]]);
    const replacement = await PDFDocument.create();
    const sameFont = await replacement.embedFont(StandardFonts.Helvetica);
    for(const text of ['First','Changed'])
        replacement.addPage([200,120]).drawText(text, {font:sameFont,x:30,y:70,size:12});
    const revised = await replacement.save();
    const next = await scanPdfSourceCached(revised,[2],{},folder);
    assert.deepEqual(next,await scanPdfDirect(revised,[2]));
    assert.notDeepEqual(next,[independentlyRead[1]]);
});
