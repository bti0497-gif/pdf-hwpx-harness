const test=require('node:test'),assert=require('node:assert/strict');
test('text layer, OCR, overlap and appearance are reviewed with separate evidence',async()=>{
    const {judgeVisual}=await import('../../src/worker/node-visual-decision.mjs');
    const run=(source,target,pixels,extra={})=>judgeVisual({kind:'paragraph',text:source,...extra},{text:target},{kind:pixels});
    assert.equal(run('−12.30 mg/L','−12.30\nmg/L','differentText').kind,'similar');
    for(const value of ['12.30 mg/L','−1230 mg/L','−12.30 μg/L','−12.3 mg/L'])
        assert.equal(run('−12.30 mg/L',value,'similar').severity,'review');
    assert.equal(run('1 23','12 3','similar').kind,'differentText');
    assert.equal(run('actual','changed','similar').kind,'differentText');
    assert.equal(run('measured','measured','overlap').severity,'review');
    assert.equal(run('빙족','빙족','differentText',{readingOrigin:{kind:'ocr'}}).severity,'review');
    assert.equal(run('굵기','굵기','weightOrSize').severity,'reference');
});
test('source subranges retain normalized offsets, across page fragments',async()=>{
    const {sourceLineRanges}=await import('../../src/engine/pdfBodyFlow.js');
    const {rangeBounds}=await import('../../src/worker/node-visual-layout.mjs');
    const ranges=sourceLineRanges([{text:'A B',source:{line:0,bbox:[1,2,4,5]}},{text:'CD',source:{line:1,bbox:[1,6,4,9]}}]);
    assert.deepEqual(ranges.map(r=>r.range),[[0,2],[2,4]]);
    const runs=[{page:1,text:'A BC',box:[0,0,4,1],start:0,charX:[0,1,2,3,4]},
        {page:2,text:'D',box:[0,0,1,1],start:4,charX:[0,1]}];
    assert.deepEqual(rangeBounds('A BCD',runs,[2,4]).map(r=>[r.page,r.box]),[[1,[3,0,4,1]],[2,[0,0,1,1]]]);
});

test('matching native table edges and image resources discount minor pixel residuals only',async()=>{
    const {filterObjectAppearance}=await import('../../src/engine/harnessObjectAppearance.js');
    const source={page:1,bbox:[0,0,100,100]},address={section:'sec',offset:1};
    const data={items:[{id:'pic',kind:'picture',parts:[{operator:2}],source}]};
    const native={items:[{address,hash:'abc'}]},links=[{id:'pic',address}],direct=[{page:1,images:[{operator:2,hash:'abc'}]}];
    for(const [error,expected] of [[.01,'structureMatched'],[.30,'appearanceDifference']]){
        const row={kind:'appearanceDifference',id:'pic',source,output:source,metrics:{meanError:error}};
        const review={information:[row],counts:{appearanceDifference:1},referenceCounts:{appearanceDifference:1}};
        filterObjectAppearance(review,data,native,links,direct);
        assert.equal(row.kind,expected);
    }
});

test('a font and tracking change in a synthetic PDF does not create a content warning',async()=>{
    const {PDFDocument,StandardFonts}=require('pdf-lib');
    const {DOMMatrix,Path2D,ImageData}=require('@napi-rs/canvas');Object.assign(globalThis,{DOMMatrix,Path2D,ImageData});
    const {openVisualPdf,cropPoints,compareRegions}=await import('../../src/worker/node-visual-regions.mjs');
    const {judgeVisual}=await import('../../src/worker/node-visual-decision.mjs');
    const {indexCandidate}=await import('../../src/engine/harnessNative.js');
    const {zipSync,strToU8}=require('fflate'),text='Pump 12.20 kW';
    const doc=await PDFDocument.create();
    for(const [face,tracking] of [[StandardFonts.Helvetica,0],[StandardFonts.TimesRoman,1]]){
        const font=await doc.embedFont(face),p=doc.addPage([240,100]);let x=10;
        for(const c of text){p.drawText(c,{x,y:50,size:16,font});x+=font.widthOfTextAtSize(c,16)+tracking;}
    }
    const pdf=await openVisualPdf(await doc.save());
    try{
        const regions=[];for(const page of [1,2])regions.push(cropPoints(await pdf.render(page),[5,25,220,58]));
        const pixel=compareRegions(...regions,{text:true});
        const bytes=zipSync({'Contents/section0.xml':strToU8('<sec><p><run><t>'+text+'</t></run></p></sec>')});
        const [native]=(await indexCandidate(bytes)).items;
        assert.equal(judgeVisual({kind:'paragraph',text},native,pixel).severity,'reference');
        assert.equal(judgeVisual({kind:'paragraph',text:'Pump 1.220 kW'},native,pixel).severity,'review');
    }finally{await pdf.close();}
});

test('RHWP reopens one synthetic paragraph over a page boundary and locates both halves of its source range',async()=>{
    const core=await import('@rhwp/core'),{readFileSync}=require('node:fs');
    await core.default({module_or_path:readFileSync(require.resolve('@rhwp/core/rhwp_bg.wasm'))});
    const draft=core.HwpDocument.createEmpty();let bytes;
    try{
        draft.insertText(0,0,0,'측정 자료를 현장에서 확인한다. '.repeat(205));
        const result=draft.exportHwpxWithReport();
        try{bytes=result.takeBytes();}finally{result.free();}
    }finally{draft.free();}
    const {openNativePreview}=await import('../../src/worker/node-native-preview.mjs');
    const {indexCandidate}=await import('../../src/engine/harnessNative.js');
    const {visualLayout}=await import('../../src/worker/node-visual-layout.mjs');
    const opened=await openNativePreview(bytes),doc=opened.document;
    try{
        assert.ok(doc.pageCount()>=2);
        const index=await indexCandidate(bytes),para=index.items.find(i=>i.text.startsWith('측정 자료'));
        const positions=visualLayout(doc,bytes,index);
        const runs=JSON.parse(doc.getPageTextLayout(1)).runs.filter(r=>r.text.trim());
        const first=runs[0].charStart,cut=[...para.text.slice(0,first).replace(/\s/gu,'')].length;
        const hits=positions.regions(para.address,[cut-4,cut+4]);
        assert.deepEqual([...new Set(hits.map(h=>h.page))],[1,2]);
        assert.ok(hits.every(h=>h.box[2]>h.box[0]&&h.box[3]>h.box[1]));
    }finally{opened.dispose();}
});

test('a paragraph can use unanimous strip readings only when they cover its whole native text and keep the number review',async()=>{
    const {reconcileOpticalLines}=await import('../../src/engine/harnessOpticalReview.js');
    const address={section:'s',offset:0},source={page:1,bbox:[0,0,10,10]};
    const item=(id,text,imageIds)=>({id,text,readingOrigin:{kind:'ocr',imageIds}});
    const inventory={items:[item('p','검토함 0.8 kW',['a','b']),item('a','검토함',['a']),item('b','0.8 kW',['b'])]};
    const index={items:[{text:'검토함 0.8 kW',address}]};
    for(const second of ['0.8 kW','0.9 kW']){
        const row=(id,kind,text)=>({id,kind,source:id==='b'?{page:1,bbox:[0,12,10,22]}:source,address,itemKind:id==='p'?'paragraph':'textRegion',reading:'ocr',
            metrics:{witness:{confidence:92,text}}});
        const report={findings:[row('p','differentText','검토항 0.8 kW'),row('b','ocrQuantity',second)],
            information:[row('a','ocrCorroborated','검토함')],counts:{differentText:1,ocrQuantity:1,ocrCorroborated:1},
            referenceCounts:{ocrCorroborated:1},reviewCounts:{},reviewRequest:{pairs:[{itemId:'p'},{itemId:'b'}]}};
        reconcileOpticalLines(report,inventory,index);
        assert.equal(report.reviewCounts.ocrQuantity,1);
        assert.equal(report.findings.some(f=>f.id==='p'),second!=='0.8 kW');
        assert.deepEqual(report.reviewRequest.pairs.map(p=>p.itemId),second==='0.8 kW'?['b']:['p','b']);
    }
});

test('divider frame width can follow a title while its corner geometry and paint stay verifiable',async()=>{
    const {compatibilityAudit}=await import('../../src/engine/harnessCompatibility.js');
    const frame=(page,width,corner=4)=>({sourcePage:page,sourceSha256:'fixture',objectId:String(page),
        kind:'closed-polygon',fill:'#EEEEEE',line:null,bbox:[10,20,10+width,50],
        points:[[10+corner,20],[10+width-corner,20],[10+width,24],[10+width,46],
            [10+width-corner,50],[10+corner,50],[10,46],[10,24],[10+corner,20]]});
    const vectors=[frame(1,90),frame(2,160),frame(3,125,8),{...frame(4,80),fill:'#111111'},frame(5,90),frame(6,92),frame(7,90),frame(8,130)];
    const sourcePages=vectors.map(v=>({number:v.sourcePage,kind:[5,7,8].includes(v.sourcePage)?'body':'divider'}));
    const bodyPaper=vectors.map(v=>({address:{section:'sec',offset:v.sourcePage},objectId:v.objectId,shape:'polygon',behindText:v.sourcePage>=7,page:v.sourcePage}));
    const report=compatibilityAudit({items:[],source:{sourcePages,source:{sha256:'fixture'}},details:{vectorPaths:vectors},bodyPaper},
        {items:[]},[]);
    assert.deepEqual(report.paperObjects.map(r=>r.classification),
        ['repeatedDividerArtwork','repeatedDividerArtwork','requiresReview','requiresReview','requiresReview',
            'repeatedDividerArtwork','repeatedDividerArtwork','requiresReview']);
    assert.deepEqual(report.paperObjects[6].repeatEvidencePages,[1,6]);
});
test('a number or unit token is required to send OCR as a quantity issue', async () => {
    const {ocrReviewKind,judgeVisual}=await import('../../src/worker/node-visual-decision.mjs');
    assert.equal(ocrReviewKind('펌프장 운전 상태', '펌프장 운천 상태'),'ocrTextReview');
    assert.equal(ocrReviewKind('(2) 배전반의 상태를 점검', '배전반의 상태를 점검 1'),'ocrTextReview');
    assert.equal(ocrReviewKind('2'),'ocrQuantity');
    assert.equal(ocrReviewKind('(2) 배전반 전압은 8 kV'),'ocrQuantity');
    assert.equal(ocrReviewKind('제어 전압은 3.00 kV이다.', '제어 전압은 3.90 kV이다.'),'ocrQuantity');
    assert.equal(ocrReviewKind('측정 단위 kWh'),'ocrQuantity');
    const raster={text:'처리시설 점검',readingOrigin:{requiresConfirmation:true}};
    assert.equal(judgeVisual(raster,{text:'처리시실 점검'},{kind:'similar'}).kind,'ocrTextReview');
});
