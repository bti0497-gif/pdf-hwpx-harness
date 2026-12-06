const test = require('node:test');
const assert = require('node:assert/strict');
const {strToU8, zipSync} = require('fflate');
const {createHash} = require('node:crypto');
const {PDFDocument} = require('pdf-lib');
const worker = '../../src/worker/';
const engine = worker + '../engine/';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const section = 'Contents/section0.xml';
const p = text => `<p><run><t>${text}</t></run></p>`;

function draft(sourceSha256) {
    const provenance = {source: {sha256: sourceSha256}, harnessBindings: {
        pages: [{section, first: '1', page: 1}],
        tables: [{object: 'old', source: 'table-old'}, {object: 'new', source: 'table-new'}]
    }};
    const table = (id, caption) => `<tbl id="${id}" rowCnt="1" colCnt="1"><outMargin/>${caption}<inMargin/><tr><tc><subList>${p(id)}</subList><cellAddr rowAddr="0" colAddr="0"/><cellSpan rowSpan="1" colSpan="1"/></tc></tr></tbl>`;
    return zipSync({[section]: strToU8(`<sec><p id="1"><run>${table('old', '<caption>' + p('표 1 측정') + '</caption>')}${table('new', '')}</run></p></sec>`),
        'Contents/harness-source.json': strToU8(JSON.stringify(provenance))});
}

test('registered caption repair corrects a unique owner and rejects foreign or ambiguous evidence', async () => {
    const {bindSourceCaptionOwners, repairCaptionOwner} = await import(engine + 'harnessCaptionRepair.js');
    const {indexCandidate} = await import(engine + 'harnessNative.js');
    const bytes = draft('a'.repeat(64));
    const caption = {id: 'caption-A', kind: 'caption', role: 'tableCaption', text: '표 1 측정', source: {page: 1, bbox: [20, 10, 80, 20]}};
    const table = {id: 'table-A', kind: 'table', sourceTable: 'table-new', source: {page: 1, bbox: [19, 22, 90, 45]}};
    const inventory = {items: [caption, table]};
    bindSourceCaptionOwners(inventory.items);
    const repaired = await repairCaptionOwner(bytes, inventory, 'caption-A');
    const index = await indexCandidate(repaired);
    assert.notEqual(sha(repaired), sha(bytes));
    assert.equal(index.items.find(item => item.kind === 'caption').parent,
        index.items.find(item => item.sourceTable === 'table-new').key);
    const {readHwpxPackage} = await import(engine + 'hwpxPackage.js');
    assert.match(Buffer.from(readHwpxPackage(repaired)[section]).toString(),
        /<tbl id="new"[^>]*><outMargin\/><caption>.*?<\/caption><inMargin\/><tr>/);
    assert.equal(await repairCaptionOwner(repaired, inventory, 'caption-A'), repaired);
    await assert.rejects(repairCaptionOwner(bytes, inventory, 'foreign'), /unique source owner/);
    const ambiguous = {...caption, expectedOwnerId: undefined};
    const rivals = [ambiguous, table, {...table, id: 'table-B'}];
    bindSourceCaptionOwners(rivals);
    await assert.rejects(repairCaptionOwner(bytes, {items: rivals}, 'caption-A'), /unique source owner/);
});

test('quoted OCR units require two readers to agree on the complete unchanged quantity and unit', async () => {
    const {corroborateQuotedUnits} = await import(worker + 'node-ocr-repair-language.mjs');
    const before = '사용량 35 [kⅧ1], 계측값 4 [kV]';
    const hint = {before: '35[kⅧ1]', after: '35[kWh]'};
    const read = text => ({read: async () => ({text, confidence: 20})});
    const line = {windows: '사용량 35[kWh], 계측값 4[kV]', other: {text: '35[kⅧ1]', confidence: 89}};
    const result = await corroborateQuotedUnits(before, [hint], line, read('amount 35[kWh]'));
    assert.equal(result.after, '사용량 35 [kWh], 계측값 4 [kV]');
    assert.equal(await corroborateQuotedUnits(before, [hint], line, read('36[kWh]')), null);
    assert.equal(await corroborateQuotedUnits(before, [hint], line, read('35[kWh')), null);
    assert.equal(await corroborateQuotedUnits(before, [hint], line, read('35[kWh] 35[kV]')), null);
    assert.equal(await corroborateQuotedUnits(before, [{...hint, after: '36[kWh]'}], line, read('36[kWh]')), null);
    assert.equal(await corroborateQuotedUnits(before, [hint], {...line, windows: '35[kW]'}, read('35[kWh]')), null);
});

test('review crops regenerate from the exact PDF and HWPX and reject changed pixels or page', async () => {
    const {createReportEngine} = await import(engine + 'engineFacade.js');
    const {readHwpxPackage} = await import(engine + 'hwpxPackage.js');
    const {openNativePreview} = await import(worker + 'node-native-preview.mjs');
    const {openVisualPdf, cropPoints} = await import(worker + 'node-visual-regions.mjs');
    const {renderVisualPage} = await import(worker + 'node-visual-layout.mjs');
    const {verifiedHarnessCrops} = await import(worker + 'node-harness-evidence.mjs');
    const {loadImage, createCanvas} = await import('@napi-rs/canvas');
    const pdf = await PDFDocument.create();
    pdf.addPage([400, 600]).drawText('Pump 12 kW', {x: 64, y: 500});
    const pdfBytes = await pdf.save();
    const projectId = 'project:harness-crop';
    const report = createReportEngine();
    const analysis = await report.analyze({bytes: pdfBytes, projectId, filename: 'fixture.pdf'});
    const restored = await report.restore({bytes: pdfBytes, bundle: analysis.value, projectId, partId: 'pdf:whole'});
    assert.equal(restored.ok, true, JSON.stringify(restored.error));
    const {bytes} = restored.value;
    const retry = await report.restore({bytes: pdfBytes, bundle: analysis.value, projectId, partId: 'pdf:whole',
        previousScore: restored.value.review.scorecard});
    assert.equal(retry.ok, true, JSON.stringify(retry.error));
    assert.equal(retry.value.review.scoreComparison.verdict, 'same');
    const input = await openVisualPdf(pdfBytes);
    const output = await openNativePreview(bytes);
    const bbox = [45, 60, 190, 150];
    const receipt = {sourceSha256: sha(pdfBytes), draftSha256: sha(bytes)};
    try {
        const before = await input.render(1);
        const after = await renderVisualPage(output.document, readHwpxPackage(bytes), 1);
        receipt.source = {page: 1, bbox, pngSha256: sha(cropPoints(before, bbox).toBuffer('image/png'))};
        receipt.output = {page: 1, bbox, pngSha256: sha(cropPoints(after, bbox).toBuffer('image/png'))};
    } finally {
        output.dispose();
        await input.close();
    }
    const crops = await verifiedHarnessCrops(pdfBytes, bytes, receipt);
    assert.equal(sha(crops.source.pngBytes), receipt.source.pngSha256);
    assert.equal(sha(crops.draft.pngBytes), receipt.output.pngSha256);
    const wide = await verifiedHarnessCrops(pdfBytes, bytes, {...receipt, reviewContext:'text'});
    assert.equal(wide.source.anchorSha256,receipt.source.pngSha256);
    assert.equal(wide.draft.anchorSha256,receipt.output.pngSha256);
    assert(wide.source.height>crops.source.height && wide.draft.width>crops.draft.width);
    assert.equal(wide.draft.region.pngSha256,sha(wide.draft.pngBytes));
    const png = await loadImage(wide.source.pngBytes);
    const marked = createCanvas(png.width,png.height).getContext('2d');
    marked.drawImage(png,0,0);
    const left = Math.floor(bbox[0]*2)-Math.floor(wide.source.region.bbox[0]*2);
    const top = Math.floor(bbox[1]*2)-Math.floor(wide.source.region.bbox[1]*2);
    const marker=marked.getImageData(0,0,png.width,png.height).data;
    let firstX=png.width,firstY=png.height,lastX=-1,lastY=-1;
    for(let y=0;y<png.height;y++)for(let x=0;x<png.width;x++){
        const index=(y*png.width+x)*4;
        if(marker[index]!==0||marker[index+1]!==102||marker[index+2]!==204)continue;
        firstX=Math.min(firstX,x);firstY=Math.min(firstY,y);lastX=Math.max(lastX,x);lastY=Math.max(lastY,y);
    }
    assert(firstX<left&&firstY<top&&lastX>=left+crops.source.width&&lastY>=top+crops.source.height);
    const original = await loadImage(crops.source.pngBytes);
    const unmarked = createCanvas(original.width,original.height).getContext('2d');
    unmarked.drawImage(original,0,0);
    assert.deepEqual(marked.getImageData(left,top,original.width,original.height).data,
        unmarked.getImageData(0,0,original.width,original.height).data);
    await assert.rejects(verifiedHarnessCrops(pdfBytes, bytes, {...receipt, output: {...receipt.output, pngSha256: '0'.repeat(64)}}), /crop has changed/);
    await assert.rejects(verifiedHarnessCrops(pdfBytes, bytes, {...receipt, reviewContext:'text',
        source: {...receipt.source,pngSha256:'0'.repeat(64)}}), /crop has changed/);
    await assert.rejects(verifiedHarnessCrops(pdfBytes, bytes, {...receipt, output: {...receipt.output, page: 0}}), /Invalid crop/);
    await assert.rejects(verifiedHarnessCrops(pdfBytes, bytes, {...receipt, draftSha256: '0'.repeat(64)}), /document binding differs/);
});
