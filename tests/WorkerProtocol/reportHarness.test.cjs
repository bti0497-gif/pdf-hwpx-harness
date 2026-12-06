const test=require('node:test');
const assert=require('node:assert/strict');
const {zipSync,strToU8}=require('fflate');
const expected=require('./fixtures/harness-content.json');
const base='../../src/engine/';
const p=(text,extra='')=>`<p><run>${extra}<t>${text}</t></run></p>`;
const cell=(row,col,span,value)=>`<tc><subList>${p(value)}</subList><cellAddr rowAddr="${row}" colAddr="${col}"/><cellSpan rowSpan="1" colSpan="${span}"/></tc>`;
function packageOf(xml){
    return zipSync({'Contents/section0.xml':strToU8(`<sec>${xml}</sec>`),
        'Contents/content.hpf':strToU8('<package><manifest><item id="a" href="BinData/a.png"/></manifest></package>'),
        'BinData/a.png':new Uint8Array([1,2,3])});
}

test('composited raster strips retain each source binding and a transparent tile carries no text',async()=>{
    const {verifyInventory}=await import(base+'harnessInventory.js');
    const {encodePngRgba}=await import(base+'pdfTypesetting/rasterRowComposite.js');
    const section='Contents/section0.xml',sha256='a'.repeat(64);
    const box=[20,100,140,114],tile=[140,100,141,114],page=1;
    const parts=[{id:'left',bbox:[20,100,80,114]},{id:'right',bbox:[80,100,140,114]}];
    const assets=[...parts.map(part=>({binaryItemId:'a',sourceImageId:part.id,sourcePage:page,kind:'text-raster',method:'source-pixels',bbox:part.bbox})),
        {binaryItemId:'b',sourceImageId:'blank',sourcePage:page,kind:'text-raster',method:'pdf-image-object',bbox:tile}];
    const source={source:{sha256},sections:[{section,sourcePages:[page]}],assets,harnessBindings:{pages:[{section,first:'1',page}]}};
    const structure='<sec><p id="1"><run><pic><img binaryItemIDRef="a"/></pic><pic><img binaryItemIDRef="b"/></pic><t>body</t></run></p></sec>';
    const manifest='<package><manifest><item id="a" href="BinData/a.png"/><item id="b" href="BinData/b.png"/></manifest></package>';
    const inventory={format:'pdf',sourceSha256:sha256,pages:[page],items:[
        {id:'strip',kind:'textRegion',parts,source:{page,bbox:box}},
        {id:'blank',kind:'picture',parts:[{id:'blank',bbox:tile}],imageKind:'text-raster',source:{page,bbox:tile}}]};
    const pixels=new Uint8Array(2*12*4);
    const verify=()=>verifyInventory(inventory,zipSync({[section]:strToU8(structure),'Contents/content.hpf':strToU8(manifest),
        'Contents/harness-source.json':strToU8(JSON.stringify(source)),
        'BinData/a.png':encodePngRgba(pixels,2,12),'BinData/b.png':encodePngRgba(pixels,2,12)}));
    const result=await verify();
    assert.equal(result.counts.textRegion.missing,0);
    assert.equal(result.counts.textRegion.uneditable,1);
    assert.equal(result.links.find(row=>row.id==='strip').addresses.length,1);
    assert.equal(result.counts.picture.linked,1);
    pixels[3]=255;
    assert.equal((await verify()).counts.picture.uneditable,1);
});

const table='<tbl rowCnt="2" colCnt="2"><caption>'+p('표 1 예시','<ctrl><autoNum numType="TABLE" num="1"/></ctrl>')+'</caption><tr>'+cell(0,0,2,'값')+'</tr><tr>'+cell(1,0,1,'')+cell(1,1,1,'12.0 kW')+'</tr></tbl>';
const pics='<pic><img binaryItemIDRef="a"/></pic>'.repeat(2);
const furniture=['ODD','EVEN'].map(side=>`<header applyPageType="${side}"><subList>${p(side)}</subList></header>`).join('')
    +'<footer><subList>'+p('','<ctrl><autoNum numType="PAGE" num="1"/></ctrl>')+'</subList></footer>';
const xml=p('1.2 첫 제목')+p('중복')+p('중복')+p('목차')+p('',furniture+table+pics);
test('manual native inventory includes empty merged cells, repeated pictures and all owned paragraphs',async()=>{
    const {nativeInventory,verifyInventory}=await import(base+'harnessInventory.js');
    const source=await nativeInventory(packageOf(xml));
    for(const [kind,n] of Object.entries(expected))assert.equal(source.items.filter(x=>x.kind===kind).length,n,kind);
    assert.equal(new Set(source.items.map(x=>x.id)).size,source.items.length);
    const verify=async changed=>verifyInventory(source,packageOf(changed));
    const good=await verify(xml);assert.equal(good.counts.cell.linked,3);
    assert.ok((await verify(xml.replace('12.0 kW','120 W'))).issues.some(x=>x.code==='contentMismatch'));
    assert.ok((await verify(xml.replace(cell(1,0,1,''),''))).issues.some(x=>x.kind==='cell'&&x.code==='missing'));
    assert.ok((await verify(xml.replace(pics,pics+'<pic><img binaryItemIDRef="a"/></pic>'))).issues.some(x=>x.code==='unexpected'));
    assert.ok((await verify(xml.replace('<autoNum numType="TABLE" num="1"/>',''))).issues.some(x=>x.code==='manualCaption'));
});
test('inventory has no sidebar text or row cutoff and stale tail is checked',async()=>{
    const {nativeInventory,verifyInventory}=await import(base+'harnessInventory.js');
    const long='가'.repeat(3001)+'1.25 mg/L';
    const data=p('중복').repeat(10001)+p(long);const source=await nativeInventory(packageOf(data));
    assert.equal(source.items.filter(x=>x.kind==='paragraph').length,10002);
    assert.ok((await verifyInventory(source,packageOf(data.replace('1.25','1.28')))).issues.some(x=>x.code==='contentMismatch'));
});
test('raw PDF checks see text and both placements even when analyzer inventory is empty',async()=>{
    const {PDFDocument}=require('pdf-lib');const {createCanvas}=require('@napi-rs/canvas');
    const {scanPdfDirect}=await import('../../src/worker/node-harness-pdf.mjs');
    const {compareDirect}=await import(base+'harnessDirect.js');
    const pdf=await PDFDocument.create();const page=pdf.addPage([210,300]);
    page.drawText('12.0 kW',{x:20,y:200,size:12});const canvas=createCanvas(3,4);
    canvas.getContext('2d').fillRect(0,0,3,4);
    const image=await pdf.embedPng(canvas.toBuffer('image/png'));
    for(const x of [10,80])page.drawImage(image,{x,y:20,width:16,height:20});
    const [raw]=await scanPdfDirect(await pdf.save(),[1]);
    assert.equal(raw.images.length,2);assert.match(raw.images[0].hash,/^[0-9a-f]{64}$/);
    assert.match(raw.images[0].encodedStreamHash,/^[0-9a-f]{64}$/);
    assert.equal(raw.images[0].hash,raw.images[1].hash);assert.notDeepEqual(raw.images[0].bbox,raw.images[1].bbox);
    const result=compareDirect([raw],[],[]);assert.equal(result.pages[0].sourceCharacters,6);
    assert.equal(result.issues.filter(i=>i.code==='unownedSourceImage').length,2);
    assert.ok(result.issues.some(i=>i.code==='unownedSourceText'));
    assert.ok(result.pages[0].tokens.missing['12.0 kW']);
});
test('native fields, missing resources, duplicate cell addresses and unsupported controls keep their source IDs',async()=>{
    const {nativeInventory,verifyInventory}=await import(base+'harnessInventory.js');
    const controls='<ctrl><newNum numType="PAGE" num="9"/><pageHiding hidePageNum="1"/><fieldBegin type="TOC"/></ctrl><ole/>';
    const data=xml+p('',controls);
    const source=await nativeInventory(packageOf(data));
    for(const kind of ['numberRestart','visibility','tocField','unsupported'])assert.equal(source.items.filter(i=>i.kind===kind).length,1);
    const checked=await verifyInventory(source,packageOf(data.replace('num="9"','num="1"').replace('hidePageNum="1"','hidePageNum="0"')
        .replace('binaryItemIDRef="a"','binaryItemIDRef="absent"').replace(cell(1,0,1,''),cell(1,0,1,'').repeat(2))));
    for(const [kind,code] of [['numberRestart','fieldMismatch'],['visibility','fieldMismatch'],['picture','missingResource'],['cell','duplicate'],['unsupported','unsupportedControl']])
        assert.ok(checked.issues.some(i=>i.code===code&&source.items.some(s=>s.id===i.id&&s.kind===kind)));
    assert.equal(checked.reportReady,false);assert.equal(checked.supervisorAccepted,false);
});
test('paired PDF and editable HWPX: count duplicate text, placements, hashes and decoration gaps from the normal engine path',async()=>{
    const hand=require('./fixtures/harness-pdf.json');
    const {PDFDocument,rgb}=require('pdf-lib'),{createCanvas}=require('@napi-rs/canvas');
    const {createReportEngine}=await import(base+'engineFacade.js');
    const {extractNodePdfPictures}=await import('../../src/worker/node-pictures.mjs');
    const {scanPdfDirect,hwpxPixelHash}=await import('../../src/worker/node-harness-pdf.mjs');
    const doc=await PDFDocument.create(),page=doc.addPage([400,600]);
    for(const y of [420,360])page.drawText('Pump 12.0 kW',{x:52,y,size:12});
    page.drawLine({start:{x:80,y:130},end:{x:210,y:130},thickness:1,color:rgb(0,0,0)});
    const canvas=createCanvas(5,6);canvas.getContext('2d').fillRect(0,0,5,6);
    const pic=await doc.embedPng(canvas.toBuffer('image/png'));
    for(const x of [70,230])page.drawImage(pic,{x,y:170,width:50,height:60});
    const bytes=await doc.save(),projectId='project:harness';
    const engine=createReportEngine({extractPictures:extractNodePdfPictures,scanPdfDirect,hwpxPixelHash});
    const a=await engine.analyze({bytes,projectId,filename:'paired.pdf'});assert.equal(a.ok,true,JSON.stringify(a.error));
    const r=await engine.restore({bytes,bundle:a.value,projectId,partId:'pdf:whole'});assert.equal(r.ok,true,JSON.stringify(r.error));
    const {inventory:snapshot,harness}=r.value.review;
    const {scoreReproduction,compare}=await import(base+'reproductionScorecard.js');
    const input={pdfBytes:bytes,pages:[1],draftBytes:r.value.bytes,inventory:snapshot,harness,
        truth:{bytes:r.value.bytes,sections:['Contents/section0.xml']}};
    const score=await scoreReproduction(input);
    assert.equal(score.metrics.characters.missing,0);
    assert.equal(score.truth.paragraphs.agreement,1);
    assert.equal(score.truth.pictures.actual,2);
    assert.equal(compare(score,score).verdict,'same');
    await assert.rejects(scoreReproduction({...input,pages:[2]}),/does not match/);
    await assert.rejects(scoreReproduction({...input,draftBytes:packageOf(xml)}),/does not match/);
    const failed=await scoreReproduction({...input,preservation:{status:'failed',draftSha256:score.draftSha256}});
    assert.equal(compare(score,failed).reasons[0].code,'savePreservation');
    const higher=structuredClone(score);
    higher.metrics.characters.quality=.5;
    assert.equal(compare(higher,score).verdict,'better');
    const regressed=structuredClone(score);
    regressed.critical.missingPictures++;
    assert.equal(compare(higher,regressed).verdict,'worse');
    const {pdfInventory}=await import(base+'harnessInventory.js');
    const inventory=pdfInventory(a.value.pdf);
    assert.equal(snapshot.schemaVersion,1);assert.equal(snapshot.draftSha256,harness.candidateSha256);
    assert.ok(snapshot.items.filter(i=>i.kind==='picture').every(i=>i.binding==='bound'&&i.targets[0].part==='Contents/section0.xml'));
    assert.ok(a.value.inventory.items.every(i=>i.binding==='pending'&&i.sources[0].pdf));
    assert.deepEqual(inventory.items.filter(i=>i.kind==='paragraph').map(i=>i.text),hand.paragraphs);
    assert.equal(harness.counts.paragraph.linked,2);
    assert.equal(new Set(harness.links.filter(l=>inventory.items.find(i=>i.id===l.id)?.kind==='paragraph').map(l=>l.address.offset)).size,2);
    const [direct]=harness.independent.pages;assert.equal(direct.sourceImages,hand.printedInstances);
    assert.equal(direct.targetImages,hand.printedInstances);
    assert.equal(Object.keys(direct.hashes.source).length,hand.resources);
    assert.deepEqual(direct.hashes.missing,{});assert.deepEqual(direct.characters.missing,{});
    assert.equal(direct.tokens.source['12.0 kW'],hand.kilowattTokens);
    assert.equal(harness.decorations[0].unassigned,hand.unownedDecorations);
    assert.ok(harness.issues.some(i=>i.code==='unassignedDecoration'));
    const {unzipSync,strFromU8}=require('fflate'),entries=unzipSync(r.value.bytes);
    const section='Contents/section0.xml',before=strFromU8(entries[section]);
    entries[section]=strToU8(before.replace('12.0','12.1'));
    const {verifyInventory}=await import(base+'harnessInventory.js');
    const modifiedBytes=zipSync(entries);
    const verification=await verifyInventory(inventory,modifiedBytes,{direct:await scanPdfDirect(bytes,[1]),pixelHash:hwpxPixelHash});
    const {inventorySnapshot}=await import(base+'harnessSnapshot.js');
    const changedScore=await scoreReproduction({...input,draftBytes:modifiedBytes,
        inventory:inventorySnapshot(inventory,verification),harness:verification});
    assert.equal(compare(score,changedScore).verdict,'worse');
    assert.ok(compare(score,changedScore).reasons.some(reason=>reason.code==='missingTokens'));
    assert.equal(verification.independent.pages[0].tokens.missing['12.0 kW'],1);
    assert.equal(verification.independent.pages[0].tokens.extra['12.1 kW'],1);
    // Same manifest ID and dimensions, different pixels.
    const asset=Object.keys(entries).find(k=>k.startsWith('BinData/')&&k.endsWith('.png'));
    const changed=createCanvas(5,6);changed.getContext('2d').fillStyle='#ff0000';
    changed.getContext('2d').fillRect(0,0,5,6);entries[asset]=changed.toBuffer('image/png');
    const changedImage=await verifyInventory(inventory,zipSync(entries),{direct:await scanPdfDirect(bytes,[1]),pixelHash:hwpxPixelHash});
    assert.ok(changedImage.independent.issues.some(i=>i.code==='instancePixelMismatch'&&i.source.bbox&&i.address.section));
    assert.ok(changedImage.counts.picture.unconfirmed>0);
});
test('figure audit proves clipped and scaled PDF pixels against the reopened asset and refuses replaced pixels',async()=>{
    const {PDFDocument,pushGraphicsState,popGraphicsState,rectangle,clip,endPath}=require('pdf-lib');
    const {createCanvas}=require('@napi-rs/canvas');
    const {createReportEngine}=await import(base+'engineFacade.js');
    const {extractNodePdfPictures}=await import('../../src/worker/node-pictures.mjs');
    const {scanPdfDirect,hwpxPixelHash}=await import('../../src/worker/node-harness-pdf.mjs');
    const {boundFigureOperators}=await import(base+'harnessDirect.js');
    const {pdfInventory,verifyInventory}=await import(base+'harnessInventory.js');
    const doc=await PDFDocument.create(),page=doc.addPage([400,600]);
    page.drawText('Figure audit',{x:40,y:420});
    const canvas=createCanvas(12,10),ctx=canvas.getContext('2d');
    ctx.fillStyle='#db2612';ctx.fillRect(0,0,12,10);
    ctx.fillStyle='#145bd0';ctx.fillRect(4,2,7,6);
    const image=await doc.embedPng(canvas.toBuffer('image/png'));
    page.pushOperators(pushGraphicsState(),rectangle(54,171,125,82),clip(),endPath());
    page.drawImage(image,{x:40,y:160,width:160,height:100});
    page.pushOperators(popGraphicsState());
    const bytes=await doc.save(),projectId='project:placed-bitmap';
    const engine=createReportEngine({extractPictures:extractNodePdfPictures,scanPdfDirect,hwpxPixelHash});
    const analyzed=await engine.analyze({bytes,projectId,filename:'figure.pdf'});
    const result=await engine.restore({bytes,bundle:analyzed.value,projectId,partId:'pdf:whole'});
    assert.equal(result.ok,true,JSON.stringify(result.error));
    const {harness}=result.value.review;
    const [figure]=harness.independent.picturePlacements;
    assert.equal(figure.status,'placed-match');
    assert.notEqual(figure.rawHash,figure.candidateHash);
    assert.equal(harness.counts.picture.linked,1);
    const inventory=pdfInventory(analyzed.value.pdf);
    const entries=require('fflate').unzipSync(result.value.bytes);
    const asset=Object.keys(entries).find(k=>k.startsWith('BinData/')&&k.endsWith('.png'));
    const changed=createCanvas(figure.reference.width,figure.reference.height);
    changed.getContext('2d').fillRect(0,0,changed.width,changed.height);
    entries[asset]=changed.toBuffer('image/png');
    const checked=await verifyInventory(inventory,zipSync(entries),{pixelHash:hwpxPixelHash,
        direct:await scanPdfDirect(bytes,[1],{figureOperators:boundFigureOperators(inventory.items)})});
    assert.equal(checked.counts.picture.unconfirmed,1);
    assert.equal(checked.independent.picturePlacements[0].status,'unconfirmed');
    assert.ok(checked.independent.issues.some(issue=>issue.code==='instancePixelMismatch'));
});
test('running page fields expand between literal runs, honor first-page hiding and continue from section start',async()=>{
    const {unzipSync}=require('fflate');
    const {pdfInventory,verifyInventory,nativeInventory}=await import(base+'harnessInventory.js');
    const printed=n=>({bbox:[80,275,115,285],text:'- '+n+' -'});
    const pages=[1,2].map(number=>({number,widthPt:200,heightPt:300,lines:number===2?[printed(8)]:[],images:[],tables:[]}));
    const sha256='9'.repeat(64),inventory=pdfInventory({source:{sha256},pages});
    const sec='Contents/section0.xml';
    const make=start=>{
        const body='<p id="7"><run><secPr><startNum page="'+start+'"/><visibility hideFirstFooter="1"/></secPr>'+
            '<ctrl><footer><subList><p><run><t>- </t><ctrl><autoNum numType="PAGE" num="'+start+'"><autoNumFormat type="DIGIT"/></autoNum></ctrl><t> -</t></run></p></subList></footer></ctrl></run></p><p id="8"><run/></p>';
        const entries=unzipSync(packageOf(body));entries['Contents/harness-source.json']=strToU8(JSON.stringify({source:{sha256},
            sections:[{section:sec,sourcePages:[1,2]}],harnessBindings:{pages:[{section:sec,page:1,first:'7'},{section:sec,page:2,first:'8'}]}}));
        return zipSync(entries);
    };
    const raw=pages.map(p=>({page:p.number,texts:p.lines,images:[]}));
    const filename=make(7),good=await verifyInventory(inventory,filename,{direct:raw});
    assert.equal(good.counts.pageNumber.linked,1);
    for(const page of good.independent.pages){assert.deepEqual(page.characters.missing,{});assert.deepEqual(page.characters.extra,{});}
    const bad=await verifyInventory(inventory,make(6),{direct:raw});
    assert.ok(bad.issues.some(i=>i.code==='projectedNumberMismatch'&&i.source.page===2));
    const native=await nativeInventory(filename);
    assert.equal((await verifyInventory(native,filename)).issues.filter(i=>i.code==='unexpected').length,0);
});
