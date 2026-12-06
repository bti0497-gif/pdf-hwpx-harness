const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { unzipSync, strFromU8 } = require('fflate');

const engineRoot = '../../src/engine/';
const projectId = 'project:style-fit-synthetic';
const sha = 'a'.repeat(64);

test('a shadow and continuous header line give the first chapter title its source baseline', async () => {
    const {printedChapterTitleTop} = await import(engineRoot+'pdfTypesetting/printedGeometry.js');
    const first = {text:'전기 분야', color:'#000000', bbox:[350,40,500,51], baseline:50};
    const shadow = {...first,color:'#888888', bbox:[351,41,501,52], baseline:51};
    const area = {lines:[first,shadow], textEffects:[{kind:'offset-text-layers',text:first.text,foregroundColor:first.color}],
        fills:[{bbox:[70,58,295,61],color:'#333333'},{bbox:[295,58,520,61],color:'#444444'}]};
    const title = {size:20,source:{baseline:103}};
    assert.equal(printedChapterTitleTop(area,title),86);
    assert.equal(printedChapterTitleTop({...area,textEffects:[]},title),null);
    assert.equal(printedChapterTitleTop(area,{...title,source:{baseline:73}}),null);
});

function makePng(width = 40, height = 30) {
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[n] = c >>> 0;
    }
    const crc32 = buf => {
        let c = 0xffffffff;
        for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const out = Buffer.alloc(12 + data.length);
        out.writeUInt32BE(data.length, 0);
        out.write(type, 4, 4, 'ascii');
        data.copy(out, 8);
        out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
        return out;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
    const row = Buffer.alloc(1 + width * 3, 200);
    row[0] = 0;
    const raw = Buffer.concat(Array.from({ length: height }, () => row));
    const idat = zlib.deflateSync(raw);
    return {
        bytes: new Uint8Array(Buffer.concat([
            Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
            chunk('IHDR', ihdr),
            chunk('IDAT', idat),
            chunk('IEND', Buffer.alloc(0)),
        ])),
        width,
        height,
        method: 'source-pixels',
    };
}

function makeSyntheticPlan() {
    const makeCell = (row, column, text, yTop) => ({
        row, column, rowSpan: 1, colSpan: 1,
        text, size: 9, align: 'CENTER',
        bbox: [60 + column * 220, yTop, 280 + column * 220, yTop + 24],
        borders: { left: { type: 'SOLID', widthPt: 0.4 }, right: { type: 'SOLID', widthPt: 0.4 }, top: { type: 'SOLID', widthPt: 0.4 }, bottom: { type: 'SOLID', widthPt: 0.4 } },
        lines: [{ text, size: 9, baseline: yTop + 17, bbox: [70 + column * 220, yTop + 8, 200 + column * 220, yTop + 20], align: 'CENTER', runs: [{ text, bbox: [70 + column * 220, yTop + 8, 200 + column * 220, yTop + 20], style: { font: '함초롬바탕', size: 9 } }] }],
    });
    return {
        schema: 'hwpx-harness-pdf-authoring/1',
        projectId,
        source: { sha256: sha, filename: 'synthetic.pdf' },
        mode: 'reference',
        sourcePageSize: { widthPt: 595.28, heightPt: 841.89 },
        firstPageKind: 'body',
        firstPrintedPageNumber: 1,
        sourcePages: [{ number: 1, kind: 'body', widthPt: 595.28, heightPt: 841.89, printedPageNumber: 1 }],
        positionedPages: [1],
        furniture: [
            {
                kind: 'header', sourcePage: 1,
                lines: [{ text: '5.1 전기설비 점검', size: 9, baseline: 32, bbox: [60, 22, 180, 35], fonts: ['함초롬돋움'] }],
                rules: [{ axis: 'h', at: 40, start: 55, end: 540, widthPt: 0.5, color: '#000000' }],
                fills: [], paths: [], images: [], tables: [],
            },
            {
                kind: 'footer', sourcePage: 1,
                lines: [{ text: '- 1 -', size: 9, baseline: 816, bbox: [280, 806, 315, 819], fonts: ['함초롬바탕'] }],
                rules: [], fills: [], paths: [], images: [], tables: [],
            },
        ],
        blocks: [
            {
                kind: 'heading', text: '제5장 전기 및 계측제어설비', size: 18, bold: true, fontFamily: '함초롬돋움',
                source: { page: 1, line: 1, bbox: [60, 62, 340, 82], baseline: 79, roleEvidence: { role: 'chapterTitle' } },
                runs: [{ text: '제5장 전기 및 계측제어설비', bbox: [60, 62, 340, 82], style: { font: '함초롬돋움', size: 18, bold: true } }],
            },
            {
                kind: 'heading', text: '5.1 변압기 상태 점검', size: 13, bold: true, fontFamily: '함초롬돋움',
                source: { page: 1, line: 2, bbox: [60, 100, 260, 115], baseline: 113, roleEvidence: { role: 'majorHeading' } },
                runs: [{ text: '5.1 변압기 상태 점검', bbox: [60, 100, 260, 115], style: { font: '함초롬돋움', size: 13, bold: true } }],
            },
            {
                kind: 'heading', text: '5.1.1 절연유 온도', size: 11, bold: false, fontFamily: '함초롬돋움',
                source: { page: 1, line: 3, bbox: [72, 130, 220, 143], baseline: 141, roleEvidence: { role: 'subheading' } },
                runs: [{ text: '5.1.1 절연유 온도', bbox: [72, 130, 220, 143], style: { font: '함초롬돋움', size: 11, bold: false } }],
            },
            {
                kind: 'paragraph',
                text: '변압기 외함 온도는 정상 범위이며 핵심 점검 결과입니다.',
                size: 11, bold: false, fontFamily: '함초롬바탕',
                source: { page: 1, line: 4, bbox: [60, 155, 420, 168], baseline: 166, roleEvidence: { role: 'body' } },
                runs: [
                    { text: '변압기 외함 온도는 ', bbox: [60, 155, 190, 168], style: { font: '함초롬바탕', size: 11, bold: false } },
                    { text: '정상 범위', bbox: [190, 155, 250, 168], style: { font: '함초롬바탕', size: 11, bold: true } },
                    { text: '이며 핵심 점검 결과입니다.', bbox: [250, 155, 420, 168], style: { font: '함초롬바탕', size: 11, bold: false } },
                ],
            },
            {
                kind: 'table',
                caption: '<표 5-1> 점검 요약',
                captionSource: { text: '<표 5-1> 점검 요약', size: 10, bbox: [60, 190, 180, 202], baseline: 200, fonts: ['함초롬돋움'] },
                table: {
                    id: 'tbl-1', rows: 2, columns: 2, columnWidths: [220, 220], rowHeights: [24, 24],
                    headerRows: [0], bbox: [60, 206, 500, 254],
                    cells: [
                        makeCell(0, 0, '항목', 206), makeCell(0, 1, '판정', 206),
                        makeCell(1, 0, '온도', 230), makeCell(1, 1, '양호', 230),
                    ],
                },
                source: { page: 1, bbox: [60, 206, 500, 254] },
            },
            {
                kind: 'picture',
                caption: '<그림 5-1> 열화상 촬영',
                captionSource: { text: '<그림 5-1> 열화상 촬영', size: 9.5, bbox: [140, 390, 320, 402], baseline: 400, fonts: ['함초롬바탕'] },
                image: { id: 'img-1', kind: 'figure', bbox: [120, 280, 340, 384] },
                source: { page: 1, bbox: [120, 280, 340, 384] },
            },
        ],
        pageDecorations: [{ sourcePage: 1, charts: [], rules: [], fills: [], paths: [], graphPartitions: [] }],
        mapping: [], editedLocations: [], warnings: [], fontEvidence: [],
    };
}

test('a verified sheet start carries source clearance in an editable spacer',async()=>{
    const {writePdfHwpx}=await import(engineRoot+'pdfHwpxWriter.js');
    const {openNativePreview}=await import('../../src/worker/node-native-preview.mjs');
    const plan=makeSyntheticPlan();
    const heading=plan.blocks[0];
    heading.source.baseline+=35;
    heading.source.bbox=heading.source.bbox.map((value,index)=>index%2?value+35:value);
    heading.runs[0].bbox=heading.source.bbox;
    plan.blocks=[heading,...plan.blocks.slice(3,4)];
    const compare=async preservePageStartClearance=>{
        const result=writePdfHwpx(plan,{spec:{flowBodyPages:true,headingPagination:'paragraph',
            styleFitProfile:{schema:'style-fit/1',pageStartClearance:preservePageStartClearance}}});
        assert.equal(result.review.styleFitApplied.pageStartClearance,preservePageStartClearance);
        const {document,dispose}=await openNativePreview(result.bytes);
        try{
            assert.equal(document.pageCount(),1);
            const {runs}=JSON.parse(document.getPageTextLayout(0));
            const run=runs.find(run=>run.text.includes('계측제어설비'));
            assert.ok(run);
            return run.y*.75;
        }finally{dispose();}
    };
    assert.ok(await compare(true)-await compare(false)>8);
});

function requestedMatchesApplied(profile, applied) {
    return applied && Object.entries(profile).every(([k, v]) => (
        v && typeof v === 'object'
            ? requestedMatchesApplied(v, applied[k])
            : typeof v === 'number'
                ? Number.isFinite(applied[k]) && Math.abs(v - applied[k]) <= 0.12
                : v === applied[k]
    ));
}

test('chapter starts preserve their own section geometry and body spacing changes leave furniture alone', async () => {
    const {writePdfHwpx}=await import(engineRoot+'pdfHwpxWriter.js');
    const {openNativePreview}=await import('../../src/worker/node-native-preview.mjs');
    const plan=makeSyntheticPlan(),heading=plan.blocks[0],body=plan.blocks[3];
    assert.equal(heading.source.roleEvidence.role,'chapterTitle');
    plan.sourcePages.push({...plan.sourcePages[0],number:2,printedPageNumber:2});
    plan.blocks=[heading,body,{...body,source:{...body.source,page:2}}];
    const profile={schema:'style-fit/1',page:{headerOffset:42,openingHeaderOffset:20},roles:{body:{flowSpacingScale:.97}}};
    const {bytes,review}=writePdfHwpx(plan,{spec:{styleFitProfile:profile}});
    assert.ok(requestedMatchesApplied(profile,review.styleFitApplied));
    assert.equal(review.styleFitApplied.roles.chapterTitle.flowSpacingScale,undefined);
    const {document,dispose}=await openNativePreview(bytes);
    try{
        assert.equal(document.pageCount(),2);
        assert.deepEqual([0,1].map(page=>Math.round(JSON.parse(document.getPageInfo(page)).marginHeader*.75)),[20,42]);
    }finally{dispose();}
});

test('source-leading heading clearance stays editable and moves with its paragraph', async () => {
    const {writePdfHwpx}=await import(engineRoot+'pdfHwpxWriter.js');
    const plan=makeSyntheticPlan();
    const heading={...plan.blocks[2],source:{...plan.blocks[2].source,page:2,bbox:[72,86,220,99],baseline:97}};
    plan.sourcePages.push({...plan.sourcePages[0],number:2,printedPageNumber:2});
    plan.positionedPages.push(2);
    plan.blocks=[plan.blocks[0],plan.blocks[3],heading];
    const result=writePdfHwpx(plan,{spec:{headingPagination:'paragraph',styleFitProfile:{schema:'style-fit/1',
        page:{margins:{top:56.69,bottom:56.69},headerOffset:20,footerOffset:20},
        roles:{subheading:{preserveLeadingAtPageStart:true}}}}});
    assert.equal(result.review.styleFitApplied.roles.subheading.preserveLeadingAtPageStart,true);
    const entries=unzipSync(result.bytes), xml=strFromU8(entries['Contents/section0.xml']);
    assert.equal(entries['Contents/section1.xml'],undefined);
    assert.match(xml,/<hp:t>5\.1\.1 절연유 온도<\/hp:t>/);
    assert.match(strFromU8(entries['Contents/header.xml']),/keepWithNext="1"/);
});

test('writePdfHwpx omits profile changes byte-for-byte on XML when styleFitProfile is absent and reports baseline styleFitApplied', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const plan = makeSyntheticPlan();
    const pictures = { 'img-1': makePng() };

    const RealDate = global.Date;
    const fixedIso = '2026-12-04T06:00:00.000Z';
    const origToIso = RealDate.prototype.toISOString;
    RealDate.prototype.toISOString = () => fixedIso;
    let run1, run2;
    try {
        run1 = writePdfHwpx(plan, { spec: {}, pictures });
        run2 = writePdfHwpx(plan, { spec: {}, pictures });
    } finally {
        RealDate.prototype.toISOString = origToIso;
    }

    assert.deepEqual(unzipSync(run1.bytes), unzipSync(run2.bytes));
    assert.equal(run1.review.reportReady, false);
    assert.equal(run1.review.styleFitApplied.schema, 'style-fit/1');
    assert.ok(run1.review.styleFitApplied.page.width > 590);
    assert.ok(run1.review.styleFitApplied.roles.body.fontSize > 0);
    assert.equal(run1.review.styleFitApplied.roles.tableBody.rowHeightScale, 1);
});

test('writePdfHwpx rejects null, invalid schema, unknown fields, insufficient margins, and missing explicit fonts', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const plan = makeSyntheticPlan();
    const pictures = { 'img-1': makePng() };

    assert.throws(() => writePdfHwpx(plan, { spec: { styleFitProfile: null }, pictures }));
    assert.throws(() => writePdfHwpx(plan, { spec: { styleFitProfile: { schema: 'style-fit/99' } }, pictures }));
    assert.throws(() => writePdfHwpx(plan, { spec: { styleFitProfile: { schema: 'style-fit/1', bogus: 1 } }, pictures }));
    assert.throws(() => writePdfHwpx(plan, {
        spec: { styleFitProfile: { schema: 'style-fit/1', roles: { body: { rowHeightScale: 0.9 } } } },
        pictures,
    }));
    assert.throws(() => writePdfHwpx(plan, {
        spec: { styleFitProfile: { schema: 'style-fit/1', page: { width: 200, margins: { left: 80, right: 80 } } } },
        pictures,
    }));
    assert.throws(() => writePdfHwpx(plan, {
        spec: { styleFitProfile: { schema: 'style-fit/1', roles: { body: { fontFamily: 'NonExistentFontXYZ' } } } },
        pictures,
        installedFamilies: ['함초롬바탕', '함초롬돋움'],
    }), /프로파일/);
});

test('writePdfHwpx applies style-fit/1 page, shared role styles, spacing, captions, and table rowHeightScale cleanly', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const plan = makeSyntheticPlan();
    const pictures = { 'img-1': makePng() };

    const profile = {
        schema: 'style-fit/1',
        page: {
            width: 595.28,
            height: 841.89,
            margins: { top: 46, bottom: 39, left: 55, right: 55 },
            headerOffset: 24,
            footerOffset: 19,
        },
        roles: {
            chapterTitle: { fontSize: 19, bold: true, spaceBefore: 14, spaceAfter: 10 },
            majorHeading: { fontSize: 14, bold: true, lineSpacing: 135, spaceBefore: 8, spaceAfter: 4 },
            subheading: { fontSize: 11.5, indent: 16, lineSpacing: 125, gapBeforeAdjustment: 3 },
            body: { fontSize: 12, fontFamily: '맑은 고딕', bold: false, ratio: 94, spacing: -3, lineSpacing: 115, spaceBefore: 2, spaceAfter: 6, indent: 4 },
            tableBody: { fontSize: 9.5, rowHeightScale: 0.85, lineSpacing: 110, gapAfterAdjustment: 2 },
            tableCaption: { fontSize: 10.5, bold: true, captionGap: 6 },
            caption: { fontSize: 10, italic: undefined, bold: false, captionGap: 5 },
            runningTitle: { fontSize: 8.5, ratio: 96 },
            pageNumber: { fontSize: 9, bold: false },
        },
    };
    delete profile.roles.caption.italic;

    const out = writePdfHwpx(plan, {
        spec: { styleFitProfile: profile },
        pictures,
        installedFamilies: ['함초롬바탕', '함초롬돋움', '맑은 고딕'],
    });

    assert.equal(out.review.reportReady, false);
    assert.equal(requestedMatchesApplied(profile, out.review.styleFitApplied), true,
        JSON.stringify({ requested: profile, applied: out.review.styleFitApplied }, null, 2));

    const zip = unzipSync(out.bytes);
    const headerXml = strFromU8(zip['Contents/header.xml']);
    const sectionXml = strFromU8(zip['Contents/section0.xml']);

    // Verify page dimensions & margins in HWPUNIT (pt * 100).
    assert.match(sectionXml, /<hp:pagePr\b[^>]*width="59528"[^>]*height="84189"/);
    assert.match(sectionXml, /<hp:margin\b[^>]*header="2400"[^>]*footer="1900"[^>]*left="5500"[^>]*right="5500"[^>]*top="4600"[^>]*bottom="3900"/);
    assert.match(sectionXml, /<hp:tbl\b[\s\S]*?<hp:outMargin left="0" right="0" top="0" bottom="200"\/>/);

    // Verify chapterTitle top spacer uses 14pt (1400 HWPUNIT) and style keeps prev="1400".
    assert.match(sectionXml, /<hp:lineseg\b|styleIDRef="\d+"/);
    assert.match(headerXml, /<hh:style\b[^>]*name="장 제목"[^>]*paraPrIDRef="(\d+)"[^>]*charPrIDRef="(\d+)"/);
    const bodyStyleMatch = /<hh:style\b[^>]*name="보고서 본문"[^>]*paraPrIDRef="(\d+)"[^>]*charPrIDRef="(\d+)"/.exec(headerXml);
    assert.ok(bodyStyleMatch, 'shared body named style exists');
    const bodyParaPr = new RegExp(`<hh:paraPr id="${bodyStyleMatch[1]}"[\\s\\S]*?<\\/hh:paraPr>`).exec(headerXml)?.[0] || '';
    assert.match(bodyParaPr, /<hh:lineSpacing type="PERCENT" value="115"/);
    assert.match(bodyParaPr, /<hc:left value="400" unit="HWPUNIT"\/>/);
    assert.match(bodyParaPr, /<hc:prev value="200" unit="HWPUNIT"\/>/);
    assert.match(bodyParaPr, /<hc:next value="600" unit="HWPUNIT"\/>/);

    const bodyCharPr = new RegExp(`<hh:charPr id="${bodyStyleMatch[2]}"[\\s\\S]*?<\\/hh:charPr>`).exec(headerXml)?.[0] || '';
    assert.match(bodyCharPr, /height="1200"/);
    assert.match(bodyCharPr, /<hh:ratio [^>]*hangul="94"/);
    assert.match(bodyCharPr, /<hh:spacing [^>]*hangul="-3"/);

    // Distinct inline emphasis run ('정상 범위', bold: true) inside mixed body paragraph stays bold while ordinary runs are bold: false!
    const emphRunMatches = [...sectionXml.matchAll(/<hp:run charPrIDRef="(\d+)"><hp:t>정상 범위<\/hp:t><\/hp:run>/g)];
    assert.equal(emphRunMatches.length, 1);
    const emphCharPr = new RegExp(`<hh:charPr id="${emphRunMatches[0][1]}"[\\s\\S]*?<\\/hh:charPr>`).exec(headerXml)?.[0] || '';
    assert.match(emphCharPr, /<hh:bold\/>/);

    // Verify captionGap applied on object captions (tableCaption 600, figure caption 500) and table row heights scaled by 0.85 (24pt -> 20.4pt = 2040).
    assert.match(sectionXml, /<hp:caption side="TOP"[^>]*gap="600"/);
    assert.match(sectionXml, /<hp:caption side="BOTTOM"[^>]*gap="500"/);
    assert.match(sectionXml, /<hp:cellSz width="\d+" height="2040"\/>/);
});

test('writePdfHwpx coalesces identical-cid body runs for RHWP tracking without breaking byte-identical baseline or role isolation', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const { measureRhwpStyleFit } = await import('../../src/worker/node-style-fit.mjs');
    const plan = makeSyntheticPlan();
    const chars = ['전', '기', '설', '비', ' ', '점', '검', '결', '과', ' ', '보', '고', '서', '입', '니', '다'];
    let x = 60;
    const perCharRuns = chars.map(ch => {
        const w = ch === ' ' ? 4 : 11;
        const run = {
            text: ch,
            bbox: [x, 128, x + w, 140],
            style: { font: '함초롬바탕', size: 11 },
        };
        x += w;
        return run;
    });
    plan.blocks.splice(2, 0, {
        kind: 'paragraph',
        text: chars.join(''),
        size: 11,
        fontFamily: '함초롬바탕',
        source: { page: 1, line: 4, bbox: [60, 128, x, 140], baseline: 138, roleEvidence: { role: 'body' } },
        runs: perCharRuns,
    });
    const pictures = { 'img-1': makePng() };

    // Without styleFitProfile: XML outputs stay byte-identical across runs and preserve fragmented spans.
    const noProf1 = writePdfHwpx(plan, { pictures });
    const noProf2 = writePdfHwpx(plan, { pictures });
    const noProfZip1 = unzipSync(noProf1.bytes);
    const noProfZip2 = unzipSync(noProf2.bytes);
    assert.equal(strFromU8(noProfZip1['Contents/header.xml']), strFromU8(noProfZip2['Contents/header.xml']));
    const baseSectionXml = strFromU8(noProfZip1['Contents/section0.xml']);
    assert.equal(baseSectionXml, strFromU8(noProfZip2['Contents/section0.xml']));
    assert.equal(baseSectionXml.includes('<hp:t>전기설비 점검결과 보고서입니다</hp:t>'), false);

    // With roles.body.spacing = -4: identical-cid runs coalesce so RHWP measures hangul tracking cleanly,
    // while tableBody and caption keep their independent charPr spacing (0).
    const fitOut = writePdfHwpx(plan, {
        spec: { styleFitProfile: { schema: 'style-fit/1', roles: { body: { spacing: -4 } } } },
        pictures,
    });
    assert.equal(fitOut.review.styleFitApplied.roles.body.spacing, -4);
    assert.equal(fitOut.review.styleFitApplied.roles.caption.spacing, 0);
    assert.equal(fitOut.review.styleFitApplied.roles.tableBody.spacing, 0);
    const fitZip = unzipSync(fitOut.bytes);
    const fitSectionXml = strFromU8(fitZip['Contents/section0.xml']);
    assert.match(fitSectionXml, /<hp:t>전기설비 점검결과 보고서입니다<\/hp:t>/);

    const rhwpMeasured = await measureRhwpStyleFit(fitOut.bytes);
    const bodyTracking = rhwpMeasured?.measurement?.features?.['body.trackingHangul']?.value;
    assert.ok(Number.isFinite(bodyTracking) && bodyTracking < -2,
        `expected negative RHWP body.trackingHangul, got ${bodyTracking}`);
});

test('body spacing keeps a single owner for source spacers and explicit paragraph margins', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const { indexHwpxSection } = await import(engineRoot + 'hwpxPackage.js');
    const plan = makeSyntheticPlan();
    // Two body paragraphs separated by exactly 18.0pt (>12pt): block 0 top=121.65 + step=13.2 -> cursor=134.85; block 1 top=152.85 (baseline=162.2).
    plan.blocks = [
        {
            kind: 'paragraph',
            text: '첫 번째 본문 문단입니다.',
            size: 11,
            fontFamily: '함초롬바탕',
            source: { page: 1, line: 1, bbox: [60, 120, 260, 134], baseline: 131, roleEvidence: { role: 'body' } },
            runs: [{ text: '첫 번째 본문 문단입니다.', bbox: [60, 120, 260, 134], style: { font: '함초롬바탕', size: 11 } }],
        },
        {
            kind: 'paragraph',
            text: '두 번째 본문 문단입니다.',
            size: 11,
            fontFamily: '함초롬바탕',
            source: { page: 1, line: 2, bbox: [60, 151, 260, 165], baseline: 162.2, roleEvidence: { role: 'body' } },
            runs: [{ text: '두 번째 본문 문단입니다.', bbox: [60, 151, 260, 165], style: { font: '함초롬바탕', size: 11 } }],
        },
    ];

    // Non-flow path (positioned >12pt gap emits empty spacer paragraph with FIXED lineSpacing):
    const baseSpacerOut = writePdfHwpx(plan, { spec: { flowBodyPages: false } });
    const baseSpacerHeader = strFromU8(unzipSync(baseSpacerOut.bytes)['Contents/header.xml']);
    assert.match(baseSpacerHeader, /<hh:lineSpacing type="FIXED" value="1800" unit="HWPUNIT"\/>/);

    const scaledSpacerOut = writePdfHwpx(plan, {
        spec: { flowBodyPages: false, styleFitProfile: { schema: 'style-fit/1', roles: { body: { flowSpacingScale: 0.9 } } } },
    });
    assert.equal(scaledSpacerOut.review.styleFitApplied.roles.body.flowSpacingScale, 0.9);
    const scaledSpacerHeader = strFromU8(unzipSync(scaledSpacerOut.bytes)['Contents/header.xml']);
    assert.match(scaledSpacerHeader, /<hh:lineSpacing type="FIXED" value="1620" unit="HWPUNIT"\/>/);

    // Flow path (scales paraPr <hc:prev> on the following body paragraph) and explicit spaceBefore on body style:
    const baseFlowOut = writePdfHwpx(plan, {});
    assert.match(strFromU8(unzipSync(baseFlowOut.bytes)['Contents/header.xml']), /<hc:prev value="1800" unit="HWPUNIT"\/>/);
    const scaledFlowOut = writePdfHwpx(plan, {
        spec: { styleFitProfile: { schema: 'style-fit/1', roles: { body: { flowSpacingScale: 0.9 } } } },
    });
    assert.match(strFromU8(unzipSync(scaledFlowOut.bytes)['Contents/header.xml']), /<hc:prev value="1620" unit="HWPUNIT"\/>/);

    const spacedOut = writePdfHwpx(plan, {
        spec: { flowBodyPages: false, styleFitProfile: { schema: 'style-fit/1', roles: { body: { spaceBefore: 3 } } } },
    });
    assert.equal(spacedOut.review.styleFitApplied.roles.body.spaceBefore, 3);
    const spacedHeaderXml = strFromU8(unzipSync(spacedOut.bytes)['Contents/header.xml']);
    const bodyStyleMatch = /<hh:style\b[^>]*name="보고서 본문"[^>]*paraPrIDRef="(\d+)"/.exec(spacedHeaderXml);
    assert.ok(bodyStyleMatch, 'body named style exists');
    const bodyParaPr = new RegExp(`<hh:paraPr id="${bodyStyleMatch[1]}"[\\s\\S]*?<\\/hh:paraPr>`).exec(spacedHeaderXml)?.[0] || '';
    assert.match(bodyParaPr, /<hc:prev value="300" unit="HWPUNIT"\/>/);

    for (const flowBodyPages of [false, true]) {
        for (const before of [undefined, 2]) {
            const body = { spaceAfter: 3, ...(before == null ? {} : { spaceBefore: before }) };
            const { bytes } = writePdfHwpx(plan, {
                spec: { flowBodyPages, styleFitProfile: { schema: 'style-fit/1', roles: { body } } },
            });
            const entries = unzipSync(bytes);
            const header = strFromU8(entries['Contents/header.xml']);
            const { paragraphs } = indexHwpxSection(strFromU8(entries['Contents/section0.xml']), 'Contents/section0.xml');
            const shapes = paragraphs.filter(p => p.textSlots.some(slot => slot.text.includes('번째 본문')))
                .map(p => new RegExp(`<hh:paraPr id="${p.paragraphShapeId}"[\\s\\S]*?<\\/hh:paraPr>`).exec(header)[0]);
            assert.equal(shapes.length, 2);
            assert.match(shapes[0], /<hc:next value="300" unit="HWPUNIT"\/>/);
            assert.match(shapes[1], new RegExp(`<hc:prev value="${(before ?? 0) * 100}" unit="HWPUNIT"/>`));
            assert.doesNotMatch(header, /<hh:lineSpacing type="FIXED" value="1800" unit="HWPUNIT"\/>/);
        }
        const adjusted = writePdfHwpx(plan, {
            spec: { flowBodyPages, styleFitProfile: { schema: 'style-fit/1', roles: { body: { gapBeforeAdjustment: -4 } } } },
        });
        assert.equal(adjusted.review.styleFitApplied.roles.body.gapBeforeAdjustment, -4);
        const header = strFromU8(unzipSync(adjusted.bytes)['Contents/header.xml']);
        assert.match(header, flowBodyPages ? /<hc:prev value="1400" unit="HWPUNIT"\/>/ : /<hh:lineSpacing type="FIXED" value="1400" unit="HWPUNIT"\/>/);
        assert.match(header, /<hh:lineSpacing type="PERCENT" value="120" unit="HWPUNIT"\/>/);
    }
    plan.blocks[1].source.baseline -= 4;
    const { bytes } = writePdfHwpx(plan, {
        spec: { flowBodyPages: false, styleFitProfile: { schema: 'style-fit/1', roles: { body: { gapBeforeAdjustment: -4 } } } },
    });
    assert.match(strFromU8(unzipSync(bytes)['Contents/header.xml']), /<hh:lineSpacing type="FIXED" value="1000" unit="HWPUNIT"\/>/);
});

test('an OCR row boundary stays in one editable native paragraph when tracking changes', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const { indexHwpxSection } = await import(engineRoot + 'hwpxPackage.js');
    const { pdfBodyParagraphs } = await import(engineRoot + 'pdfBodyFlow.js');
    const plan = makeSyntheticPlan();
    const texts = ['시설 점검을 위한 입력 데이터를 앞선 측정 결과와 함께 비교하였고', '측정 내용의 차이를 같은 기준으로 검토했습니다.'];
    plan.blocks = pdfBodyParagraphs(texts.map((text, n) => {
        const top = 140 + n * 22;
        const bbox = [60, top, n ? 410 : 535, top + 13];
        return { kind: 'paragraph', text, size: 11, bold: false, fontFamily: '함초롬바탕',
            source: { page: 1, line: n, bbox, baseline: top + 11, ocr: true, roleEvidence: { role: 'body' } },
            runs: [{ text, bbox, style: { font: '함초롬바탕', size: 11, widthPercent: 97 } }] };
    }), 580);
    const profile = { schema: 'style-fit/1', roles: { body: { spacing: -3 } } };
    for (const keepOcrRowBreaks of [false, true]) {
        const { bytes } = writePdfHwpx(plan, { spec: { headingPagination: 'hybrid', styleFitProfile: { ...profile, keepOcrRowBreaks } } });
        const xml = strFromU8(unzipSync(bytes)['Contents/section0.xml']);
        const paragraphs = indexHwpxSection(xml, 'Contents/section0.xml').paragraphs.map(p => p.textSlots.map(slot => slot.text).join(''));
        assert.ok(paragraphs.includes(texts.join(keepOcrRowBreaks ? '\n' : ' ')));
    }
});

test('a hanging list at the source sheet opening keeps its lead with the continuation', async () => {
    const {writePdfHwpx}=await import(engineRoot+'pdfHwpxWriter.js');
    const {indexHwpxSection}=await import(engineRoot+'hwpxPackage.js');
    const plan=makeSyntheticPlan(), texts=['③ 장비 상태를 보고서에 기록하고', '확인 결과를 함께 검토합니다.'];
    plan.blocks=texts.map((text,n)=>{
        const top=85+n*24,bbox=[65+n*13,top,n?310:520,top+12];
        return {kind:'paragraph',text,size:11,bold:false,source:{page:1,line:n,bbox,baseline:top+10,roleEvidence:{role:'body'}}};
    });
    for(const keepOcrRowBreaks of [false,true]){
        const {bytes}=writePdfHwpx(plan,{spec:{headingPagination:'hybrid',styleFitProfile:{schema:'style-fit/1',keepOcrRowBreaks}}});
        const entries=unzipSync(bytes),section=strFromU8(entries['Contents/section0.xml']);
        const paragraphs=indexHwpxSection(section,'Contents/section0.xml').paragraphs;
        const list=paragraphs.find(p=>p.textSlots.map(slot=>slot.text).join('')===texts[0]);
        assert.ok(list);
        const header=strFromU8(entries['Contents/header.xml']);
        const style=new RegExp(`<hh:paraPr id="${list.paragraphShapeId}"[\\s\\S]*?<\\/hh:paraPr>`).exec(header)[0];
        assert.match(style,new RegExp(`keepWithNext="${Number(keepOcrRowBreaks)}"`));
    }
});

test('body ratio applies to native text and leaves measured OCR widths intact at any calibrated ratio', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const plan = makeSyntheticPlan();
    plan.blocks.splice(2, 0, {
        kind: 'paragraph',
        text: '일반 본문 문장입니다.',
        size: 11,
        fontFamily: '함초롬바탕',
        source: { page: 1, line: 4, bbox: [60, 128, 220, 140], baseline: 138, roleEvidence: { role: 'body' } },
        runs: [{ text: '일반 본문 문장입니다.', bbox: [60, 128, 220, 140], style: { font: '함초롬바탕', size: 11, widthPercent: 100 } }],
    }, {
        kind: 'paragraph',
        text: '압축된 OCR 본문 문장입니다.',
        size: 13.3,
        fontFamily: '함초롬바탕',
        source: { page: 1, line: 5, ocr: true, bbox: [60, 148, 420, 162], baseline: 159, roleEvidence: { role: 'body' } },
        runs: [{ text: '압축된 OCR 본문 문장입니다.', bbox: [60, 148, 420, 162], style: { font: '함초롬바탕', size: 13.3, widthPercent: 83 } }],
    }, {
        kind: 'paragraph',
        text: '보통 폭에 가까운 OCR 문장입니다.',
        size: 11,
        fontFamily: '함초롬바탕',
        source: { page: 1, line: 6, ocr: true, bbox: [60, 155, 420, 168], baseline: 166, roleEvidence: { role: 'body' } },
        runs: [{ text: '보통 폭에 가까운 OCR 문장입니다.', bbox: [60, 155, 420, 168], style: { font: '함초롬바탕', size: 11, widthPercent: 98 } }],
    });
    const pictures = { 'img-1': makePng() };

    const out = writePdfHwpx(plan, {
        spec: { styleFitProfile: { schema: 'style-fit/1', roles: { body: { ratio: 97 } } } },
        pictures,
    });
    assert.equal(out.review.styleFitApplied.roles.body.ratio, 97);

    const zip = unzipSync(out.bytes);
    const headerXml = strFromU8(zip['Contents/header.xml']);
    const sectionXml = strFromU8(zip['Contents/section0.xml']);

    const normalMatch = /<hp:run charPrIDRef="(\d+)"><hp:t>일반 본문 문장입니다\.<\/hp:t><\/hp:run>/.exec(sectionXml);
    const ocrMatch = /<hp:run charPrIDRef="(\d+)"><hp:t>압축된 OCR 본문 문장입니다\.<\/hp:t><\/hp:run>/.exec(sectionXml);
    const nearNormalMatch = /<hp:run charPrIDRef="(\d+)"><hp:t>보통 폭에 가까운 OCR 문장입니다\.<\/hp:t><\/hp:run>/.exec(sectionXml);
    assert.ok(normalMatch && ocrMatch && nearNormalMatch);
    const normalCharPr = new RegExp(`<hh:charPr id="${normalMatch[1]}"[\\s\\S]*?<\\/hh:charPr>`).exec(headerXml)?.[0] || '';
    const ocrCharPr = new RegExp(`<hh:charPr id="${ocrMatch[1]}"[\\s\\S]*?<\\/hh:charPr>`).exec(headerXml)?.[0] || '';
    assert.match(normalCharPr, /<hh:ratio [^>]*hangul="97"/);
    assert.match(ocrCharPr, /<hh:ratio [^>]*hangul="83"/);
    const nearNormalCharPr = new RegExp(`<hh:charPr id="${nearNormalMatch[1]}"[\\s\\S]*?<\\/hh:charPr>`).exec(headerXml)?.[0] || '';
    assert.match(nearNormalCharPr, /<hh:ratio [^>]*hangul="98"/);
});

test('table and continued-table sheet openings carry source leading via outMargin without spacer bloat', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const { openNativePreview } = await import('../../src/worker/node-native-preview.mjs');
    const makeCell = (row, column, text, yTop) => ({
        row, column, rowSpan: 1, colSpan: 1,
        text, size: 9, align: 'CENTER',
        bbox: [74 + column * 220, yTop, 294 + column * 220, yTop + 26],
        borders: { left: { type: 'SOLID', widthPt: 0.4 }, right: { type: 'SOLID', widthPt: 0.4 }, top: { type: 'SOLID', widthPt: 0.4 }, bottom: { type: 'SOLID', widthPt: 0.4 } },
        lines: [{ text, size: 9, baseline: yTop + 18, bbox: [80 + column * 220, yTop + 8, 220 + column * 220, yTop + 20], align: 'CENTER', runs: [{ text, bbox: [80 + column * 220, yTop + 8, 220 + column * 220, yTop + 20], style: { font: '함초롬바탕', size: 9 } }] }],
    });
    const buildTwoPagePlan = (capY) => {
        const plan = makeSyntheticPlan();
        plan.sourcePages.push({ ...plan.sourcePages[0], number: 2, printedPageNumber: 2 });
        plan.positionedPages = [1, 2];
        plan.furniture.push(
            { ...plan.furniture[0], sourcePage: 2 },
            { ...plan.furniture[1], sourcePage: 2, lines: [{ text: '- 2 -', size: 9, baseline: 816, bbox: [280, 806, 315, 819], fonts: ['함초롬바탕'] }] },
        );
        plan.pageDecorations.push({ sourcePage: 2, charts: [], rules: [], fills: [], paths: [], graphPartitions: [] });
        const p1Lines = Array.from({ length: 34 }, (_, i) => ({
            kind: 'paragraph',
            text: `첫쪽 채움 문장 ${i + 1}`,
            size: 10,
            fontFamily: '함초롬바탕',
            source: { page: 1, line: i + 1, bbox: [74, 84 + i * 19, 490, 96 + i * 19], baseline: 94 + i * 19, roleEvidence: { role: 'body' } },
            runs: [{ text: `첫쪽 채움 문장 ${i + 1}`, bbox: [74, 84 + i * 19, 490, 96 + i * 19], style: { font: '함초롬바탕', size: 10 } }],
        }));
        const p2Table = {
            kind: 'table',
            caption: '<표 계속>',
            captionSource: { text: '<표 계속>', size: 10, bbox: [74, capY, 134, capY + 13], baseline: capY + 11, fonts: ['함초롬돋움'] },
            table: {
                id: 'tbl-2', rows: 2, columns: 2, columnWidths: [220, 220], rowHeights: [26, 26],
                headerRows: [0], bbox: [74, capY + 20, 514, capY + 72],
                cells: [makeCell(0, 0, '항목', capY + 20), makeCell(0, 1, '값', capY + 20), makeCell(1, 0, '표셀값', capY + 46), makeCell(1, 1, '정상', capY + 46)],
            },
            source: { page: 2, bbox: [74, capY + 20, 514, capY + 72] },
        };
        plan.blocks = [...p1Lines, p2Table];
        return plan;
    };
    const renderLead = async (capY) => {
        const out = writePdfHwpx(buildTwoPagePlan(capY), {
            spec: { flowBodyPages: true, headingPagination: 'hybrid', styleFitProfile: { schema: 'style-fit/1', page: { margins: { top: 42.67, bottom: 56.75 }, headerOffset: 40.71, footerOffset: 20 } } },
        });
        const entries = unzipSync(out.bytes);
        const sectionXml = strFromU8(entries['Contents/section0.xml']);
        const outMargin = /<hp:outMargin ([^/>]+)\/>[\s\S]{0,600}<hp:t>&lt;표 계속&gt;<\/hp:t>/.exec(sectionXml)?.[1];
        const { document, dispose } = await openNativePreview(out.bytes);
        try {
            assert.equal(document.pageCount(), 2);
            const layout = JSON.parse(document.getPageTextLayout(1));
            const cellRun = layout.runs.find(r => r.text.includes('표셀값'));
            assert.ok(cellRun);
            return { outMargin, y: cellRun.y * 0.75 };
        } finally { dispose(); }
    };
    const flushTop = await renderLead(80);
    const insetTop = await renderLead(92);
    assert.match(flushTop.outMargin, /top="0"/);
    assert.match(insetTop.outMargin, /top="(?:3\d\d|4\d\d|[5-9]\d\d|\d{4})"/);
    assert.ok(insetTop.y - flushTop.y > 4, JSON.stringify({ flushTop, insetTop }));
});

test('overlapping formula containers merge horizontally disjoint rows and keep zero overlaps', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const { checkLineLayout } = await import('../../src/worker/node-line-layout.mjs');
    const plan = makeSyntheticPlan();
    plan.furniture = [];
    plan.pageDecorations = [{
        sourcePage: 1, charts: [], paths: [], graphPartitions: [],
        fills: [{ bbox: [72, 86, 522, 182], color: '#F2F2F2', operator: 1 }],
        rules: [
            { axis: 'h', at: 86, start: 72, end: 522, widthPt: 0.5, operator: 2 },
            { axis: 'h', at: 182, start: 72, end: 522, widthPt: 0.5, operator: 3 },
            { axis: 'v', at: 72, start: 86, end: 182, widthPt: 0.5, operator: 4 },
            { axis: 'v', at: 522, start: 86, end: 182, widthPt: 0.5, operator: 5 },
        ],
    }];
    const mk = (line, text, bbox, baseline, size = 10, tabs = []) => ({
        kind: 'paragraph', text, size, fontFamily: '함초롬바탕', paintOrder: 10,
        source: { page: 1, line, bbox, baseline, roleEvidence: { role: 'body' } },
        runs: tabs.length ? tabs : [{ text, bbox, style: { font: '함초롬바탕', size } }],
    });
    plan.blocks = [
        mk(1, '분자식 설명 내용입니다', [174, 96, 430, 108], 106, 10),
        mk(2, '단상 3선식 : × 100 [%]', [95, 104, 511, 118], 116, 12.7),
        mk(3, '총 부하설비용량 × (1/2)', [252, 115, 358, 127], 125, 10),
        mk(4, '각 전선에 접속되는 단상부하 총 설비용량의 차', [173, 144, 436, 155], 153.7, 10),
        mk(5, '삼상 3선식', [95, 144.5, 156, 159], 157, 12.7),
        mk(6, ': × 100 [%]', [161, 152, 511, 167], 165, 12.7),
        mk(7, '총 부하설비용량 × (1/3)', [252, 162, 358, 174], 172, 10),
        mk(8, '2) 분석 결과', [95, 210, 180, 224], 222, 12),
    ];
    const out = writePdfHwpx(plan, { spec: { flowBodyPages: true, headingPagination: 'hybrid' } });
    const sec = strFromU8(unzipSync(out.bytes)['Contents/section0.xml']);
    assert.ok(sec.includes('삼상 3선식') && sec.includes('<hp:tab'));
    const sameRow = [...sec.matchAll(/<hp:p [^>]*>([\s\S]*?)<\/hp:p>/g)].find(m => m[1].includes('삼상 3선식'));
    assert.ok(sameRow && sameRow[1].includes('× 100 [%]'));
    const layout = await checkLineLayout(out.bytes);
    assert.equal(layout.count, 0);
});

test('inferred body right boundary applies to native and co-located overflowing OCR paragraphs without wrapping pure-OCR pages', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const plan = makeSyntheticPlan();
    plan.sourcePages.push({ ...plan.sourcePages[0], number: 2, printedPageNumber: 2 });
    plan.positionedPages = [1, 2];
    plan.pageDecorations.push({ sourcePage: 2, charts: [], rules: [], fills: [], paths: [], graphPartitions: [] });
    const wrapped = (text, page, line, y) => ({
        kind: 'paragraph', text, size: 11, fontFamily: '함초롬바탕',
        source: { page, line, bbox: [130, y, 524, y + 36], baseline: y + 10, roleEvidence: { role: 'body' } },
        flowLines: [
            { kind: 'paragraph', text: text.slice(0, 20), size: 11, source: { page, line, bbox: [130, y, 524, y + 12], baseline: y + 10 }, runs: [{ text: text.slice(0, 20), bbox: [130, y, 524, y + 12], style: { font: '함초롬바탕', size: 11 } }] },
            { kind: 'paragraph', text: text.slice(20), size: 11, source: { page, line: line + 1, bbox: [145, y + 18, 340, y + 30], baseline: y + 28 }, runs: [{ text: text.slice(20), bbox: [145, y + 18, 340, y + 30], style: { font: '함초롬바탕', size: 11 } }] },
        ],
    });
    const ocrLong = {
        kind: 'paragraph',
        text: '보조설비 운전 상태를 현장에서 육안으로 확인하고 기록을 보관하며 이상 유무를 점검한다.',
        size: 11, fontFamily: '함초롬바탕',
        source: { page: 2, line: 1, ocr: true, bbox: [130, 120, 533, 134], baseline: 131, roleEvidence: { role: 'body' } },
        runs: [{ text: '보조설비 운전 상태를 현장에서 육안으로 확인하고 기록을 보관하며 이상 유무를 점검한다.', bbox: [130, 120, 533, 134], style: { font: '함초롬바탕', size: 11, widthPercent: 84 } }],
    };
    const ocrMixed = { ...ocrLong, source: { ...ocrLong.source, page: 1, bbox: [130, 210, 533, 224], baseline: 221 }, runs: [{ ...ocrLong.runs[0], bbox: [130, 210, 533, 224] }] };
    const wideAnchorTable = { ...plan.blocks[4], source: { page: 2, bbox: [70, 200, 534, 248] }, table: { ...plan.blocks[4].table, bbox: [70, 200, 534, 248] } };
    plan.blocks = [
        wrapped('첫째 본문 문단 첫 줄이 오른쪽 경계까지 차고 다음 줄로 이어집니다.', 1, 1, 90),
        wrapped('둘째 본문 문단 첫 줄도 동일한 오른쪽 경계에서 줄바꿈이 발생합니다.', 1, 3, 150),
        ocrMixed,
        ocrLong,
        wideAnchorTable,
    ];
    const out = writePdfHwpx(plan, { spec: { flowBodyPages: true, headingPagination: 'hybrid' }, pictures: { 'img-1': makePng() } });
    const entries = unzipSync(out.bytes);
    const hdr = strFromU8(entries['Contents/header.xml']);
    const secs = Object.keys(entries).filter(k => k.includes('section')).map(k => strFromU8(entries[k])).join('');
    const nativeMatches = [...secs.matchAll(/<hp:p [^>]*paraPrIDRef="(\d+)"[^>]*>([\s\S]*?)<\/hp:p>/g)].filter(m => m[2].includes('첫째 본문'));
    const ocrMatches = [...secs.matchAll(/<hp:p [^>]*paraPrIDRef="(\d+)"[^>]*>([\s\S]*?)<\/hp:p>/g)].filter(m => m[2].includes('보조설비 운전'));
    assert.equal(nativeMatches.length, 1);
    assert.equal(ocrMatches.length, 2);
    const rightOf = m => Number(/<hc:right value="(\d+)"/.exec(hdr.match(new RegExp(`<hh:paraPr id="${m[1]}"[\\s\\S]*?</hh:paraPr>`))?.[0] || '')?.[1] || 0);
    const ratioOf = m => Number(/<hh:ratio hangul="(\d+)"/.exec(hdr.match(new RegExp(`<hh:charPr id="${/charPrIDRef="(\d+)"/.exec(m[2])[1]}"[\\s\\S]*?</hh:charPr>`))?.[0] || '')?.[1] || 100);
    assert.ok(rightOf(nativeMatches[0]) >= 1200, `expected native right reserve >= 1200 HWPUNIT, got ${rightOf(nativeMatches[0])}`);
    assert.ok(rightOf(ocrMatches[0]) >= 1200, `expected co-located OCR right reserve >= 1200 HWPUNIT, got ${rightOf(ocrMatches[0])}`);
    assert.ok(ratioOf(ocrMatches[0]) < 84, `expected co-located OCR width ratio clamped below 84, got ${ratioOf(ocrMatches[0])}`);
    assert.equal(rightOf(ocrMatches[1]), 0);
    assert.equal(ratioOf(ocrMatches[1]), 84);
});

test('printedPitch retains 230% measured multi-line pitch near 2.3x size without emitting phantom spacer', async () => {
    const { printedPitch } = await import(engineRoot + 'pdfTypesetting/printedGeometry.js');
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const pitch = printedPitch({
        kind: 'paragraph',
        text: '합성 문단의 줄간격 측정은 기준선 간격과 글자 크기를 비교한다.',
        size: 11.04,
        lineHeight: 25.325,
        source: { page: 1, line: 1, bbox: [145.9, 242.2, 524.5, 280.2], baseline: 252.2 },
    });
    assert.deepEqual(pitch, { percent: 230, observedPt: 25.325 });
    const plan = makeSyntheticPlan();
    plan.blocks = [
        {
            kind: 'paragraph',
            text: '합성 문단의 줄간격 측정은 기준선 간격과 글자 크기를 비교한다. 다음 줄을 이어서 둔다.',
            size: 11.04,
            lineHeight: 25.325,
            fontFamily: '함초롬바탕',
            source: { page: 1, line: 1, bbox: [145.9, 242.2, 524.5, 280.2], baseline: 252.2, roleEvidence: { role: 'body' } },
            flowLines: [
                { kind: 'paragraph', text: '합성 문단의 줄간격 측정은 기준선 간격과 글자 크기를 비교한다.', size: 11.04, source: { page: 1, line: 1, bbox: [145.9, 242.2, 524.5, 255.4], baseline: 252.2 }, runs: [{ text: '합성 문단의 줄간격 측정은 기준선 간격과 글자 크기를 비교한다.', bbox: [145.9, 242.2, 524.5, 255.4], style: { font: '함초롬바탕', size: 11.04 } }] },
                { kind: 'paragraph', text: '다음 줄을 이어서 둔다.', size: 11.04, source: { page: 1, line: 2, bbox: [145.9, 267.5, 320, 280.2], baseline: 277.5 }, runs: [{ text: '다음 줄을 이어서 둔다.', bbox: [145.9, 267.5, 320, 280.2], style: { font: '함초롬바탕', size: 11.04 } }] },
            ],
        },
        {
            kind: 'paragraph',
            text: '② 유량계',
            size: 11.04,
            fontFamily: '함초롬바탕',
            source: { page: 1, line: 3, bbox: [130.9, 292.8, 175.1, 305.5], baseline: 302.8, roleEvidence: { role: 'body' } },
            runs: [{ text: '② 유량계', bbox: [130.9, 292.8, 175.1, 305.5], style: { font: '함초롬바탕', size: 11.04 } }],
        },
    ];
    const out = writePdfHwpx(plan, { spec: { flowBodyPages: true, headingPagination: 'hybrid' } });
    const entries = unzipSync(out.bytes);
    const hdr = strFromU8(entries['Contents/header.xml']);
    const sec = Object.keys(entries).filter(k => k.includes('section')).map(k => strFromU8(entries[k])).join('');
    const pMulti = [...sec.matchAll(/<hp:p [^>]*paraPrIDRef="(\d+)"[^>]*>([\s\S]*?)<\/hp:p>/g)].find(m => m[2].includes('기준선 간격'));
    assert.ok(pMulti);
    const paraPr = hdr.match(new RegExp(`<hh:paraPr id="${pMulti[1]}"[\\s\\S]*?</hh:paraPr>`))?.[0] || '';
    assert.match(paraPr, /<hh:lineSpacing type="PERCENT" value="230"/);
    assert.doesNotMatch(hdr, /<hh:lineSpacing type="FIXED" value="24\d\d"/);
});

test('plain odd/even headers preserve source horizontal insets relative to active section margins and stay within header band', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const { rhwpFitPages } = await import('../../src/worker/node-style-fit.mjs');
    const plan = makeSyntheticPlan();
    plan.sourcePages = [
        { ...plan.sourcePages[0], number: 1, printedPageNumber: 1 },
        { ...plan.sourcePages[0], number: 2, printedPageNumber: 2 },
    ];
    plan.positionedPages = [1, 2];
    const bandFills = Array.from({ length: 10 }, (_, i) => ({
        bbox: [70.92 + i * 45.36, 57.96, 70.92 + (i + 1) * 45.36, 60.96],
        color: '#224466',
        operator: 50 + i,
    }));
    plan.furniture = [
        {
            kind: 'header', sourcePage: 1, applyPageType: 'ODD', scopeEvidence: { origin: 'inferred', pages: [1] },
            lines: [{ text: '5. 전기 및 계측제어 설비 분야', bbox: [379.44, 41.16, 524.22, 52.61], baseline: 50.8, size: 10, fonts: ['HY견고딕'], runs: [{ text: '5. 전기 및 계측제어 설비 분야', bbox: [379.44, 41.16, 524.22, 52.61], style: { font: 'HY견고딕', size: 10 } }] }],
            tables: [], images: [], fills: bandFills, paths: [], rules: [],
        },
        {
            kind: 'header', sourcePage: 2, applyPageType: 'EVEN', scopeEvidence: { origin: 'inferred', pages: [2] },
            lines: [{ text: '2025년도 시설 기술진단', bbox: [70.92, 41.16, 220.5, 52.61], baseline: 50.8, size: 10, fonts: ['HY견고딕'], runs: [{ text: '2025년도 시설 기술진단', bbox: [70.92, 41.16, 220.5, 52.61], style: { font: 'HY견고딕', size: 10 } }] }],
            tables: [], images: [], fills: bandFills, paths: [], rules: [],
        },
    ];
    plan.blocks = [
        { kind: 'paragraph', text: '홀수 쪽 본문 문단입니다.', size: 10, fontFamily: '함초롬바탕', source: { page: 1, line: 1, bbox: [70, 95, 300, 108], baseline: 105, roleEvidence: { role: 'body' } } },
        { kind: 'paragraph', text: '짝수 쪽 본문 문단입니다.', size: 10, fontFamily: '함초롬바탕', source: { page: 2, line: 1, bbox: [70, 95, 300, 108], baseline: 105, roleEvidence: { role: 'body' } } },
    ];
    const out = writePdfHwpx(plan, { spec: { flowBodyPages: false, margins: { header: 14.36 } } });
    const pages = await rhwpFitPages(out.bytes, undefined, { sampleRaster: false });
    const list = Array.isArray(pages) ? pages : pages.pages;
    assert.equal(list.length, 2);
    const oddGlyphs = list[0].glyphs.filter(g => g.baseline < 65);
    const evenGlyphs = list[1].glyphs.filter(g => g.baseline < 65);
    const oddRight = Math.max(...oddGlyphs.map(g => g.x + g.width));
    const evenLeft = Math.min(...evenGlyphs.map(g => g.x));
    assert.ok(Math.abs(oddRight - 524.22) <= 1, `odd header right=${oddRight} expected ~524.22`);
    assert.ok(oddRight <= 524.55, `odd header right=${oddRight} exceeded band right`);
    assert.ok(Math.abs(evenLeft - 70.92) <= 1, `even header left=${evenLeft} expected ~70.92`);
    const entries = unzipSync(out.bytes);
    const hdr = strFromU8(entries['Contents/header.xml']);
    const sec = strFromU8(entries['Contents/section0.xml']);
    const oddHeader = sec.match(/<hp:header [^>]*applyPageType="ODD"[^>]*>[\s\S]*?<\/hp:header>/)?.[0] || '';
    const oddPid = oddHeader.match(/paraPrIDRef="(\d+)"/)?.[1];
    const oddRightMargin = Number(/<hc:right value="(\d+)"/.exec(hdr.match(new RegExp(`<hh:paraPr id="${oddPid}"[\\s\\S]*?</hh:paraPr>`))?.[0] || '')?.[1] || 0);
    assert.ok(oddRightMargin >= 1400 && oddRightMargin <= 1500, `expected odd header right margin ~1436, got ${oddRightMargin}`);
});

test('carryTableLeading zeros wrapper paraPr prev so Hancom does not double-apply table top leading', async () => {
    const { writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const makeCell = (row, column, text, yTop) => ({
        row, column, rowSpan: 1, colSpan: 1,
        text, size: 9, align: 'CENTER',
        bbox: [74 + column * 220, yTop, 294 + column * 220, yTop + 26],
        borders: { left: { type: 'SOLID', widthPt: 0.4 }, right: { type: 'SOLID', widthPt: 0.4 }, top: { type: 'SOLID', widthPt: 0.4 }, bottom: { type: 'SOLID', widthPt: 0.4 } },
        lines: [{ text, size: 9, baseline: yTop + 18, bbox: [80 + column * 220, yTop + 8, 220 + column * 220, yTop + 20], align: 'CENTER', runs: [{ text, bbox: [80 + column * 220, yTop + 8, 220 + column * 220, yTop + 20], style: { font: '함초롬바탕', size: 9 } }] }],
    });
    const plan = makeSyntheticPlan();
    plan.sourcePages.push({ ...plan.sourcePages[0], number: 2, printedPageNumber: 2 });
    plan.positionedPages = [1, 2];
    plan.furniture.push(
        { ...plan.furniture[0], sourcePage: 2 },
        { ...plan.furniture[1], sourcePage: 2, lines: [{ text: '- 2 -', size: 9, baseline: 816, bbox: [280, 806, 315, 819], fonts: ['함초롬바탕'] }] },
    );
    plan.pageDecorations.push({ sourcePage: 2, charts: [], rules: [], fills: [], paths: [], graphPartitions: [] });
    const p1Lines = Array.from({ length: 34 }, (_, i) => ({
        kind: 'paragraph',
        text: `첫쪽 본문 ${i + 1}`,
        size: 10,
        fontFamily: '함초롬바탕',
        source: { page: 1, line: i + 1, bbox: [74, 84 + i * 19, 490, 96 + i * 19], baseline: 94 + i * 19, roleEvidence: { role: 'body' } },
        runs: [{ text: `첫쪽 본문 ${i + 1}`, bbox: [74, 84 + i * 19, 490, 96 + i * 19], style: { font: '함초롬바탕', size: 10 } }],
    }));
    const capY = 89.2;
    const p2Table = {
        kind: 'table',
        caption: '<표 1> 점검결과',
        captionSource: { text: '<표 1> 점검결과', size: 10, bbox: [74, capY, 180, capY + 13], baseline: capY + 11, fonts: ['함초롬돋움'] },
        table: {
            id: 'tbl-2', rows: 2, columns: 2, columnWidths: [220, 220], rowHeights: [26, 26],
            headerRows: [0], bbox: [74, capY + 20, 514, capY + 72],
            cells: [makeCell(0, 0, '항목', capY + 20), makeCell(0, 1, '값', capY + 20), makeCell(1, 0, '표셀값', capY + 46), makeCell(1, 1, '정상', capY + 46)],
        },
        source: { page: 2, bbox: [74, capY + 20, 514, capY + 72] },
    };
    plan.blocks = [...p1Lines, p2Table];
    const out = writePdfHwpx(plan, {
        spec: { flowBodyPages: true, headingPagination: 'hybrid', styleFitProfile: { schema: 'style-fit/1', page: { margins: { top: 42.67, bottom: 56.75 }, headerOffset: 40.71, footerOffset: 20 } } },
    });
    const entries = unzipSync(out.bytes);
    const hdr = strFromU8(entries['Contents/header.xml']);
    const sec = strFromU8(entries['Contents/section0.xml']);
    const tblPos = sec.indexOf('<hp:tbl ', sec.lastIndexOf('첫쪽 본문 34'));
    assert.ok(tblPos > 0);
    const wrapOpen = sec.slice(sec.lastIndexOf('<hp:p ', tblPos), tblPos);
    const wrapPid = /paraPrIDRef="(\d+)"/.exec(wrapOpen)?.[1];
    assert.ok(wrapPid);
    const outTop = /<hp:outMargin [^>]*top="(\d+)"/.exec(sec.slice(tblPos, tblPos + 900))?.[1];
    assert.ok(Number(outTop) > 200, `expected outMargin top > 200, got ${outTop}`);
    const paraStyle = new RegExp(`<hh:paraPr id="${wrapPid}"[\\s\\S]*?</hh:paraPr>`).exec(hdr)?.[0] || '';
    const prevVal = Number(/<hc:prev value="(\d+)"/.exec(paraStyle)?.[1] ?? -1);
    assert.equal(prevVal, 0, `expected wrapper paraPr prev=0 when carryTableLeading owns outMargin top, got ${prevVal}`);
});

test('printedPitch includes 2.3x-2.35x single-line pitch and keptHeadingBreak guards tight captioned tables/figure-bands', async () => {
    const { printedPitch } = await import(engineRoot + 'pdfTypesetting/printedGeometry.js');
    const { keptHeadingBreak } = await import(engineRoot + 'pdfTypesetting/sourceHeadingBreak.js');
    const block = { kind: 'paragraph', text: '첫째 본문 줄입니다.', size: 11, source: { bbox: [70, 500, 380, 513], baseline: 511 } };
    const next = { kind: 'paragraph', text: '둘째 본문 줄입니다.', size: 11, source: { bbox: [70, 525.33, 380, 538.33], baseline: 536.33 } };
    assert.equal(printedPitch(block, next)?.percent, 230);

    const prev = { page: { kind: 'body', number: 1 }, blocks: [{ kind: 'paragraph', source: { bbox: [70, 695, 450, 725] } }] };
    const makeCurrent = (bottom, isBand) => ({
        page: { kind: 'body', number: 2 },
        blocks: [
            { kind: 'paragraph', text: '2) 교정(영점, 스팬 조절 등)', size: 12, source: { bbox: [70, 90, 260, 102], roleEvidence: { role: 'body' } } },
            { kind: 'paragraph', text: '후속 본문 줄', size: 11, source: { bbox: [70, 120, 480, 134], roleEvidence: { role: 'body' } } },
            ...(isBand ? [
                { kind: 'picture', image: { id: 'p1', bbox: [75, 547, 296, 701] }, source: { bbox: [75, 547, 296, 701] } },
                { kind: 'picture', image: { id: 'p2', bbox: [299, 547, 414, 701] }, source: { bbox: [299, 547, 414, 701] } },
                { kind: 'paragraph', text: '<그림 5-3-2> 현장계측기 설치 현황', size: 12, source: { bbox: [180, bottom - 12, 410, bottom] } },
            ] : [
                { kind: 'table', caption: '<표 5-2-1> 전기설비 점검현황', source: { bbox: [75, 464, 520, bottom] } },
            ]),
        ],
    });
    assert.ok(keptHeadingBreak(prev, makeCurrent(743.46, false), 765.15));
    assert.equal(keptHeadingBreak(prev, makeCurrent(755.4, false), 765.15), null);
    assert.equal(keptHeadingBreak(prev, makeCurrent(752.78, true), 765.15), null);

    // Low-headroom orphan (<24pt), <=3-line kept follow after plate, and framed box at page top
    const tightPrev = { page: { kind: 'body', number: 1 }, blocks: [{ kind: 'paragraph', source: { bbox: [70, 735, 450, 749.7] } }] };
    assert.ok(keptHeadingBreak(tightPrev, makeCurrent(730, false), 765.15));

    const platePrev = { page: { kind: 'body', number: 1 }, blocks: [{ kind: 'table', source: { bbox: [70, 520, 520, 669] } }] };
    const keptFollowCurrent = {
        page: { kind: 'body', number: 2 },
        blocks: [
            { kind: 'paragraph', text: '2) 분석 결과', size: 12, source: { bbox: [115, 88.3, 190, 102.1], roleEvidence: { role: 'body' } } },
            { kind: 'paragraph', text: '요약 문단 3줄', size: 11, flowLines: [{ source: { bbox: [115, 115, 500, 131] } }, { source: { bbox: [115, 141, 500, 156] } }, { source: { bbox: [115, 166, 500, 181.6] } }], source: { bbox: [115, 115, 500, 181.6], roleEvidence: { role: 'body' } } },
        ],
    };
    assert.ok(keptHeadingBreak(platePrev, keptFollowCurrent, 765.15));

    const boxPrev = { page: { kind: 'body', number: 1 }, blocks: [{ kind: 'paragraph', source: { bbox: [70, 710, 450, 733.3] } }] };
    const boxCur = { page: { kind: 'body', number: 2 }, blocks: [{ kind: 'paragraph', text: '수식 상자 첫 줄', size: 10, source: { bbox: [228, 102, 367, 113.7], roleEvidence: { role: 'body' } } }] };
    const boxDec = {
        fills: [],
        rules: [
            { axis: 'h', at: 86.5, start: 101.6, end: 493.8 },
            { axis: 'h', at: 145, start: 101.6, end: 493.8 },
            { axis: 'v', at: 101.8, start: 86.5, end: 145 },
            { axis: 'v', at: 493.6, start: 86.5, end: 145 },
        ],
    };
    assert.ok(keptHeadingBreak(boxPrev, boxCur, 765.15, boxDec));
});

test('hanging list continuations merge with negative intent and JUSTIFY against inferred native right reserve', async () => {
    const { pdfAuthoringPlan, writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const { indexHwpxSection } = await import(engineRoot + 'hwpxPackage.js');
    const projectId = 'project:hanging-justify';
    const mkLine = (text, left, top, right, lineNo) => ({
        text, size: 11, bold: false, fontFamily: '함초롬바탕',
        bbox: [left, top, right, top + 12], baseline: top + 10, line: lineNo,
        runs: [{ text, bbox: [left, top, right, top + 12], style: { font: '함초롬바탕', size: 11 } }],
    });
    const analysis = {
        schema: 'hwpx-harness-pdf-analysis/1',
        projectId,
        source: { sha256: 'c'.repeat(64) },
        pages: [{
            number: 1, widthPt: 595.28, heightPt: 841.86, kind: 'body', chapter: '제5장 테스트',
            images: [], tables: [], decorationLines: [],
            lines: [
                mkLine('① 첫 번째 항목의 조건에 사용하는가 등 중요도에 따라 다른 동종', 130.92, 120, 524.56, 1),
                mkLine('기기를 대신 교환해서 사용하는 등의 응급처치를 한다.', 145.08, 145, 388.50, 2),
                mkLine('② 두 번째 항목의 조건이 단순한 고장인지 아닌지를 확인하고', 130.92, 175, 524.51, 3),
                mkLine('취급설명서에 따라 판단 구별하여 예비품과 교환한다.', 145.08, 200, 370.54, 4),
            ],
        }],
    };
    const plan = pdfAuthoringPlan(analysis, { pages: [1] }, projectId, 'reference');
    assert.equal(plan.blocks.length, 2);
    assert.equal(plan.blocks[0].flowLines.length, 2);
    const { bytes } = writePdfHwpx(plan, { spec: { headingPagination: 'hybrid' } });
    const entries = unzipSync(bytes);
    const header = strFromU8(entries['Contents/header.xml']);
    const section = strFromU8(entries['Contents/section0.xml']);
    const first = indexHwpxSection(section, 'Contents/section0.xml').paragraphs
        .find(p => p.textSlots.map(s => s.text).join('').includes('첫 번째 항목'));
    assert.ok(first);
    assert.match(first.textSlots.map(s => s.text).join(''), /다른 동종 기기를/);
    const paraXml = new RegExp(`<hh:paraPr id="${first.paragraphShapeId}"[\\s\\S]*?<\\/hh:paraPr>`).exec(header)[0];
    assert.match(paraXml, /<hh:align horizontal="JUSTIFY"/);
    assert.match(paraXml, /<hc:intent value="-1416" unit="HWPUNIT"\/>/);
    assert.match(paraXml, /<hc:left value="7423" unit="HWPUNIT"\/>/);
    assert.match(paraXml, /<hc:right value="1183" unit="HWPUNIT"\/>/);
});

test('normalizeBodyRunTracking unifies fragmented Hangul jitter without altering zero-spaced subheadings or wrap boundaries', async () => {
    const { normalizeBodyRunTracking } = await import(engineRoot + 'pdfTypesetting/bodyTracking.js');
    const { pdfAuthoringPlan, writePdfHwpx } = await import(engineRoot + 'pdfHwpxWriter.js');
    const jittered = [
        { text: '합', typography: { font: '함초롬바탕', sizePt: 10, widthPercent: 100, spacingPercent: -4, bold: false } },
        { text: '성', typography: { font: '함초롬바탕', sizePt: 10, widthPercent: 100, spacingPercent: -5, bold: false } },
        { text: '글', typography: { font: '함초롬바탕', sizePt: 10, widthPercent: 100, spacingPercent: 9, bold: false } },
        { text: ' ', typography: { font: '함초롬바탕', sizePt: 10, widthPercent: 100, spacingPercent: 0, bold: false, useFontSpace: true } },
        { text: '자', typography: { font: '함초롬바탕', sizePt: 10, widthPercent: 100, spacingPercent: -5, bold: false } },
        { text: '간', typography: { font: '함초롬바탕', sizePt: 10, widthPercent: 100, spacingPercent: -4, bold: false } },
        { text: '의', typography: { font: '함초롬바탕', sizePt: 10, widthPercent: 100, spacingPercent: 0, bold: false } },
    ];
    const normalized = normalizeBodyRunTracking(jittered);
    assert.equal(normalized.changed, true);
    assert.deepEqual(normalized.runs.map(r => r.typography.spacingPercent), [-4, -4, -4, 0, -4, -4, 0]);

    const subheading = [
        { text: '1)', typography: { font: '함초롬바탕', sizePt: 12, spacingPercent: 0, bold: true } },
        { text: ' ', typography: { font: '함초롬바탕', sizePt: 12, spacingPercent: 0, bold: true } },
        { text: '요약항목', typography: { font: '함초롬바탕', sizePt: 12, spacingPercent: 0, bold: true } },
    ];
    assert.equal(normalizeBodyRunTracking(subheading).changed, false);

    const projectId = 'project:body-tracking-coalesce';
    let cursorX = 72;
    const mkRun = (text, sp) => {
        const w = text.length * 9.5;
        const r = {
            text, bbox: [cursorX, 140, cursorX + w, 152],
            style: { font: '함초롬바탕', size: 10, widthPercent: 100, spacingPercent: sp },
            ...(sp ? { trackingSources: [{ supported: true, fontSize: 10, charSpace: 0, tjAdjustment: -sp * 10, operator: 1, glyphIndex: 0, spacingPercent: sp }] } : {}),
        };
        cursorX += w;
        return r;
    };
    const runs = [
        mkRun('합', -4), mkRun('성', -5), mkRun('문', 9), mkRun(' ', 0),
        mkRun('자', -5), mkRun('간', -4), mkRun('정규', -5), mkRun('화', 9), mkRun(' ', 0),
        mkRun('동', -5), mkRun('작확', -4), mkRun('인', -5), mkRun('용', 9),
    ];
    const analysis = {
        schema: 'hwpx-harness-pdf-analysis/1',
        projectId,
        source: { sha256: 'd'.repeat(64) },
        pages: [{
            number: 1, widthPt: 595.28, heightPt: 841.86, kind: 'body', chapter: '제5장 테스트',
            images: [], tables: [], decorationLines: [],
            lines: [
                { text: '1) 요약항목', size: 12, bold: true, fontFamily: '함초롬바탕', bbox: [72, 110, 140, 124], baseline: 120, line: 1,
                    runs: [{ text: '1) 요약항목', bbox: [72, 110, 140, 124], style: { font: '함초롬바탕', size: 12, spacingPercent: 0 } }] },
                { text: '합성문 자간정규화 동작확인용', size: 10, bold: false, fontFamily: '함초롬바탕', bbox: [72, 140, cursorX, 152], baseline: 150, line: 2, runs },
            ],
        }],
    };
    const plan = pdfAuthoringPlan(analysis, { pages: [1] }, projectId, 'reference');
    const { bytes } = writePdfHwpx(plan, { spec: { headingPagination: 'hybrid' } });
    const entries = unzipSync(bytes);
    const header = strFromU8(entries['Contents/header.xml']);
    const section = strFromU8(entries['Contents/section0.xml']);
    assert.match(section, /<hp:run charPrIDRef="(\d+)"><hp:t>합성문<\/hp:t><\/hp:run><hp:run charPrIDRef="\d+"><hp:t> <\/hp:t><\/hp:run><hp:run charPrIDRef="\1"><hp:t>자간정규화<\/hp:t><\/hp:run><hp:run charPrIDRef="\d+"><hp:t> <\/hp:t><\/hp:run><hp:run charPrIDRef="\1"><hp:t>동작확인용<\/hp:t><\/hp:run>/);
    const runCid = /<hp:run charPrIDRef="(\d+)"><hp:t>합성문<\/hp:t><\/hp:run>/.exec(section)[1];
    const charXml = new RegExp(`<hh:charPr id="${runCid}"[\\s\\S]*?<\\/hh:charPr>`).exec(header)[0];
    assert.match(charXml, /<hh:spacing [^>]*hangul="-4"/);
});
