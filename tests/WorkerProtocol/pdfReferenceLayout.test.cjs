const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {strFromU8} = require('fflate');
const {createCanvas,loadImage} = require('@napi-rs/canvas');
const {PDFDocument,rgb} = require('pdf-lib');

const root = '../../src/worker/';
const report = root + '../engine/';
const projectId = 'project:pdf-reference-layout';

test('an observed short plate can end before a new heading without forcing ordinary text onto a new page',async()=>{
    const {sourceHeadingBreak,observedBodyBottoms}=await import(report+'pdfTypesetting/sourceHeadingBreak.js');
    const block=(kind,top,bottom)=>({kind,text:'Sample',size:10,source:{bbox:[60,top,250,bottom]}});
    const group=(number,blocks)=>({page:page(number,{}),blocks});
    const prior=group(1,[block('table',100,420)]);
    const heading=block('heading',90,103);heading.source.roleEvidence={role:'subheading'};
    const current=group(2,[block('picture',460,676),heading,block('paragraph',113,179)]);
    const bottoms=observedBodyBottoms([prior,current,group(3,[block('paragraph',110,740)])]);
    assert.equal(bottoms.get(1),676);
    assert.equal(sourceHeadingBreak(prior,current,bottoms.get(1)).headingAndParagraphPt,89);
    assert.equal(sourceHeadingBreak(prior,current,465),null);
    assert.equal(sourceHeadingBreak(prior,group(2,[block('paragraph',90,150)]),676),null);
});

test('a flowing heading restores measured clearance on the preceding spacer without adding a page break',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const {sourceHeadingClearance}=await import(report+'pdfTypesetting/sourceHeadingBreak.js');
    const previous={page:page(1,{}),blocks:[{source:{bbox:[60,120,345,460]}}]};
    const heading={kind:'heading',source:{page:2,roleEvidence:{role:'majorHeading'}}};
    assert.equal(sourceHeadingClearance(previous,heading,760,{rules:[{axis:'v',at:50,start:300,end:695}]}),65);
    assert.equal(sourceHeadingClearance(previous,{...heading,source:{...heading.source,page:3}},760),0);
    const pdf=analysis('b'.repeat(64),[
        page(1,{lines:[line('First paragraph',[60,100,220,112],10),line('Final paragraph',[60,460,220,472],10)]}),
        page(2,{lines:[line('3.1 Process',[60,115,220,130],14),line('Body paragraph',[60,156,220,168],10)]})
    ]);
    const plan=pdfAuthoringPlan(pdf,{pages:[1,2]},projectId,'reference');
    const entries=readHwpxPackage(writePdfHwpx(plan,{spec:{headingPagination:'measured'}}).bytes);
    const evidence=JSON.parse(strFromU8(entries['Contents/harness-source.json']));
    assert.equal(evidence.inferredHeadingBreaks.length,0);
    assert.equal(evidence.sourceHeadingClearances.length,1);
    const spacing=evidence.sourceHeadingClearances[0];
    assert.ok(spacing.afterPt>0);
    const xml=strFromU8(entries['Contents/section0.xml']);
    assert.doesNotMatch(xml,/pageBreak="1"/);
    assert.match(strFromU8(entries['Contents/header.xml']),new RegExp('<hc:next value="'+Math.round(spacing.afterPt*100)+'"'));
    const fixed=readHwpxPackage(writePdfHwpx(plan,{spec:{flowBodyPages:false}}).bytes);
    assert.deepEqual(JSON.parse(strFromU8(fixed['Contents/harness-source.json'])).sourceHeadingClearances,[]);
    for(const spec of [{},{headingPagination:'hybrid'}]){
        const pkg=readHwpxPackage(writePdfHwpx(plan,{spec}).bytes);
        const source=JSON.parse(strFromU8(pkg['Contents/harness-source.json']));
        assert.equal(source.headingPagination,spec.headingPagination??'paragraph');
        assert.deepEqual(source.sourceHeadingClearances,[]);
        const section=strFromU8(pkg['Contents/section0.xml']),header=strFromU8(pkg['Contents/header.xml']);
        const paragraphs=[...section.matchAll(/<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*>(?:(?!<hp:p\b)[\s\S])*?<\/hp:p>/g)];
        for(const [text,flag] of [['3.1 Process','keepWithNext'],['Body paragraph','keepLines']]){
            const ref=paragraphs.find(p=>p[0].includes(text))[1];
            const definition=header.match(new RegExp('<hh:paraPr id="'+ref+'"[^>]*>[\\s\\S]*?</hh:paraPr>'))[0];
            assert.ok(definition.includes(flag+'="1"'));
        }
    }
    assert.throws(()=>writePdfHwpx(plan,{spec:{headingPagination:'unknown'}}));
});

test('paragraph mode learns role spacing inside a sheet and keeps an exceptional gap local',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const {learnParagraphSpacing}=await import(report+'pdfTypesetting/paragraphSpacing.js');
    const row=(kind,role,base,text)=>({kind,text,size:10,lineHeight:12,
        source:{bbox:[60,base-8.5,140,base+2],baseline:base,page:1,roleEvidence:{role}}});
    const blocks=[row('paragraph','body',130,'First'),row('paragraph','body',146,'Second'),
        row('heading','subheading',170,'Heading A'),row('paragraph','body',192,'Third'),
        row('heading','subheading',216,'Heading B'),row('paragraph','body',238,'Fourth'),
        row('paragraph','body',254,'Fifth'),row('paragraph','body',400,'Exceptional')];
    const pg=page(1,{}),model=learnParagraphSpacing([{page:pg,blocks}]);
    assert.deepEqual(model.roles.body,{before:0,after:4});
    assert.deepEqual(model.roles.subheading,{before:8,after:10});
    assert.equal(model.resolve(blocks)[0].before,0);
    assert.equal(model.resolve(blocks).at(-1).before,134);
    const plan=pdfAuthoringPlan(analysis('a'.repeat(64),[pg]),{pages:[1]},projectId,'reference');
    plan.blocks=blocks;
    const pkg=readHwpxPackage(writePdfHwpx(plan).bytes);
    const xml=strFromU8(pkg['Contents/section0.xml']),header=strFromU8(pkg['Contents/header.xml']);
    const pars=[...xml.matchAll(/<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*>(?:(?!<hp:p\b)[\s\S])*?<\/hp:p>/g)];
    const shape=id=>header.match(new RegExp('<hh:paraPr id="'+id+'"[^>]*>[\\s\\S]*?</hh:paraPr>'))[0];
    const styleId=header.match(/<hh:style\b[^>]*engName="Report body" paraPrIDRef="(\d+)"/)[1];
    assert.match(shape(styleId),/<hc:next value="400"/);
    assert.match(shape(pars.find(p=>p[0].includes('Exceptional'))[1]),/<hc:prev value="13400"/);
    assert.match(shape(pars.find(p=>p[0].includes('Heading A'))[1]),/<hc:next value="1000"/);
    const body=xml.replace(/<hp:(header|footer)\b[\s\S]*?<\/hp:\1>/g,'');
    assert.equal([...body.matchAll(/<hp:p\b/g)].length,blocks.length);
    // A chapter opener can contain normal body and subheadings on the same sheet.
    plan.sourcePages[0].kind='divider';
    const mixed=readHwpxPackage(writePdfHwpx(plan).bytes);
    const opener=strFromU8(mixed['Contents/section0.xml']).replace(/<hp:(header|footer)\b[\s\S]*?<\/hp:\1>/g,'');
    assert.equal([...opener.matchAll(/<hp:p\b/g)].length,blocks.length);
});

test('a contiguous header band preserves source colours and shares its pattern across translated instances',async()=>{
    const {headerTileBand}=await import(report+'pdfTypesetting/headerTileBand.js');
    const area=(x,overlap=0)=>({fills:[{bbox:[x,20,x+6,24],color:'#232323'},{bbox:[x+6+overlap,20,x+9,24],color:'#bcbcbc'}]});
    const band=headerTileBand(area(12)),im=await loadImage(Buffer.from(band.png()));
    const canvas=createCanvas(im.width,im.height),ctx=canvas.getContext('2d');ctx.drawImage(im,0,0);
    assert.deepEqual([...ctx.getImageData(0,0,3,1).data],[35,35,35,255,35,35,35,255,188,188,188,255]);
    assert.equal(headerTileBand(area(32)).key,band.key);
    assert.equal(headerTileBand(area(12,-1)),null);
    assert.equal(headerTileBand(area(12,1)),null);
});

function page(number, extras) {
    return {number, kind:'body', chapter:'Synthetic', discipline:'mechanical',
        widthPt:595, heightPt:842, rotation:0, images:[], lines:[], tables:[], ...extras};
}

function analysis(sha256, pages) {
    return {schema:'hwpx-harness-pdf-analysis/1', projectId, source:{sha256}, pages};
}

function line(text, bbox, size) {
    return {text,bbox,size,baseline:bbox[1]+size,fonts:['Arial'],
        runs:[{text,bbox,style:{font:'Arial',size,widthPercent:96.3855}}]};
}

test('source analysis and PDF reconstruction agree with the Hancom 2020 landscape calibration', async () => {
    const {calibrationHwpx}=await import('../fixtures/typesetting/build-calibration.mjs');
    const {analyzeReferenceSource}=await import(report+'referenceAnalyzer.js');
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const fixture=await calibrationHwpx();
    const profile=await analyzeReferenceSource(fixture,'synthetic.hwpx');
    assert.deepEqual(profile.sections.map(s=>[s.widthMm,s.heightMm]),[[210,297],[210,297],[210,297],[297,210]]);
    const {specificationFromProfile}=await import(report+'reportSpecification.js');
    const {applyRestorationSpecification}=await import(report+'restoration.js');
    const original=specificationFromProfile(profile,profile.sections[3]);
    const edited=await applyRestorationSpecification(fixture,{...original,widthMm:280},{originalSpecification:original});
    const editedProfile=await analyzeReferenceSource(edited.bytes,'synthetic.hwpx');
    assert.deepEqual(editedProfile.sections.map(s=>[s.widthMm,s.heightMm]),[[210,297],[210,297],[210,297],[280,210]]);
    const pdf=analysis('b'.repeat(64),[page(1,{widthPt:842,heightPt:595,lines:[line('Body',[60,150,120,162],10)]})]);
    const plan=pdfAuthoringPlan(pdf,{pages:[1]},projectId,'reference');
    const bytes=writePdfHwpx(plan).bytes;
    const xml=strFromU8(readHwpxPackage(bytes)['Contents/section0.xml']);
    assert.match(xml,/<hp:pagePr landscape="NARROWLY" width="59528" height="84189"/);
    const {HwpDocument}=await import('@rhwp/core');
    const doc=new HwpDocument(bytes);
    try {
        const info=JSON.parse(doc.getPageInfo(0));
        assert.ok(Math.abs(info.width/info.height - 297/210)<0.001);
    } finally {
        doc.free();
    }
});

test('RHWP draws the native footer rule in the bottom margin without preview correction', async () => {
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const pg=page(1,{lines:[line('Body',[60,120,220,132],10),line('- 1 -',[290,808,310,820],10)],
        decorationLines:[{axis:'h',start:60,end:535,at:790,widthPt:1,color:'#939393',cap:'FLAT'}]});
    const plan=pdfAuthoringPlan(analysis('a'.repeat(64),[pg]),{pages:[1]},projectId,'reference');
    const {bytes}=writePdfHwpx(plan);
    const section=strFromU8(readHwpxPackage(bytes)['Contents/section0.xml']);
    assert.match(section,/<hp:footer\b[\s\S]*?<hp:line\b[\s\S]*?vertRelTo="PARA" horzRelTo="COLUMN"/);
    const {HwpDocument}=await import('@rhwp/core');
    const document=new HwpDocument(bytes);
    try {
        const rule=document.renderPageSvg(0).match(/<line\b[^>]*stroke="#939393"[^>]*>/i)?.[0];
        assert.ok(rule);
        const ruleY=Number(rule.match(/y1="([^"]+)"/)[1])*.75;
        assert.ok(Math.abs(ruleY-790)<2);
        const pageField=JSON.parse(document.getPageTextLayout(0)).runs.find(r=>r.text.includes('-'));
        assert.ok(pageField && pageField.y*.75>ruleY+5,'the editable page field clears the decorative rule');
    } finally {document.free();}
});

test('reference typesetting preserves observed parity, adornment, reviewed header rows and both spacing branches', async () => {
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const pages=Array.from({length:4},(_,i)=>page(i+1,{lines:[
        line(i%2?'Right header':'Left header',[i%2?300:60,22,i%2?395:145,35],10),
        line('Body text',[60,120,140,132],10),line(String(i+2),[296,810,312,823],10)],
        decorationFills:[{bbox:[60,18,145,20],color:i%2?'#eeeeee':'#dddddd'}]}));
    pages[0].tables=[{id:'reviewed',rows:3,columns:1,bbox:[60,240,220,300],columnWidths:[160],rowHeights:[20,20,20],
        cells:[0,1,2].map(row=>({id:'r'+row,row,column:0,rowSpan:1,colSpan:1,text:'Cell '+row,bbox:[60,240+20*row,220,260+20*row]}))}];
    const pdf=analysis('a'.repeat(64),pages);
    const {buildWorkflowAnalysis}=await import(report+'workflowAnalysis.js');
    const inventory=buildWorkflowAnalysis({material:{sha256:pdf.source.sha256},projectId,pdf});
    assert.deepEqual(inventory.furniture.filter(area=>area.kind==='header').map(area=>area.applyPageType),['EVEN','ODD','EVEN','ODD']);
    const plan=pdfAuthoringPlan(pdf,{pages:[1,2,3,4],headerRows:{reviewed:[0,1]}},projectId,'reference');
    const entries=readHwpxPackage(writePdfHwpx(plan,{spec:{lineSpacingPercent:173,pageNumberPosition:'TOP_RIGHT'}}).bytes);
    const sec=i=>strFromU8(entries['Contents/section'+i+'.xml']);
    assert.match(sec(0),/pageStartsOn="EVEN"/);
    assert.match(sec(0),/<hp:header[^>]*applyPageType="EVEN"/);
    assert.equal(entries['Contents/section1.xml'],undefined);
    assert.match(sec(0),/<hp:header[^>]*applyPageType="ODD"/);
    assert.equal([...sec(0).matchAll(/<hp:newNum\b/g)].length,1);
    assert.match(sec(0),/<hp:pageNum [^>]*sideChar=""/);
    assert.deepEqual([...sec(0).matchAll(/<hp:tc\b[^>]*header="([01])"/g)].map(m=>m[1]),['1','1','0']);
    const header=strFromU8(entries['Contents/header.xml']);
    const added=[...header.matchAll(/<hh:paraPr\b[^>]*>[\s\S]*?<\/hh:paraPr>/g)].map(m=>m[0])
        .filter(xml=>xml.includes('type="PERCENT" value="173"'));
    assert.ok(added.length>=5);
    for(const xml of added)assert.deepEqual([...xml.matchAll(/<hh:lineSpacing[^>]*value="(\d+)"/g)].map(m=>m[1]),['173','173']);
    const single=pdfAuthoringPlan(pdf,{pages:[1],headerRows:{reviewed:[]}},projectId,'reference');
    const one=strFromU8(readHwpxPackage(writePdfHwpx(single).bytes)['Contents/section0.xml']);
    assert.match(one,/repeatHeader="0"/);
    assert.match(one,/<hp:header[^>]*applyPageType="EVEN"/); // The full source establishes this page's parity.
    assert.match(one,/numType="PAGE"/);
    pages[0].lines[2]=line('– 2 –',[290,810,320,823],10);
    const decorated=pdfAuthoringPlan(pdf,{pages:[1]},projectId,'reference');
    const forced=writePdfHwpx(decorated,{spec:{pageNumberPosition:'TOP_RIGHT'}});
    assert.match(strFromU8(readHwpxPackage(forced.bytes)['Contents/section0.xml']),/sideChar="–"/);
});

test('short chapters share document-side evidence and record the installed replacement face',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const pages=Array.from({length:6},(_,i)=>{
        const n=1+Math.floor(i/2),title=i%2?'검사 시설':n+'. 점검';
        const body=line('점검 본문',[60,120,140,132],10);
        body.fonts=['미설치고딕'];body.runs[0].style.font=body.fonts[0];
        return page(i+1,{chapter:'제'+n+'장 점검',lines:[
            line(title,i%2?[60,28,120,40]:[430,28,525,40],10),body,
            line('- '+(i+1)+' -',[280,797,315,808],10)]});
    });
    const plan=pdfAuthoringPlan(analysis('a'.repeat(64),pages),{pages:[1,2]},projectId,'reference');
    assert.deepEqual(plan.furniture.filter(a=>a.kind==='header').map(a=>a.applyPageType),['ODD','EVEN']);
    const output=writePdfHwpx(plan,{installedFamilies:['함초롬돋움','함초롬바탕','Arial']});
    const entries=readHwpxPackage(output.bytes),section=strFromU8(entries['Contents/section0.xml']);
    assert.doesNotMatch(section,/<hp:drawText/);
    assert.match(section,/<hp:autoNum [^>]*numType="PAGE"/);
    const evidence=JSON.parse(strFromU8(entries['Contents/harness-source.json']));
    assert.deepEqual(evidence.fontSubstitutions,[{original:'미설치고딕',replacement:'함초롬돋움'}]);
    assert.doesNotMatch(strFromU8(entries['Contents/header.xml']),/face="미설치고딕"/);
});

test('PDF italic survives face names and text shear without treating rotation as italic', async () => {
    const {pdfTextItems,pdfLines}=await import(report+'pdfStructure.js');
    const {pdfRunTypography}=await import(report+'pdfCellLayout.js');
    const {writePdfHwpx,pdfAuthoringPlan}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const read=(transform,font)=>pdfLines(pdfTextItems({items:[{str:'Italic sample',width:65,height:10,fontName:'f',transform}],
        styles:{f:{sourceFont:font}}},{transform:[1,0,0,1,0,0],scale:1}));
    const shear=read([10,0,2,10,60,150],'Arial');
    const style=(lines)=>pdfRunTypography(lines[0].runs[0]).typography;
    assert.equal(style(shear).italic,true);
    assert.equal(style(read([10,0,0,10,60,150],'Times-Italic')).italic,true);
    assert.equal(style(read([0,10,-10,0,60,150],'Arial')).italic,false);
    const p=pdfAuthoringPlan(analysis('a'.repeat(64),[page(1,{lines:shear})]),{pages:[1]},projectId,'reference');
    const header=strFromU8(readHwpxPackage(writePdfHwpx(p).bytes)['Contents/header.xml']);
    assert.match(header,/<hh:italic\/>/);
});

test('printed margins, named paragraph styles and percent pitch survive the native package', async () => {
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const at=(text,x,y,size)=>line(text,[x,y-size,x+90,y+1],size);
    const p=page(1,{widthPt:595,heightPt:841,lines:[at('Header',57,65.21,10),
        at('5.1 Diagnostics',57,93.50,10),at('Body',57,111.50,10),at('More',57,126.50,10)]});
    // Even on an older analysis the source header is known by the default band.
    p.edgeTextEvidence=[{text:'Header',bbox:p.lines[0].bbox,kind:'header'}];
    const plan=pdfAuthoringPlan(analysis('a'.repeat(64),[p]),{pages:[1]},projectId,'reference');
    const xml=spec=>{
        const pkg=readHwpxPackage(writePdfHwpx(plan,{spec}).bytes);
        return [strFromU8(pkg['Contents/section0.xml']),strFromU8(pkg['Contents/header.xml'])];
    };
    const [section,header]=xml({});
    assert.match(section,/<hp:margin header="2835"[^>]+top="5669"/);
    assert.doesNotMatch(section,/<hp:drawText/);
    const roleByText=text=>{
        const paragraph=[...section.matchAll(/<hp:p\b([^>]*)>(?:(?!<hp:p\b)[\s\S])*?<hp:t>([^<]*)<\/hp:t>/g)].find(m=>m[2]===text);
        assert.ok(paragraph);
        return paragraph[1];
    };
    const styleId=roleByText('Body').match(/styleIDRef="(\d+)"/)[1];
    const paraId=roleByText('Body').match(/paraPrIDRef="(\d+)"/)[1];
    assert.match(header,new RegExp('<hh:style id="'+styleId+'"[^>]+name="보고서 본문"'));
    const shape=header.match(new RegExp('<hh:paraPr id="'+paraId+'"[^>]*>[\\s\\S]*?</hh:paraPr>'))[0];
    assert.equal([...shape.matchAll(/<hh:lineSpacing type="PERCENT" value="150"/g)].length,2);
    const [override]=xml({widthMm:200,heightMm:300,margins:{top:25,header:12}});
    assert.match(override,/<hp:pagePr landscape="WIDELY" width="56693" height="85039"/);
    assert.match(override,/<hp:margin header="3402"[^>]+top="7087"/);
    assert.match(xml({margins:{top:25}})[0],/<hp:margin header="2835"[^>]+top="7087"/);
});

test('visual heading evidence is shared by the first tab and named HWPX styles',async()=>{
    const {buildWorkflowAnalysis}=await import(report+'workflowAnalysis.js');
    const {writePdfHwpx,pdfAuthoringPlan}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const heading={...line('Electrical diagnosis',[60,120,210,140],18),bold:true};
    const pdf=analysis('a'.repeat(64),[page(1,{lines:[heading,...[155,173,191,209].map(y=>line('A reading.',[60,y,130,y+10],10))]})]);
    const workflow=buildWorkflowAnalysis({material:pdf.source,projectId,pdf});
    assert.equal(workflow.sections.find(p=>p.text===heading.text).roleEvidence.reason,'larger-bold-line');
    const pkg=readHwpxPackage(writePdfHwpx(pdfAuthoringPlan(pdf,{pages:[1]},projectId,'reference')).bytes);
    const roles=JSON.parse(strFromU8(pkg['Contents/harness-source.json'])).paragraphRoles;
    const title=roles.find(r=>r.line===0);
    assert.equal(title.reason,'larger-bold-line');
    assert.equal(title.role,'majorHeading');
    assert.match(strFromU8(pkg['Contents/header.xml']),new RegExp('<hh:style id="'+title.styleId+'"[^>]+name="큰 제목"'));
});

test('tab one and the writer recognize recurring isolated running text beyond the fixed bands', async () => {
    const {buildPdfAnalysis}=await import(report+'pdfStructure.js');
    const {buildWorkflowAnalysis}=await import(report+'workflowAnalysis.js');
    const {pdfAuthoringPlan}=await import(report+'pdfHwpxWriter.js');
    const pages=Array.from({length:5},(_,i)=>{
        const y=i===1?84:56;
        return page(i+1,{drawings:0,warnings:[],lines:[
            line(i===4?'독립된 제목':'시설 점검 보고서 '+(i+1),[57,y,147,y+12],10),
            line('정기적으로 점검한다.',[57,y+(i===3?14:30),160,y+(i===3?26:42)],10),
            line('본문 항목',[60,600,120,612],10),
            line('기술진단팀',[60,758,128,770],10)
        ]});
    });
    const pdf=buildPdfAnalysis(pages,{sha256:'c'.repeat(64)},projectId);
    const inventory=buildWorkflowAnalysis({material:pdf.source,projectId,pdf});
    const headers=inventory.furniture.filter(a=>a.kind==='header');
    assert.deepEqual(headers.map(a=>a.sourcePage),[1,2,3]);
    assert.equal(inventory.furniture.filter(a=>a.kind==='footer').length,5);
    assert.deepEqual(pdf.pages[1].edgeTextEvidence.find(l=>l.kind==='header').pages,[1,2,3]);
    const draft=pdfAuthoringPlan(pdf,{pages:[2]},projectId,'reference');
    assert.equal(draft.furniture.find(a=>a.kind==='header').lines[0].text,'시설 점검 보고서 2');
    assert.ok(!draft.blocks.some(b=>b.text==='시설 점검 보고서 2'));
});

test('visual review compares printed heading glyphs including the renderer-generated outline label',async()=>{
    const {DOMMatrix,Path2D,ImageData}=require('@napi-rs/canvas');
    Object.assign(globalThis,{DOMMatrix,Path2D,ImageData});
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage,packHwpxPackage}=await import(report+'hwpxPackage.js');
    const {indexCandidate}=await import(report+'harnessNative.js');
    const {checkVisualReview}=await import(root+'node-visual-review.mjs');
    const {strToU8}=require('fflate');
    const text='3.1 Pump station',bbox=[60,110,230,127];
    const source=await PDFDocument.create();
    source.addPage([595,842]).drawText(text,{x:60,y:716,size:15});
    const pdfBytes=await source.save(),sha=createHash('sha256').update(pdfBytes).digest('hex');
    const plan=pdfAuthoringPlan(analysis(sha,[page(1,{lines:[line(text,bbox,15)]})]),{pages:[1]},projectId,'reference');
    const clean=writePdfHwpx(plan).bytes,entries=readHwpxPackage(clean),section='Contents/section0.xml';
    entries[section]=strToU8(strFromU8(entries[section]).replace(/outlineShapeIDRef="\d+"/,'outlineShapeIDRef="1"'));
    for(const [bytes,duplicate] of [[packHwpxPackage(entries),true],[clean,false]]){
        const index=await indexCandidate(bytes),heading=index.items.find(i=>i.text===text);
        assert.equal(heading.outline,1);
        const item={id:'original-heading',kind:'heading',text,source:{page:1,bbox}};
        const report=await checkVisualReview({pdfBytes,bytes,index,inventory:{sourceSha256:sha,pages:[1],items:[item]},
            links:[{id:item.id,address:heading.address}],issues:[]});
        assert.deepEqual(report.unverified,[]);
        const difference=report.findings.find(f=>f.metrics.textBasis==='rendered-heading');
        assert.equal(Boolean(difference),duplicate);
        if(difference){assert.equal(difference.kind,'differentText');assert.equal(difference.severity,'review');}
        if(duplicate){
            const print=await PDFDocument.create();
            print.addPage([595,842]).drawText('1) '+text,{x:60,y:716,size:15});
            const printed=await checkVisualReview({pdfBytes,printedPdfBytes:await print.save(),bytes,index,
                inventory:{sourceSha256:sha,pages:[1],items:[item]},links:[{id:item.id,address:heading.address}],issues:[]});
            assert.equal(printed.findings[0]?.metrics.textBasis,'rendered-heading');
            assert.equal(printed.findings[0].severity,'review');
        }
    }
});

test('reference HWPX keeps the divider title, parallel native tables and integer cell width ratios', async () => {
    const {pdfAuthoringPlan,writePdfHwpx} = await import(report + 'pdfHwpxWriter.js');
    const {readHwpxPackage} = await import(report + 'hwpxPackage.js');
    const sha256 = 'a'.repeat(64);
    const table = (id,x) => {
        const bbox = [x,250,x+120,290], lines = [line(id,[x+2,255,x+70,267],9)];
        const cell = {id:id+'-cell', row:0, column:0, rowSpan:1, colSpan:1, text:id, bbox, lines};
        cell.geometrySource = {...cell,pdfSourceSha256:sha256,cellId:cell.id,expectedText:id,
            lineSignature:JSON.stringify(lines),page:2};
        return {id,rows:1,columns:1,columnWidths:[120],rowHeights:[40],bbox,cells:[cell]};
    };
    const title = line('제5장 전기 분야',[130,230,410,255],22);
    const pages = [
        page(1,{kind:'divider',lines:[title],decorationFills:[{bbox:[120,220,420,268],color:'#eeeeee'}]}),
        page(2,{tables:[table('LEFT',65),table('RIGHT',250)]})
    ];
    const plan = pdfAuthoringPlan(analysis(sha256,pages),{pages:[1,2]},projectId,'reference');
    const entries = readHwpxPackage(writePdfHwpx(plan).bytes);
    const header = strFromU8(entries['Contents/header.xml']);
    const divider = strFromU8(entries['Contents/section0.xml']);
    const parallel = divider;
    const titleShape = [...divider.matchAll(/<hp:rect\b[\s\S]*?<\/hp:rect>/g)]
        .map(match=>match[0]).find(xml=>xml.includes('<hp:t>제5장 전기 분야</hp:t>'));
    assert.equal(titleShape,undefined);
    const {indexHwpxSection}=await import(report+'hwpxPackage.js');
    const titleParagraph=indexHwpxSection(divider,'Contents/section0.xml').nodes.find(n=>
        n.paragraph?.textSlots.some(slot=>slot.text==='제5장 전기 분야'));
    assert.equal(titleParagraph.parent.name,'hs:sec');
    assert.notEqual(titleParagraph.attrs.styleIDRef,'0');
    const shape=[...header.matchAll(/<hh:paraPr\b[^>]*>[\s\S]*?<\/hh:paraPr>/g)]
        .map(m=>m[0]).find(xml=>xml.startsWith('<hh:paraPr id="'+titleParagraph.attrs.paraPrIDRef+'"'));
    assert.match(shape,/<hh:heading type="OUTLINE"[^>]*level="0"/);
    const outline=divider.match(/outlineShapeIDRef="(\d+)"/)[1];
    const numbering=header.match(new RegExp('<hh:numbering id="'+outline+'"[^>]*>([\\s\\S]*?)</hh:numbering>'))[1];
    assert.equal([...numbering.matchAll(/<hh:paraHead [^>]+><\/hh:paraHead>/g)].length,10);
    const {openNativePreview}=await import('../../src/worker/node-native-preview.mjs');
    const preview=await openNativePreview(writePdfHwpx(plan).bytes);
    try {
        const runs=JSON.parse(preview.document.getPageTextLayout(0)).runs;
        const lines=[...Map.groupBy(runs,r=>Math.round(r.y)).values()].map(line=>
            line.map(r=>r.text).join('').replace(/\s/g,''));
        assert.deepEqual(lines.filter(text=>text.includes('제5장전기분야')),['제5장전기분야']);
    } finally {preview.dispose();}
    assert.equal([...parallel.matchAll(/<hp:tbl\b[\s\S]*?<\/hp:tbl>/g)].length,2);
    for (const [label,x] of [['LEFT',6500],['RIGHT',25000]]) {
        const nativeTable = [...parallel.matchAll(/<hp:tbl\b[\s\S]*?<\/hp:tbl>/g)]
            .map(match=>match[0]).find(xml=>xml.includes('<hp:t>'+label+'</hp:t>'));
        const pos=nativeTable.match(/<hp:pos\b[^>]+>/)[0];
        assert.match(pos,/flowWithText="1"[^>]+vertRelTo="PARA" horzRelTo="COLUMN"/);
        const left=Number(parallel.match(/<hp:margin[^>]+left="(\d+)"/)[1]);
        assert.equal(Number(pos.match(/horzOffset="(-?\d+)"/)[1])+left,x);
        const charId = nativeTable.match(/<hp:run charPrIDRef="(\d+)"><hp:t>/)[1];
        assert.match(header,new RegExp(`<hh:charPr id="${charId}"[^>]*>[\\s\\S]*?<hh:ratio hangul="96" latin="96"`));
    }
    assert.doesNotMatch(header, /<hh:ratio[^>]+\d\.\d/);
});

test('a dense plot with a figure caption clips the original data markers and keeps its caption editable', async () => {
    const {extractNodePdfPictures} = await import(root + 'node-pictures.mjs');
    const {pdfAuthoringPlan,writePdfHwpx} = await import(report + 'pdfHwpxWriter.js');
    const {readHwpxPackage} = await import(report + 'hwpxPackage.js');
    const pdf = await PDFDocument.create();
    const sourcePage = pdf.addPage([595,842]);
    sourcePage.drawRectangle({x:60,y:650,width:160,height:64,color:rgb(1,1,.85)});
    sourcePage.drawCircle({x:110,y:682,size:4,color:rgb(1,0,0)});
    const bytes = await pdf.save();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const table = {id:'pdf:p1:t0',bbox:[60,128,220,192],rows:8,columns:8,rowHeights:Array(8).fill(8),
        cells:Array.from({length:64},()=>({text:''}))};
    const caption = line('<그림 4-1> 설비 측정',[62,201,160,214],10);
    const rule = {axis:'v',at:110,start:119,end:190,color:'#000000',widthPt:.5};
    const source = analysis(sha256,[page(1,{tables:[table],lines:[caption],decorationLines:[rule]})]);
    const pictures = await extractNodePdfPictures(bytes,source,[1],{includeChartRegions:true});
    const plot = pictures['pdf:p1:t0:chart'];
    assert.equal(plot.method,'pdf-plot-region');
    const canvas = createCanvas(plot.width,plot.height);
    const context = canvas.getContext('2d');
    context.drawImage(await loadImage(Buffer.from(plot.bytes)),0,0);
    const red = context.getImageData(150,96,1,1).data;
    assert.deepEqual([...red],[255,0,0,255]);

    const plan = pdfAuthoringPlan(source,{pages:[1]},projectId,'reference');
    const entries = readHwpxPackage(writePdfHwpx(plan,{pictures}).bytes);
    const section = strFromU8(entries['Contents/section0.xml']);
    assert.match(section, /<hp:pic\b/);
    assert.doesNotMatch(section, /<hp:tbl\b/);
    assert.doesNotMatch(section, /<hp:line\b/);
    const pic=section.match(/<hp:pic\b[\s\S]*?<\/hp:pic>/)[0];
    assert.match(pic, /treatAsChar="1"[^>]+vertRelTo="PARA"/);
    assert.match(pic, /<hp:caption\b[\s\S]*?&lt;그림 4-1&gt; 설비 측정[\s\S]*?<\/hp:caption>/);
    assert.equal(section.split('설비 측정').length-1,1);
    const {pdfChartRegions}=await import(report+'pdfReferenceLayout.js');
    const frame={bbox:[60,128,220,192],color:'#eeeeee'};
    const framed=page(1,{tables:[],lines:[caption,line('0',[64,170,74,180],8),line('5',[64,145,74,155],8)],
        decorationFills:[frame],vectorPaths:[{bbox:[80,140,205,175],points:[[80,175],[130,140],[205,170]]}]});
    assert.deepEqual(pdfChartRegions(framed).map(c=>c.bbox),[frame.bbox]);
    assert.deepEqual(pdfChartRegions({...framed,lines:[caption]}),[]);
});

test('four raster panels flow in one native table with one editable caption',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const pics={},images=[];
    const bytes=createCanvas(60,40).toBuffer('image/png');
    for(const y of [200,244])for(const x of [80,145]){
        const id='panel'+images.length;
        images.push({id,kind:'figure',bbox:[x,y,x+60,y+40],operator:images.length});
        pics[id]={bytes,width:60,height:40};
    }
    const caption=line('<그림 1-1> 패널',[96,291,188,303],10);
    const plan=pdfAuthoringPlan(analysis('a'.repeat(64),[page(1,{images,lines:[caption]})]),{pages:[1]},projectId,'reference');
    const xml=strFromU8(readHwpxPackage(writePdfHwpx(plan,{pictures:pics}).bytes)['Contents/section0.xml']);
    const table=xml.match(/<hp:tbl\b[\s\S]*?<\/hp:tbl>/)[0];
    assert.match(table,/pageBreak="NONE"[^>]+rowCnt="2" colCnt="2"/);
    assert.equal([...table.matchAll(/<hp:pic\b/g)].length,4);
    assert.equal([...table.matchAll(/treatAsChar="1"[^>]*vertRelTo="PARA"/g)].length,5);
    assert.match(table,/<hp:caption\b[\s\S]*?&lt;그림 1-1&gt; 패널[\s\S]*?<\/hp:caption>/);
    assert.equal(xml.split('패널').length-1,1);
});

test('captioned one-cell tables own their outline and soft wraps stay within list paragraphs',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const stroke=(axis,at,start,end)=>({axis,at,start,end,widthPt:.5,color:'#222222'});
    const lines=[line('<표 1-1> 점검',[60,90,140,102],10),line('· 정기 점검',[65,122,130,134],10),
        line('결과 기록',[65,138,128,150],10),line('⋅ 현장 확인',[65,158,133,170],10),
        line('다음 문단',[60,240,130,251],10)];
    const rules=[stroke('h',115,60,260),stroke('h',190,60,260),stroke('v',60,115,190),
        stroke('v',260,115,190),stroke('h',149,65,128),stroke('h',256,60,180)];
    const plan=pdfAuthoringPlan(analysis('a'.repeat(64),[page(1,{lines,decorationLines:rules})]),{pages:[1]},projectId,'reference');
    const table=plan.blocks.find(b=>b.kind==='table').table;
    assert.equal(table.cells.length,1);
    assert.equal(table.cells[0].borders.left.type,'SOLID');
    const out=readHwpxPackage(writePdfHwpx(plan).bytes),sec=strFromU8(out['Contents/section0.xml']);
    const cell=sec.match(/<hp:tc\b[\s\S]*?<\/hp:tc>/u)[0];
    assert.equal((cell.match(/<hp:p\b/gu)||[]).length,2);
    assert.doesNotMatch(cell,/<hp:lineBreak\b/u);
    assert.match(cell,/결과 기록/u);
    assert.match(strFromU8(out['Contents/header.xml']),/<hh:underline type="BOTTOM"/u);
    const drawn=sec.match(/<hp:line\b[\s\S]*?<\/hp:line>/gu);
    assert.equal(drawn.length,1);
    assert.match(drawn[0],/flowWithText="1"[^>]*vertRelTo="PARA"/u);
    const owner=sec.match(/<hp:p\b(?:(?!<hp:p\b)[\s\S])*?<hp:line\b[\s\S]*?<\/hp:p>/u)[0];
    assert.match(owner,/다음 문단/u);
});

test('residual OCR strips share a real inline row between editable body lines',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const xy=[[80,180,150,194],[150,180,225,194]];
    const images=xy.map((bbox,i)=>({id:'strip'+i,kind:'text-raster',bbox,operator:i}));
    const pictures=Object.fromEntries(images.map(im=>[im.id,{bytes:createCanvas(70,14).toBuffer('image/png'),width:70,height:14}]));
    const pg=page(1,{images,lines:[line('First line',[80,150,180,164],12),line('Following line',[80,210,200,224],12)]});
    const plan=pdfAuthoringPlan(analysis('c'.repeat(64),[pg]),{pages:[1]},projectId,'reference');
    plan.rasterOcr={converted:2,retained:2,pages:[]};
    for(const spec of [{},{styleFitProfile:{schema:'style-fit/1',preserveSourcePageStarts:true}}]){
        const {bytes}=writePdfHwpx(plan,{pictures,spec});
        const sec=strFromU8(readHwpxPackage(bytes)['Contents/section0.xml']);
        const pics=[...sec.matchAll(/<hp:pic\b[\s\S]*?<\/hp:pic>/g)];
        assert.equal(pics.length,2);
        for(const pic of pics)assert.match(pic[0],/treatAsChar="1"/);
        assert.ok(sec.indexOf('First line')<pics[0].index && pics[1].index<sec.indexOf('Following line'));
    }
});

test('second verification counts overlapping line pairs once and excludes adjacent rows and empty gaps',async()=>{
    const {lineIntersections}=await import(root+'node-line-layout.mjs');
    const run=(paraIdx,x,y,w,offset=0)=>({secIdx:0,paraIdx,charStart:offset,x,y,w,h:12,text:'A'});
    const {count}=lineIntersections([run(1,0,10,10),run(1,40,10,10,1),run(2,20,6,5),
        run(3,4,19,44),run(4,4,31,8)]);
    assert.equal(count,1);
    assert.equal(lineIntersections([run(1,20,10,40),run(1,20,10,45,1)]).count,1);
    assert.equal(lineIntersections([run(4,0,22,16)],[{secIdx:0,paraIdx:3,x:0,y:15,h:12,w:30}]).count,1);
});

test('source face weight and gothic family survive fallback and generated run formatting',async()=>{
    const {sourceWeight}=await import(report+'pdfFonts.js');
    const {pdfRunTypography}=await import(report+'pdfCellLayout.js');
    const {resolvePreviewFonts}=await import(root+'node-preview-fonts.mjs');
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const family='없는 견고딕', weight=sourceWeight(family,{os2Weight:400});
    assert.equal(weight.reason,'family-name');
    assert.equal(sourceWeight('Sans',{os2Weight:700}).reason,'OS/2.usWeightClass');
    assert.equal(sourceWeight('Display',{familyClass:8,stemPerEm:.114}).reason,'outline-I');
    assert.equal(sourceWeight('Sans',{pdfStemV:1000}).bold,false);
    const heading=line('5.1 합성 제목',[77,105,230,125],16);
    heading.fonts=[family];Object.assign(heading.runs[0].style,{font:family,fontInfo:{weight}});
    assert.equal(pdfRunTypography(heading.runs[0],{bold:false}).typography.bold,true);
    const pg=page(1,{lines:[heading],fontEvidence:[{family,weight}]});
    const plan=pdfAuthoringPlan(analysis('c'.repeat(64),[pg]),{pages:[1]},projectId,'reference');
    const pkg=readHwpxPackage(writePdfHwpx(plan,{installedFamilies:['함초롬돋움','함초롬바탕']}).bytes);
    const source=JSON.parse(strFromU8(pkg['Contents/harness-source.json']));
    assert.ok(source.fontSubstitutions.some(s=>s.original===family&&s.replacement==='함초롬돋움'));
    assert.equal(source.fontEvidence[0].weight.reason,'family-name');
    const section=strFromU8(pkg['Contents/section0.xml']).replace(/<hp:ctrl>[\s\S]*?<\/hp:ctrl>/g,'');
    assert.ok(section.includes('5.1 합성 제목'));
    const id=section.slice(0,section.indexOf('5.1 합성 제목')).split('<hp:run charPrIDRef="').at(-1).split('"')[0];
    const def=strFromU8(pkg['Contents/header.xml']).split('<hh:charPr id="'+id+'"')[1].split('</hh:charPr>')[0];
    assert.match(def,/<hh:bold\s*\/>/);
    assert.match(resolvePreviewFonts('<text font-family="HY울릉도M">가</text>',[{family:'HYwulM'},{family:'Malgun Gothic'}]),/font-family="HYwulM"/);
});

test('overlapping same-row raster strips composite cleanly and reserve inline flow',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const {checkLineLayout}=await import(root+'node-line-layout.mjs');
    const mkPng=(w,h,rgba)=>{const c=createCanvas(w,h),ctx=c.getContext('2d');ctx.fillStyle=rgba;ctx.fillRect(0,0,w,h);return new Uint8Array(c.toBuffer('image/png'));};
    const images=[
        {id:'ov0',kind:'text-raster',bbox:[95,180,350,195],operator:0},
        {id:'ov1',kind:'text-raster',bbox:[320,180,530,195],operator:1},
    ];
    const pictures={
        ov0:{bytes:mkPng(255,15,'rgba(10,10,10,0.9)'),width:255,height:15},
        ov1:{bytes:mkPng(210,15,'rgba(20,20,20,0.9)'),width:210,height:15},
    };
    const pg=page(1,{images,lines:[line('Leading paragraph',[95,140,220,154],12),line('Following paragraph',[95,215,240,229],12)]});
    const plan=pdfAuthoringPlan(analysis('d'.repeat(64),[pg]),{pages:[1]},projectId,'reference');
    const {bytes}=writePdfHwpx(plan,{pictures});
    const pkg=readHwpxPackage(bytes);
    const sec=strFromU8(pkg['Contents/section0.xml']);
    const pics=[...sec.matchAll(/<hp:pic\b[\s\S]*?<\/hp:pic>/g)];
    assert.equal(pics.length,1);
    assert.match(pics[0][0],/treatAsChar="1"/);
    const prov=JSON.parse(strFromU8(pkg['Contents/harness-source.json']));
    assert.deepEqual(prov.assets.map(a=>a.sourceImageId).sort(),['ov0','ov1']);
    const ll=await checkLineLayout(bytes);
    assert.equal(ll.count,0);
});

test('cell text-raster strips bind inline inside their owning table cell without overlap',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const {checkLineLayout}=await import(root+'node-line-layout.mjs');
    const mkPng=(w,h,rgba)=>{const c=createCanvas(w,h),ctx=c.getContext('2d');ctx.fillStyle=rgba;ctx.fillRect(0,0,w,h);return new Uint8Array(c.toBuffer('image/png'));};
    const cells=[
        {id:'h0',row:0,column:0,rowSpan:1,colSpan:2,text:'항목',bbox:[72,120,500,145]},
        {id:'c0',row:1,column:0,rowSpan:1,colSpan:1,text:'구분',bbox:[72,145,150,185]},
        {id:'c1',row:1,column:1,rowSpan:1,colSpan:1,text:'∙',bbox:[150,145,500,185],lines:[line('∙',[153,158,160,170],10)]},
    ];
    const table={id:'tbl-raster',rows:2,columns:2,bbox:[72,120,500,185],columnWidths:[78,350],rowHeights:[25,40],headerRows:[0],cells};
    const images=[
        {id:'cr0',kind:'text-raster',bbox:[166,157,300,171],operator:0},
        {id:'cr1',kind:'text-raster',bbox:[270,157,380,171],operator:1},
    ];
    const pictures={
        cr0:{bytes:mkPng(134,14,'rgba(0,0,0,0.9)'),width:134,height:14},
        cr1:{bytes:mkPng(110,14,'rgba(0,0,0,0.9)'),width:110,height:14},
    };
    const pg=page(1,{tables:[table],images});
    const plan=pdfAuthoringPlan(analysis('e'.repeat(64),[pg]),{pages:[1]},projectId,'reference');
    const {bytes}=writePdfHwpx(plan,{pictures});
    const sec=strFromU8(readHwpxPackage(bytes)['Contents/section0.xml']);
    const tblXml=sec.match(/<hp:tbl\b[\s\S]*?<\/hp:tbl>/)[0];
    assert.match(tblXml,/<hp:pic\b[\s\S]*?treatAsChar="1"/);
    assert.equal((sec.match(/<hp:pic\b/g)||[]).length,1);
    const ll=await checkLineLayout(bytes);
    assert.equal(ll.count,0);
});

test('decorated footer rule higher than default bottom+footer lifts body boundary without double-counting footer',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const mk=(at,hash)=>writePdfHwpx(pdfAuthoringPlan(analysis(hash,[page(1,{
        lines:[line('Body start',[60,120,180,134],12),line('- 1 -',[285,787,315,799],10)],
        decorationLines:[{axis:'h',start:60,end:535,at,widthPt:1,color:'#939393',cap:'FLAT'}],
    })]),{pages:[1]},projectId,'reference')).bytes;
    const secLow=strFromU8(readHwpxPackage(mk(768.6,'f'.repeat(64)))['Contents/section0.xml']);
    const marginLow=secLow.match(/<hp:margin\b[^>]*>/)[0];
    const bottomLow=Number(marginLow.match(/\bbottom="(\d+)"/)[1]),footerLow=Number(marginLow.match(/\bfooter="(\d+)"/)[1]);
    assert.ok(bottomLow+footerLow>=7400,`expected bottom+footer >= 7400 to clear 768.6pt, got ${bottomLow}+${footerLow}`);
    assert.ok(bottomLow<=5800,`expected default bottom when bottom+footer already clears 768.6pt, got ${bottomLow}`);
    const secHigh=strFromU8(readHwpxPackage(mk(758,'4'.repeat(64)))['Contents/section0.xml']);
    const marginHigh=secHigh.match(/<hp:margin\b[^>]*>/)[0];
    const bottomHigh=Number(marginHigh.match(/\bbottom="(\d+)"/)[1]),footerHigh=Number(marginHigh.match(/\bfooter="(\d+)"/)[1]);
    assert.ok(bottomHigh+footerHigh>=8500,`expected bottom+footer >= 8500 to clear 758pt, got ${bottomHigh}+${footerHigh}`);
});

test('inline panelGrid avoids double outMarginBottom, treatAsChar=0 reserves overhang, and cross-page headings keep clearance',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const {checkLineLayout}=await import(root+'node-line-layout.mjs');
    const panelBytes=createCanvas(80,50).toBuffer('image/png');
    const pics={};
    const imgs=[0,1].map(i=>{
        const id='pan'+i;
        pics[id]={bytes:panelBytes,width:80,height:50};
        return {id,kind:'figure',bbox:[80+i*105,620,180+i*105,690],operator:i};
    });
    const cap1=line('<그림 5-2-1> 설비 전경',[115,698,255,711],10);
    const tblCells=[
        {id:'t0h',row:0,column:0,rowSpan:1,colSpan:2,text:'구분',bbox:[80,450,480,475]},
        {id:'t0a',row:1,column:0,rowSpan:1,colSpan:1,text:'항목',bbox:[80,475,200,505]},
        {id:'t0b',row:1,column:1,rowSpan:1,colSpan:1,text:'내용',bbox:[200,475,480,505]},
    ];
    const p1=page(1,{
        lines:[line('5.2.1 개요',[80,120,170,136],13),line('가. 전원공급',[85,155,190,169],12),line('본문 첫째 줄입니다.',[85,185,220,198],10),line('본문 둘째 줄입니다.',[85,205,220,218],10),cap1],
        tables:[{id:'p1:t0',rows:2,columns:2,bbox:[80,450,480,505],columnWidths:[120,280],rowHeights:[25,30],headerRows:[0],cells:tblCells}],
        images:imgs
    });
    const p2=page(2,{
        lines:[line('나. 제어반 설치 전경',[85,95,230,109],12),line('제어반 점검 본문입니다.',[85,125,240,138],10)]
    });
    const plan=pdfAuthoringPlan(analysis('1'.repeat(64),[p1,p2]),{pages:[1,2]},projectId,'reference');
    const {bytes}=writePdfHwpx(plan,{pictures:pics});
    const pkg=readHwpxPackage(bytes);
    const sec=strFromU8(pkg['Contents/section0.xml']);
    const hdr=strFromU8(pkg['Contents/header.xml']);
    const panelTbl=[...sec.matchAll(/<hp:tbl\b[^>]*>[\s\S]*?<\/hp:tbl>/g)].map(m=>m[0]).find(t=>t.includes('&lt;그림 5-2-1&gt;'));
    assert.ok(panelTbl);
    assert.match(panelTbl,/treatAsChar="1"/);
    const outBottom=Number(panelTbl.match(/<hp:outMargin\b[^>]*\bbottom="(\d+)"/)[1]);
    assert.equal(outBottom,0,'treatAsChar=1 panelGrid must not double-count bottom caption overhang in outMargin');
    const headMatch=sec.match(/<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*>(?:(?!<\/hp:p>)[\s\S])*?나\.(?:(?!<\/hp:p>)[\s\S])*?제어반 설치 전경/);
    assert.ok(headMatch);
    const ppXml=hdr.split(`<hh:paraPr id="${headMatch[1]}"`)[1].split('</hh:paraPr>')[0];
    const prevVal=Number(ppXml.match(/<hc:prev value="(\d+)"/)[1]);
    assert.ok(prevVal>=1400,`expected cross-page heading prev >= 1400, got ${prevVal}`);
    const ll=await checkLineLayout(bytes);
    assert.equal(ll.count,0);
});

test('figure-band bottom caption and table caption honor source family and outline-I bold evidence without bolding regular faces',async()=>{
    const {sourceWeight}=await import(report+'pdfFonts.js');
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const boldFace='HY울릉도M', regularFace='함초롬바탕';
    const boldWeight=sourceWeight(boldFace,{familyClass:8,stemPerEm:.1143,os2Weight:400});
    const regularWeight={sans:false,bold:false,reason:null,os2Weight:400};
    assert.equal(boldWeight.bold,true);
    const panelBytes=createCanvas(60,40).toBuffer('image/png');
    const pics={};
    const imgs=[0,1].map(i=>{const id='f'+i;pics[id]={bytes:panelBytes,width:60,height:40};return {id,kind:'figure',bbox:[80+i*65,200,140+i*65,240],operator:i};});
    const figCap=line('<그림 5-2-1> 수전설비 설치 전경',[96,252,204,264],12);
    figCap.fonts=[boldFace];figCap.runs[0].style={font:boldFace,size:12,fontInfo:{weight:boldWeight}};
    const tblCapBold=line('<표 5-2-1> 전기설비 점검현황',[80,310,230,322],12);
    tblCapBold.fonts=[boldFace];tblCapBold.runs[0].style={font:boldFace,size:12,fontInfo:{weight:boldWeight}};
    const tblCells=[
        {id:'c0',row:0,column:0,rowSpan:1,colSpan:2,text:'구분',bbox:[80,330,380,352],fonts:[regularFace],runs:[{text:'구분',bbox:[85,335,120,347],style:{font:regularFace,size:10,fontInfo:{weight:regularWeight}}}]},
        {id:'c1',row:1,column:0,rowSpan:1,colSpan:1,text:'항목',bbox:[80,352,200,374],fonts:[regularFace]},
        {id:'c2',row:1,column:1,rowSpan:1,colSpan:1,text:'정상',bbox:[200,352,380,374],fonts:[regularFace]},
    ];
    const tbl1={id:'p1:t0',rows:2,columns:2,bbox:[80,330,380,374],columnWidths:[120,180],rowHeights:[22,22],headerRows:[0],cells:tblCells};
    const regularCap=line('<표 5-2-2> 일반 글꼴 표',[80,410,220,422],10);
    regularCap.fonts=[regularFace];regularCap.runs[0].style={font:regularFace,size:10,fontInfo:{weight:regularWeight}};
    const tbl2={id:'p1:t1',rows:1,columns:1,bbox:[80,430,380,455],columnWidths:[300],rowHeights:[25],headerRows:[],cells:[{id:'r0',row:0,column:0,rowSpan:1,colSpan:1,text:'내용',bbox:[80,430,380,455],fonts:[regularFace]}]};
    const pg=page(1,{
        lines:[figCap,tblCapBold,regularCap],
        images:imgs,
        tables:[tbl1,tbl2],
        fontEvidence:[{family:boldFace,weight:boldWeight},{family:regularFace,weight:regularWeight}]
    });
    const plan=pdfAuthoringPlan(analysis('2'.repeat(64),[pg]),{pages:[1]},projectId,'reference');
    const pkg=readHwpxPackage(writePdfHwpx(plan,{pictures:pics,installedFamilies:['HY울릉도M','함초롬바탕','함초롬돋움']}).bytes);
    const sec=strFromU8(pkg['Contents/section0.xml']),hdr=strFromU8(pkg['Contents/header.xml']);
    const fontId=name=>hdr.match(new RegExp(`<hh:font id="(\\d+)" face="${name}"`))?.[1];
    const charMeta=cid=>{
        const def=hdr.split(`<hh:charPr id="${cid}"`)[1].split('</hh:charPr>')[0];
        return {bold:/<hh:bold\s*\/>/.test(def),hangulFontId:def.match(/hangul="(\d+)"/)?.[1]};
    };
    for(const needle of ['수전설비 설치 전경','전기설비 점검현황']){
        const runCid=sec.slice(0,sec.indexOf(needle)).split('<hp:run charPrIDRef="').at(-1).split('"')[0];
        const meta=charMeta(runCid);
        assert.equal(meta.bold,true,`expected bold on ${needle}`);
        assert.equal(meta.hangulFontId,fontId(boldFace),`expected ${boldFace} on ${needle}`);
    }
    const regCid=sec.slice(0,sec.indexOf('일반 글꼴 표')).split('<hp:run charPrIDRef="').at(-1).split('"')[0];
    assert.equal(charMeta(regCid).bold,false,'regular caption font must remain non-bold');
});

test('raster rows use PERCENT 100 line spacing so RHWP vertical pitch matches source PDF without footer overlap',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const {checkLineLayout}=await import(root+'node-line-layout.mjs');
    const {openNativePreview}=await import(root+'node-native-preview.mjs');
    const mkPng=(w,h)=>{const c=createCanvas(w,h),ctx=c.getContext('2d');ctx.fillStyle='#111111';ctx.fillRect(0,0,w,h);return new Uint8Array(c.toBuffer('image/png'));};
    const images=[],pictures={};
    for(let i=0;i<26;i++){
        const y=95+i*25.2, id='rr'+i;
        images.push({id,kind:'text-raster',bbox:[95,y,480,y+15.2],operator:i});
        pictures[id]={bytes:mkPng(385,15),width:385,height:15};
    }
    const pg=page(1,{
        images,
        lines:[line('- 1 -',[285,787,315,799],10)],
        decorationLines:[{axis:'h',start:60,end:535,at:768.6,widthPt:1,color:'#939393',cap:'FLAT'}]
    });
    const plan=pdfAuthoringPlan(analysis('3'.repeat(64),[pg]),{pages:[1]},projectId,'reference');
    const {bytes}=writePdfHwpx(plan,{pictures});
    const hdr=strFromU8(readHwpxPackage(bytes)['Contents/header.xml']);
    assert.match(hdr,/<hh:lineSpacing type="PERCENT" value="100" unit="HWPUNIT"\/>/);
    const {document,dispose}=await openNativePreview(bytes);
    try{
        const ctrls=JSON.parse(document.getPageControlLayout(0)).controls.filter(c=>c.type==='image'&&!c.headerFooter).sort((a,b)=>a.y-b.y);
        assert.ok(ctrls.length>=2);
        const stepPt=(ctrls[1].y-ctrls[0].y)*0.75;
        assert.ok(Math.abs(stepPt-25.2)<=1,`expected RHWP raster step ~25.2pt, got ${stepPt}`);
    }finally{dispose();}
    const ll=await checkLineLayout(bytes);
    assert.equal(ll.count,0);
});

test('verified embeddable source fonts stay preserved and embedded while unembeddable missing fonts still substitute',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'pdfHwpxWriter.js');
    const {readHwpxPackage}=await import(report+'hwpxPackage.js');
    const makeSfnt=(family,ch)=>{
        const dv=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
        const enc16=s=>{const b=new Uint8Array(s.length*2),v=dv(b);for(let i=0;i<s.length;i++)v.setUint16(i*2,s.charCodeAt(i));return b;};
        const head=new Uint8Array(54);dv(head).setUint32(12,0x5f0f3cf5);dv(head).setUint16(18,1000);
        const maxp=new Uint8Array(6);dv(maxp).setUint16(4,2);
        const hhea=new Uint8Array(36);dv(hhea).setUint16(34,2);
        const hmtx=new Uint8Array(8);
        const loca=new Uint8Array(6);dv(loca).setUint16(4,2);
        const glyf=new Uint8Array(4);
        const os2=new Uint8Array(68);dv(os2).setUint16(4,400);dv(os2).setUint16(8,0);
        const famBytes=enc16(family);
        const name=new Uint8Array(18+famBytes.length),nv=dv(name);
        nv.setUint16(2,1);nv.setUint16(4,18);nv.setUint16(6,3);nv.setUint16(8,1);nv.setUint16(10,0x412);nv.setUint16(12,1);nv.setUint16(14,famBytes.length);
        name.set(famBytes,18);
        const cp=ch.codePointAt(0),cmap=new Uint8Array(4+8+32),cv=dv(cmap);
        cv.setUint16(2,1);cv.setUint16(4,3);cv.setUint16(6,1);cv.setUint32(8,12);
        cv.setUint16(12,4);cv.setUint16(14,32);cv.setUint16(18,4);cv.setUint16(20,4);cv.setUint16(22,1);
        cv.setUint16(26,cp);cv.setUint16(28,0xffff);cv.setUint16(32,cp);cv.setUint16(34,0xffff);
        cv.setInt16(36,(1-cp)&0xffff);cv.setInt16(38,0);
        const tables=[['OS/2',os2],['cmap',cmap],['glyf',glyf],['head',head],['hhea',hhea],['hmtx',hmtx],['loca',loca],['maxp',maxp],['name',name]];
        const al=n=>(n+3)&~3,out=new Uint8Array(12+tables.length*16+tables.reduce((s,[,b])=>s+al(b.length),0)),ov=dv(out);
        ov.setUint32(0,0x10000);ov.setUint16(4,tables.length);
        let off=12+tables.length*16;
        tables.forEach(([tag,b],i)=>{const r=12+i*16;out.set([...tag].map(c=>c.charCodeAt(0)),r);out.set(b,off);ov.setUint32(r+8,off);ov.setUint32(r+12,b.length);off+=al(b.length);});
        return out;
    };
    const embeddedFace='-윤고딕120', missingFace='없는고딕';
    const fontBytes=makeSfnt(embeddedFace,'가');
    const fontSha=createHash('sha256').update(fontBytes).digest('hex');
    const l1=line('가',[80,120,100,132],10), l2=line('나',[80,145,100,157],10);
    l1.fonts=[embeddedFace];l1.runs[0].style={font:embeddedFace,size:10};
    l2.fonts=[missingFace];l2.runs[0].style={font:missingFace,size:10};
    const pg=page(1,{lines:[l1,l2],fontEvidence:[{family:embeddedFace,baseFont:'CIDFont+F4',embeddedStreamSha256:fontSha,sourcePage:1}]});
    const plan=pdfAuthoringPlan(analysis('4'.repeat(64),[pg]),{pages:[1]},projectId,'reference');
    const fonts={assets:[{family:embeddedFace,bytes:fontBytes,sourceBytes:fontBytes,sourcePdfSha256:'4'.repeat(64),sourceStreamSha256:fontSha,baseFont:'CIDFont+F4',sourcePage:1,sha256:fontSha,requiredCharacters:'가'}],warnings:[]};
    const {bytes}=writePdfHwpx(plan,{fonts,installedFamilies:['함초롬돋움','함초롬바탕']});
    const pkg=readHwpxPackage(bytes);
    const hdr=strFromU8(pkg['Contents/header.xml']);
    const src=JSON.parse(strFromU8(pkg['Contents/harness-source.json']));
    assert.match(hdr,new RegExp(`<hh:font\\b[^>]*face="${embeddedFace}"[^>]*isEmbedded="1" binaryItemIDRef="sourceFont0"`));
    assert.ok(src.embeddedFonts.some(f=>f.family===embeddedFace));
    assert.ok(!src.fontSubstitutions.some(s=>s.original===embeddedFace),'embeddable source font must not be substituted');
    assert.ok(src.fontSubstitutions.some(s=>s.original===missingFace&&s.replacement==='함초롬돋움'));
});
