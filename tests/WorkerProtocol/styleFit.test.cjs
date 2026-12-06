const assert = require('node:assert/strict');
const {test} = require('node:test');

const root = '../../src/engine/';
const options = {schema: 'style-fit/1', page: {margins: {left: 72}}, roles: {body: {lineSpacing: 160, ratio: 125}}};

test('paired typography separates table glyphs and rejects ragged margins and reflowed lower edges', async () => {
    const {measureStyleFit}=await import(root+'styleFitMeasurement.js');
    const {styleFitResiduals}=await import(root+'styleFitLoop.js');
    const line=(value,x,baseline,step)=>Array.from(value,(text,index)=>({text,x:x+index*step,baseline,width:8,height:12}));
    function measure(step, lineText) {
        const cell={row:0,bbox:[310,120,490,150]};
        return measureStyleFit([{page:1,printedNumber:101,width:595,height:842,rules:[],
            images:[[50,380,550,560]],tables:[{bbox:cell.bbox,cells:[cell]}],
            glyphs:[...line(lineText,54,136,8),...line('점검수치확인',330,136,step),
                ...line('제어반의 배선과 운전 기록을 비교했다',54,190,8),
                ...line('동일한 시험 조건에서 상태를 확인했다',54,220,8)]}]);
    }
    const rows=styleFitResiduals(measure(7.3,'본문의 짧은 줄'),measure(8,'본문은 다른 문장'),null,
        {evidence:[{page:1,alignment:'reflow',top:0,bottom:null}]});
    const get=key=>rows.find(row=>row.key===key);
    assert.equal(get('body.trackingHangul').residual,0);
    assert.equal(get('body.trackingHangul').sourceSamples,2);
    assert.equal(get('tableBody.trackingHangul').residual,-5.83);
    assert.equal(get('body.rightInset').residual,null);
    assert.equal(get('page.lastBodyLine').residual,null);
});

test('table text pitch compares the same two lines within one cell', async () => {
    const {measureStyleFit} = await import(root + 'styleFitMeasurement.js');
    const {styleFitResiduals} = await import(root + 'styleFitLoop.js');
    const line = (value, baseline) => Array.from(value, (text, index) => ({text, x: 80 + index * 8, baseline, width: 8, height: 10}));
    const measure = (pitch, secondCellTop, firstText = '표준값') => measureStyleFit([{
        page: 1, printedNumber: 25, width: 595, height: 842, rules: [], images: [],
        tables: [{bbox: [50, 100, 235, 360], cells: [
            {row: 0, bbox: [50, 100, 235, secondCellTop]}, {row: 1, bbox: [50, secondCellTop, 235, 360]}
        ]}],
        glyphs: [...line(firstText, 120), ...line('측정값', 120 + pitch), ...line('참고값', secondCellTop + 16)]
    }]);
    const source = measure(14, 190);
    const pitch = draft => styleFitResiduals(source, draft).find(row => row.key === 'tableBody.pitch');
    assert.equal(pitch(measure(15, 255)).residual, -1);
    assert.equal(pitch(measure(15, 255)).sourceSamples, 1);
    assert.equal(pitch(measure(15, 128)).residual, null);
    assert.equal(pitch(measure(15, 255, '다른값')).residual, null);
});

test('table row height uses one-to-one rows identified by matching cell text', async () => {
    const {measureStyleFit} = await import(root + 'styleFitMeasurement.js');
    const {styleFitResiduals} = await import(root + 'styleFitLoop.js');
    const page = (targetHeight, extraHeight) => measureStyleFit([{
        page: 1, printedNumber: 12, width: 595, height: 842, rules: [], images: [],
        tables: [{bbox: [55, 110, 200, 110+targetHeight+extraHeight], rowHeights: [targetHeight,extraHeight], cells: [
            {row: 0, bbox: [55, 110, 200, 110+targetHeight]},
            {row: 1, bbox: [55, 110+targetHeight, 200, 110+targetHeight+extraHeight]}
        ]}],
        glyphs: Array.from('측정결과', (text, index) => ({text, x:65+8*index, baseline:124, width:8, height:10}))
    }]);
    const result = styleFitResiduals(page(25,80),page(26,140)).find(row=>row.key==='tableBody.rowHeight');
    assert.deepEqual([result.sourceSamples,result.source,result.draft,result.residual],[1,25,26,-1]);
});

test('a short numbered heading is excluded from the visible body envelope', async () => {
    const {measureStyleFit} = await import(root + 'styleFitMeasurement.js');
    const row = (text, x, baseline) => Array.from(text, (char, index) => ({
        text: char, x: x + 8 * index, baseline, width: 8, height: 12
    }));
    const glyphs = [
        ...row('2) Sensor calibration', 95, 100),
        ...row('Readings are taken under the same conditions.', 125, 126),
        ...row('The reported values use the original scale.', 125, 150),
        ...row('The evidence is recorded on the next sheet.', 125, 174)
    ];
    const result = measureStyleFit([{page: 1, width: 595, height: 842, glyphs,
        rules: [], tables: [], images: []}]);
    assert.equal(result.pages[0].bodyEnvelope.top, 116.4);
    assert.equal(result.pages[0].bodyEnvelope.count, 3);
    assert.equal(result.features['page.bodyTop'].value, 116.4);
    assert.equal(result.features['page.bodyBottom'].value, 665.6);
});

test('paired body limits guide margins and cannot trade away position quality', async () => {
    const {runStyleFit,styleFitResiduals} = await import(root + 'styleFitLoop.js');
    const key='page.bodyTop';
    const measure=(values,order=[101,102,103])=>({pageCount:3,features:{[key]:{value:110,count:3}},
        pages:order.map((printedNumber,i)=>({page:i+1,printedNumber,features:{[key]:{value:values[i],count:1}}}))});
    const source=measure([110,120,130]), old=measure([137,117,127],[103,101,102]);
    assert.equal(styleFitResiduals(source,old).find(row=>row.key===key).residual,-7);
    const score=(id,total,position)=>({schema:'hwpx-harness-reproduction-scorecard/1',sourceSha256:'fixture',
        draftSha256:id,pages:[101,102,103],total,critical:{},metrics:{position:{quality:position}},preservation:{status:'reopened'}});
    const baseline={measurement:old,applied:{schema:options.schema,page:{margins:{top:72}}},score:score('first',80,.6)};
    const {best,receipt}=await runStyleFit({source,baseline,async trial(profile) {
        assert.equal(profile.page.margins.top,65);
        return {applied:profile,measurement:measure([110,120,130]),score:score('wrong',82,.59)};
    }});
    assert.equal(best,baseline);
    assert.equal(receipt.stages[0].attempts[0].reason,'positionRegression');
});

test('automatic style fit does not regenerate again after an unmeasured pagination rejection', async () => {
    const {runStyleFit} = await import(root + 'styleFitLoop.js');
    const measurement=value=>({pageCount:29,features:{
        'page.leftVisible':{value,count:29},'page.rightVisible':{value,count:29}}});
    const source=measurement(60),baseline={measurement:measurement(75),
        applied:{schema:options.schema,page:{margins:{left:75,right:75}}},
        score:{sourceSha256:'source',draftSha256:'first',total:80}};
    const rejected=async()=>({error:'paginationRegression'});
    const automatic=await runStyleFit({source,baseline,trial:rejected,maxPerStage:2,retryOnlyMeasuredOvershoot:true});
    const manual=await runStyleFit({source,baseline,trial:rejected,maxPerStage:2});
    assert.equal(automatic.receipt.stages[0].attempts.length,1);
    assert.equal(manual.receipt.stages[0].attempts.length,2);
    assert.equal(automatic.best,baseline);
});

async function syntheticPrint({left, pitch, ratio}) {
    const {PDFDocument, StandardFonts, beginText, endText, setTextMatrix,
        setCharacterSqueeze, setFontAndSize, showText} = require('pdf-lib');
    const document = await PDFDocument.create();
    const font = await document.embedFont(StandardFonts.Helvetica);
    for (let number = 0; number < 2; number++) {
        const page = document.addPage([595, 842]);
        const key = page.node.newFontDictionary(font.name, font.ref);
        for (let row = 0; row < 7; row++) {
            page.pushOperators(beginText(), setFontAndSize(key, 12), setCharacterSqueeze(ratio),
                setTextMatrix(1, 0, 0, 1, left, 690 - pitch * row), showText(font.encodeText(`Measured voltage 220 V in row ${row}`)), endText());
        }
    }
    return document.save();
}

function profile(changes) {
    return {schema: options.schema, page: {margins: {...options.page.margins, ...changes.page?.margins}},
        roles: {body: {...options.roles.body, ...changes.roles?.body}}};
}

async function fixture() {
    const {pdfFitPages} = await import('../../src/worker/node-style-fit.mjs');
    const {measureStyleFit} = await import(root + 'styleFitMeasurement.js');
    const measure = async settings => measureStyleFit(await pdfFitPages(await syntheticPrint(settings), [1, 2]));
    const reference = {left: 54, pitch: 30.2, ratio: 100};
    const source = await measure(reference);
    let id = 0;
    async function generate(requested) {
        const applied = profile(requested), {page, roles} = applied;
        const settings = {left: page.margins.left, pitch: 42.1 * roles.body.lineSpacing / 160, ratio: roles.body.ratio};
        const error = Object.keys(reference).reduce((sum, key) => sum + Math.abs(settings[key] - reference[key]), 0);
        const quality = 1 - error / 300;
        const score = {schema: 'hwpx-harness-reproduction-scorecard/1', sourceSha256: 'a'.repeat(64), draftSha256: (++id).toString(16).padStart(64, '0'),
            pages: [1, 2], total: quality * 100, metrics: {position: {quality}}, critical: {missingCharacters: 0, lineOverlaps: 0},
            preservation: {status: 'reopened'}};
        return {applied, score, measurement: await measure(settings)};
    }
    return {source, baseline: await generate({}), generate};
}

test('style fit measures rendered PDF primitives and converges by paper then body role', async () => {
    const {runStyleFit} = await import(root + 'styleFitLoop.js');
    const {source, baseline, generate} = await fixture();
    const stages = [];
    const {best, receipt} = await runStyleFit({source, baseline, trial: generate, maxPerStage: 2,
        onProgress: progress => stages.push(progress.stage)});
    assert.equal(baseline.measurement.features['body.pitch'].value, 42.1);
    assert.equal(source.features['body.pitch'].value, 30.2);
    assert.equal(best.applied.page.margins.left, 54);
    assert.equal(best.applied.roles.body.lineSpacing, 115);
    assert.equal(best.applied.roles.body.ratio, 100);
    assert.ok(Math.abs(receipt.residuals.find(row => row.key === 'body.pitch').residual) < 1);
    assert.ok(stages.indexOf('style-fit-paper') < stages.indexOf('style-fit-body'));
    assert.equal(receipt.stages.flatMap(stage => stage.attempts).filter(attempt => attempt.accepted).length, 2);
    assert.equal(receipt.reportReady, false);
});

test('missing text, overlap, unsupported styles and no improvement retain the best revision', async () => {
    const {runStyleFit} = await import(root + 'styleFitLoop.js');
    for (const mode of ['missingCharacters', 'lineOverlaps', 'noImprovement', 'unsupported', 'pagination', 'headingPagination']) {
        const {source, baseline, generate} = await fixture();
        if (mode === 'headingPagination') {
            source.pages[1].features['subheading.top'] = {value: 140, count: 1};
            baseline.measurement.pages[1].features['subheading.top'] = {value: 140, count: 1};
        }
        const {best, receipt} = await runStyleFit({source, baseline, async trial(profile) {
            if (mode === 'unsupported') return {error: 'writerUnavailable'};
            const candidate = await generate(profile);
            if (mode === 'pagination') candidate.measurement.pageCount++;
            else if (mode === 'headingPagination') candidate.measurement.pages[0].features['subheading.top'] = {value: 140, count: 1};
            else if (mode === 'noImprovement') candidate.score.metrics = baseline.score.metrics;
            else candidate.score.critical[mode] = 1;
            return candidate;
        }});
        assert.equal(best.score.draftSha256, baseline.score.draftSha256, mode);
        assert.equal(receipt.stages.flatMap(stage => stage.attempts).filter(attempt => attempt.accepted).length, 0, mode);
    }
});

test('style profile validation and print calibration preserve units and keep page metrics uncalibrated across repagination', async () => {
    const {validateStyleFitProfile} = await import(root + 'styleFitProfile.js');
    const {calibrateStyleFit, styleFitResiduals} = await import(root + 'styleFitLoop.js');
    assert.throws(() => validateStyleFitProfile({schema: options.schema, roles: {body: {lineSpacing: 115.2}}}));
    assert.throws(() => validateStyleFitProfile({schema: options.schema, roles: {body: {captionGap: 4}}}));
    assert.doesNotThrow(() => validateStyleFitProfile(options));
    const native = {pageCount: 29, features: {'body.pitch': {value: 30, count: 12}, 'page.headerRule': {value: 50, count: 12}}};
    const print = {pageCount: 30, features: {'body.pitch': {value: 31.1, count: 12}, 'page.headerRule': {value: 52, count: 12}}};
    const correction = calibrateStyleFit(native, print);
    assert.deepEqual(correction.features, {'body.pitch': 1.1});
    assert.equal(styleFitResiduals(print, native, correction).find(row => row.key === 'body.pitch').residual, 0);
});

test('the same measurer reads actual RHWP glyph geometry and HWPX style percentages', async () => {
    const {writePdfHwpx} = await import(root + 'pdfHwpxWriter.js');
    const {measureRhwpStyleFit} = await import('../../src/worker/node-style-fit.mjs');
    const draft = {schema:'hwpx-harness-pdf-authoring/1', projectId:'project:style-fit-test', source:{sha256:'a'.repeat(64)},
        mode:'reference', mapping:[], warnings:[], blocks:Array.from({length:9}, (_, index) =>
            ({kind:'paragraph', text:`As measured, voltage at row ${index} was 220 V.`}))};
    const regular = await measureRhwpStyleFit(writePdfHwpx(draft, {spec:{fontSizePt:12, widthPercent:100, lineSpacingPercent:115}}).bytes);
    const expanded = await measureRhwpStyleFit(writePdfHwpx(draft, {spec:{fontSizePt:12, widthPercent:125, lineSpacingPercent:160}}).bytes);
    assert.equal(expanded.applied.roles.body.lineSpacing, 160);
    assert.equal(expanded.applied.roles.body.ratio, 125);
    assert.ok(expanded.measurement.features['body.widthdigit'].value > regular.measurement.features['body.widthdigit'].value);
    assert.ok(expanded.measurement.features['body.pitch'].value > regular.measurement.features['body.pitch'].value);
});

test('a measured overshoot recalculates one role adjustment and leaves the rejected revision untouched', async () => {
    const {runStyleFit} = await import(root + 'styleFitLoop.js');
    const key = 'chapterTitle.distanceFromHeader';
    const source = {pageCount: 1, features: {[key]: {value: 26.837, count: 1}}};
    let revision = 0;
    const build = offset => {
        const measured = 3.375 + offset * 2;
        const quality = 1 - Math.abs(measured - 26.837) / 100;
        return {applied: {schema: options.schema, roles: {chapterTitle: {spaceBefore: offset}}},
            measurement: {pageCount: 1, features: {[key]: {value: measured, count: 1}}},
            score: {schema: 'hwpx-harness-reproduction-scorecard/1', sourceSha256: 'a'.repeat(64), draftSha256: String(++revision),
                pages: [1], total: quality * 100, metrics: {position: {quality}}, critical: {lineOverlaps: 0},
                preservation: {status: 'reopened'}}};
    };
    const {best, receipt} = await runStyleFit({source, baseline: build(0), maxPerStage: 2, retryOnlyMeasuredOvershoot: true, async trial(requested) {
        return build(requested.roles.chapterTitle.spaceBefore);
    }});
    const stage = receipt.stages.find(item => item.stage === 'headings');
    assert.deepEqual(stage.attempts.map(item => [item.changes[0].after, item.accepted]), [[23.46, false], [11.73, true]]);
    assert.equal(best.applied.roles.chapterTitle.spaceBefore, 11.73);
    assert.ok(Math.abs(receipt.residuals[0].residual) < 0.1);
});
