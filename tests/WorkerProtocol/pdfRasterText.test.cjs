const assert = require('node:assert/strict');
const test = require('node:test');
const {strFromU8} = require('fflate');
const prefix = '../../src/engine/';
const image = (id, x, y, w = 48, h = 14, kind = 'text-raster') =>
    ({id, bbox: [x, y, x + w, y + h], transform: [w, 0, 0, h, x, y], operator: 0, kind});
const typography = () => ({font: '바탕', widthPercent: 85});

test('native angle glyphs attach only to independently corroborated positioned numbers',async()=>{
    const {corroborateRasterAngles,recoverRasterPage}=await import(prefix+'pdfRasterText.js');
    const strip=image('row',100,150,110),native={text:'˚ °',bbox:[157,150,190,164]};
    const words=[{text:'회전',bbox:[100,150,121,164]},{text:'(15,',bbox:[137,150,159,164]},
        {text:'30)',bbox:[168,150,192,164]},{text:'확인',bbox:[194,150,210,164]}];
    const marks=[{x:157,text:'˚'},{x:187,text:'°'}];
    assert.equal(corroborateRasterAngles(words,{text:'15 80',confidence:93},marks),words);
    const spoken=corroborateRasterAngles(words,{text:'15 30',confidence:93},marks);
    const result=recoverRasterPage({number:1,lines:[native],tables:[],images:[strip]},[strip],words,typography,new Map([['row',spoken]]));
    assert.equal(result.page.lines.length,1);
    assert.equal(result.page.lines[0].text,'회전 (15˚, 30°) 확인');
});

test('600 dpi Hancom strips become native editable body only with matching OCR geometry', async () => {
    const {isHancomTextStrip, recoverRasterPage} = await import(prefix + 'pdfRasterText.js');
    const strips = [image('a', 51, 100), image('b', 99, 100), image('in-table', 51, 155),
        image('native-overlay', 51, 185), image('missing-word', 51, 215), image('over-photo', 51, 245)];
    const photo = image('photo', 47, 240, 100, 80, 'figure');
    const page = {number: 1, widthPt: 595, heightPt: 842, lines: [{text: 'PDF 글자', bbox: [50, 185, 101, 200], size: 13}],
        tables: [{bbox: [48, 150, 140, 178]}], images: [...strips, photo]};
    assert.equal(isHancomTextStrip(strips[0], 400, 117), true);
    assert.equal(isHancomTextStrip(strips[0], 200, 58), false);
    assert.equal(isHancomTextStrip(image('rule', 51, 100, 48, 2), 400, 17), false);
    assert.equal(isHancomTextStrip(photo, 833, 667), false);
    const words = [
        {text: '수질', confidence: .54, bbox: [51, 102, 79, 112]}, {text: '3.2mg/L', bbox: [84, 102, 144, 112]},
        ...[155, 185, 245].map(y => ({text: '보존', bbox: [51, y + 2, 98, y + 12]})),
        {text: '짧음', bbox: [57, 217, 65, 227]}
    ];
    const original = structuredClone(page);
    const result = recoverRasterPage(page, strips, words, typography);
    assert.deepEqual(page, original);
    assert.deepEqual(result.convertedIds, ['a', 'b']);
    assert.equal(result.evidence.retained, 4);
    assert.equal(result.evidence.rows[0].containsDigits, true);
    assert.deepEqual(result.evidence.reviewItems.slice(0,2), [
        {text:'수질',bbox:words[0].bbox,reasons:['uncertain']},
        {text:'3.2mg/L',bbox:words[1].bbox,reasons:['number','unit']}
    ]);
    assert.equal(result.page.lines[0].text, '수질 3.2mg/L');
    assert.equal(result.page.lines[0].runs[0].style.widthPercent, 85);
    assert.deepEqual(result.page.images.map(item => item.id), page.images.slice(2).map(item => item.id));
    const inkTypography=Object.assign((...args)=>typography(...args),{glyphSize:()=>11.04});
    const inkResult=recoverRasterPage(page,strips,words,inkTypography);
    assert.deepEqual(inkResult.convertedIds,result.convertedIds);
    assert.equal(inkResult.page.lines[0].runs[0].style.size,11);
    assert.equal(inkResult.evidence.rows[0].sizeBasis,'measured-ink');
    assert.equal(inkResult.page.lines[0].size,result.page.lines[0].size);
    assert.deepEqual(inkResult.page.lines[0].bbox,result.page.lines[0].bbox);
});

test('an isolated raster line incorporates a native interpunct between its two words once', async () => {
    const {recoverRasterPage} = await import(prefix + 'pdfRasterText.js');
    const {pdfInventory} = await import(prefix + 'harnessPdfInventory.js');
    const strip=image('mixed',50,120,94), mark={text:'⦁',bbox:[87,120,96,134],size:11,baseline:131};
    const words=[{text:'산화',bbox:[51,122,87,133]},{text:'분해',bbox:[96,122,143,133]}];
    const page={number:1,widthPt:595,heightPt:842,kind:'body',lines:[mark],tables:[],images:[strip]};
    assert.equal(recoverRasterPage(page,[strip],words,typography).convertedIds.length,0);
    const isolated=new Map([[strip.id,words]]), recovered=recoverRasterPage(page,[strip],[],typography,isolated);
    assert.deepEqual(recovered.convertedIds,[strip.id]);
    assert.deepEqual(recovered.page.lines.map(line=>line.text),['산화 ⦁ 분해']);
    const source={source:{sha256:'source'},pages:[page]};
    const inventory=pdfInventory(source,[1],{...source,pages:[recovered.page]},{pages:[recovered.evidence]});
    assert.equal(inventory.items.filter(row=>row.text==='⦁').length,0);
    assert.equal(inventory.items.filter(row=>row.kind==='paragraph'&&row.text==='산화 ⦁ 분해').length,1);
    const collision={...page,lines:[{...mark,text:'42'}]};
    assert.equal(recoverRasterPage(collision,[strip],[],typography,isolated).convertedIds.length,0);
});

test('opt-in PDF restoration binds OCR to the selected source and stores recognized text in HWPX runs', async () => {
    const {PDFDocument} = require('pdf-lib');
    const {createCanvas} = require('@napi-rs/canvas');
    const {createReportEngine} = await import(prefix + 'engineFacade.js');
    const {recoverRasterPage} = await import(prefix + 'pdfRasterText.js');
    const {readHwpxPackage} = await import(prefix + 'hwpxPackage.js');
    const {inspectPdfProvenance} = await import(prefix + 'pdfProvenance.js');
    const doc = await PDFDocument.create();
    const canvas = createCanvas(800, 117);
    canvas.getContext('2d').fillRect(5, 10, 760, 90);
    const png = await doc.embedPng(canvas.toBuffer('image/png'));
    doc.addPage([595, 842]).drawImage(png, {x: 70, y: 728, width: 96, height: 14});
    const bytes = await doc.save(), projectId = 'project:ocr-test';
    let called = 0;
    const engine = createReportEngine({
        async recoverRasterText(boundBytes, pdf, pages) {
            assert.deepEqual(boundBytes, bytes);
            assert.deepEqual(pages, [1]);
            called++;
            const page = pdf.pages[0];
            const result = recoverRasterPage(page, page.images, [{text: '편집 가능 3.2mg/L', bbox: [70, 101, 163, 112]}], typography);
            return {pdf: {...pdf, pages: [result.page]}, excludeImageIds: new Set(result.convertedIds),
                evidence: {schema: 'hwpx-harness-pdf-raster-ocr/1', sourceSha256: pdf.source.sha256,
                    converted: result.convertedIds.length, retained: 0, pages: [result.evidence], needsProofreading: true}};
        },
        async extractPictures(_bytes, pdf, pages, {excludeImageIds}) {
            assert.deepEqual(pages, [1]);
            assert.ok(excludeImageIds.has(pdf.pages[0].images[0].id));
            return {};
        }
    });
    const analysis = await engine.analyze({bytes, projectId, filename: 'synthetic.pdf'});
    assert.equal(analysis.ok, true, JSON.stringify(analysis.error));
    const binding = {bytes, projectId, bundle: analysis.value, partId: 'pdf:whole', recoverRasterText: true};
    const mismatch = await engine.restore({...binding, projectId: 'project:another'});
    assert.equal(mismatch.error.code, 'BINDING_MISMATCH');
    assert.equal(called, 0);
    const fitSourceCache = new Map();
    const restored = await engine.restore(binding,{fitSourceCache});
    assert.equal(restored.ok, true, JSON.stringify(restored.error));
    const entries = readHwpxPackage(restored.value.bytes);
    assert.match(strFromU8(entries['Contents/section0.xml']), /<hp:t>편집 가능 3\.2mg\/L<\/hp:t>/);
    assert.doesNotMatch(strFromU8(entries['Contents/section0.xml']), /<hp:pic\b/);
    assert.match(strFromU8(entries['Contents/header.xml']), /<hh:ratio[^>]*hangul="85"/);
    const provenance = JSON.parse(strFromU8(entries['Contents/harness-source.json']));
    assert.equal(provenance.source.sha256, analysis.value.material.sha256);
    assert.equal(provenance.rasterOcr.needsProofreading, true);
    assert.deepEqual(inspectPdfProvenance(restored.value.bytes).rasterOcr, {converted: 1, retained: 0, numericPages: [1],
        reviewItems:[{page:1, text:'편집 가능 3.2mg/L',bbox:[70,101,163,112],reasons:['number','unit']}]});
    assert.equal(restored.reportReady, false);
    assert.equal((await engine.restore(binding,{fitSourceCache})).ok,true);
    assert.equal(called, 1);
    const restoreTrial = engine.restoreSequence(binding);
    for (let trial=0; trial<2; trial++) {
        const candidate=await restoreTrial(binding,{fitSourceCache});
        assert.equal(candidate.ok,true,JSON.stringify(candidate.error));
        assert.deepEqual(readHwpxPackage(candidate.value.bytes)['Contents/section0.xml'],entries['Contents/section0.xml']);
    }
    assert.equal((await restoreTrial({...binding,bytes:bytes.slice()},{fitSourceCache})).error.code,'BINDING_MISMATCH');
    assert.equal((await restoreTrial({...binding,bundle:structuredClone(binding.bundle)},{fitSourceCache})).error.code,'BINDING_MISMATCH');
    assert.equal(called, 1);
    const unavailable = await createReportEngine().restore(binding);
    assert.equal(unavailable.error.code, 'OCR_UNAVAILABLE');
});

test('an isolated reading enters only its owning table cell and keeps its native bullet', async () => {
    const {recoverRasterPage, corroborateRasterWords} = await import(prefix + 'pdfRasterText.js');
    const strip = image('inside', 61, 120, 70), bulletBox = [52, 120, 57, 132];
    const bullet = {text: '·', bbox: bulletBox, baseline: 131, size: 10,
        runs: [{text: '·', bbox: bulletBox, style: {size: 10}}]};
    const cell = {bbox: [48, 110, 140, 139], text: '·', lines: [bullet], geometrySource: {cellId:'A1'}};
    const page = {number:1, lines:[bullet], tables:[{bbox:[48,110,140,139],cells:[cell]}], images:[strip]};
    const words = [{text:'교정값 3kV', bbox:[63,121,127,132]}];
    assert.equal(recoverRasterPage(page,[strip],words,typography).convertedIds.length,0);
    const native = recoverRasterPage(page,[strip],[],typography,new Map([['inside',words]]));
    assert.deepEqual(native.convertedIds,['inside']);
    assert.equal(native.page.tables[0].cells[0].text,'· 교정값 3kV');
    assert.equal(page.tables[0].cells[0].text,'·');
    assert.deepEqual(native.page.lines,[bullet]);
    assert.deepEqual(native.evidence.reviewItems.map(item=>item.reasons),[['isolated-raster-transcription'],['number','unit']]);

    const sample = ['전력평균값을','바당으로','부하설비','3kV'].map(text=>({text}));
    const read = {text:'전 력 평 균 값 을 바 탕 으 로 부 하 설 비 8kV',confidence:90};
    assert.deepEqual(corroborateRasterWords(sample,read).map(word=>word.text),['전력평균값을','바탕으로','부하설비','3kV']);
    const disputed=corroborateRasterWords(['현재','유효전력','측정'].map(text=>({text})),{text:'현재 무효전력 측정',confidence:99});
    assert.equal(disputed[1].text,'유효전력');
    assert.equal(disputed[1].alternativeText,'무효전력');
    assert.equal(corroborateRasterWords(sample,{...read,confidence:80}),sample);
    assert.equal(corroborateRasterWords([{text:'같다'}],{text:'같다.',confidence:83})[0].text,'같다.');
});

test('large OCR restoration keeps full evidence and a preview-sized provenance entry', async () => {
    const {writePdfHwpx} = await import(prefix + 'pdfHwpxWriter.js');
    const {readHwpxPackage} = await import(prefix + 'hwpxPackage.js');
    const {inspectPdfProvenance} = await import(prefix + 'pdfProvenance.js');
    const sha256 = 'a'.repeat(64);
    const recognized = {text: '20mg/L', bbox: [60, 110, 120, 125], sourceImageIds: ['pdf:p1:image0'], containsDigits: true};
    const plan = {schema: 'hwpx-harness-pdf-authoring/1', mode: 'reference', projectId: 'project:ocr-test',
        source: {sha256}, sourcePages: [], blocks: [], warnings: [], mapping: [],
        pageDecorations: ['synthetic placement evidence '.repeat(315000)],
        rasterOcr: {schema: 'hwpx-harness-pdf-raster-ocr/1', sourceSha256: sha256, converted: 1, retained: 0,
            pages: [{page: 1, rows: [recognized]}]}};
    const {bytes} = writePdfHwpx(plan);
    const entries = readHwpxPackage(bytes);
    const provenance = JSON.parse(strFromU8(entries['Contents/harness-source.json']));
    assert.ok(entries['Contents/harness-source.json'].length < 8 * 1024 * 1024);
    const evidence = JSON.parse(strFromU8(entries[provenance.layoutEvidence]));
    assert.equal(evidence.sourceSha256, sha256);
    assert.deepEqual(evidence.ocrPages[0].rows, [recognized]);
    assert.equal(evidence.pageDecorations[0].length, plan.pageDecorations[0].length);
    assert.deepEqual(inspectPdfProvenance(bytes).rasterOcr, {converted: 1, retained: 0, numericPages: [1]});
});

test('the OCR picture budget can resize only the high-resolution figures without changing PDF geometry', async () => {
    const {PDFDocument} = require('pdf-lib');
    const {createCanvas, ImageData} = require('@napi-rs/canvas');
    const {analyzePdfReport} = await import(prefix + 'pdfAnalysis.js');
    const {extractNodePdfPictures} = await import('../../src/worker/node-pictures.mjs');
    const doc = await PDFDocument.create(), canvas = createCanvas(400, 300);
    const pixels = new Uint8ClampedArray(canvas.width * canvas.height * 4);
    let seed = 123456789;
    for (let i = 0; i < pixels.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        pixels[i] = i % 4 === 3 ? 255 : seed >>> 24;
    }
    canvas.getContext('2d').putImageData(new ImageData(pixels, canvas.width, canvas.height), 0, 0);
    const figure = await doc.embedPng(canvas.toBuffer('image/png'));
    doc.addPage([595, 842]).drawImage(figure, {x: 70, y: 700, width: 48, height: 36});
    const bytes = await doc.save();
    const pdf = await analyzePdfReport(bytes, 'photo.pdf', 'project:ocr-test');
    const id = pdf.pages[0].images[0].id;
    const original = (await extractNodePdfPictures(bytes, pdf, [1]))[id];
    const maxTotalBytes = Math.floor(original.bytes.length * .75);
    await assert.rejects(extractNodePdfPictures(bytes, pdf, [1], {maxTotalBytes}), {code: 'PICTURE_LIMIT'});
    const resized = (await extractNodePdfPictures(bytes, pdf, [1], {maxTotalBytes, fitFigureBudget: true}))[id];
    assert.equal(resized.method, 'pdf-image-object-resampled');
    assert.ok(resized.bytes.length <= maxTotalBytes);
    assert.deepEqual(resized.bbox, original.bbox);
    assert.deepEqual(resized.transform, original.transform);
    assert.deepEqual([resized.width, resized.height], [220, 165]);
});

test('list marker correction requires source ink, leading prose and size distinct from a numeric zero',async()=>{
    const {leadingMarker,markerInk}=await import(prefix+'pdfRasterText.js');
    const pixels=new Uint8Array(16*16*4).fill(255);
    for(let y=0;y<16;y++)for(let x=0;x<16;x++){
        const radius=Math.hypot(x-7.5,y-7.5);
        if(radius<6 && radius>4)pixels[(y*16+x)*4]=0;
    }
    const ink=markerInk(pixels,16,16), words=[{text:'0',ink,bbox:[0,1,12,13]},{text:'시설을',bbox:[17,0,61,18]}];
    assert.equal(leadingMarker(words,true).after,'○');
    assert.equal(leadingMarker(words,false),null);
    for(const text of ['원으로','점은','개월','kWh'])assert.equal(leadingMarker([words[0],{...words[1],text}],true),null);
    assert.ok(!leadingMarker([{...words[0],ink:{...ink,w:9,h:18}},words[1]],true)?.after);
    assert.equal(leadingMarker([words[0],{...words[1],text:'이하'}],true),null);
    assert.ok(!leadingMarker([{...words[0],ink:null},words[1]],true)?.after);
});
