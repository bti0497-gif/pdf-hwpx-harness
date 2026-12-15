const test=require('node:test');
const assert=require('node:assert/strict');
const {strToU8,strFromU8,zipSync}=require('fflate');
const report='../../src/engine/';
const p=(text,pos)=>'<hp:p styleIDRef="8"><hp:run charPrIDRef="2"><hp:t>'+text+'</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0"/><hp:lineseg textpos="'+pos+'"/></hp:linesegarray></hp:p>';
const section=content=>strToU8('<hs:sec xmlns:hp="p" xmlns:hs="s">'+content+'</hs:sec>');
const a='Contents/section0.xml',b='Contents/section1.xml';
test('HWPX-01 save and re-export clear 58/96 and 82/91 only',async()=>{
    const {packHwpxPackage,readHwpxPackage}=await import(report+'hwpxPackage.js');
    const good=p('가😀<hp:tab/>나<hp:lineBreak/>다',12)+p('정상',1);
    const input={[a]:section(p('가'.repeat(58),96)+good),[b]:section('<hp:tc>'+p('나'.repeat(82),91)+'</hp:tc>')};
    const before=zipSync(input);
    const positions=entries=>[a,b].flatMap(name=>[...strFromU8(entries[name]).matchAll(/textpos="(9[16])"/g)].map(m=>Number(m[1])));
    assert.deepEqual(positions(readHwpxPackage(before)),[96,91]);
    const saved=readHwpxPackage(packHwpxPackage(readHwpxPackage(before)));
    for(const entries of [saved,readHwpxPackage(packHwpxPackage(saved))]){
        assert.deepEqual(positions(entries),[]);
        for(const name of [a,b])assert.equal(strFromU8(entries[name]),strFromU8(input[name]).replace(/<hp:lineseg textpos="9[16]"\/>/,''));
    }
});

test('native input, headings, protected table, inherited paragraphs and analysis survive RHWP stages',async()=>{
    const {writePdfHwpx}=await import(report+'chapterHwpxWriter.js');
    const {newChapterPlan}=await import(report+'chapterModel.js');
    const {resolveChapterSkill}=await import(report+'chapterSkills.js');
    const {writeChapterStages,inspectChapter,stageRegressed}=await import(report+'chapterStages.js');
    const {renderChapter}=await import('../../src/worker/node-chapter-render.mjs');
    const {indexHwpxSection,readHwpxPackage,packHwpxPackage}=await import(report+'hwpxPackage.js');
    const skill=resolveChapterSkill({fields:{현장명:'가상 현장'}});
    const items=[
        {id:'title',role:'chapterTitle',text:'제1장 합성 검사'},
        {id:'heading',role:'subheading',text:'가. 측정'},
        {id:'intro',text:'측정 기준을 확인했다.'},
        {id:'table',role:'table',rows:[['항목','측정값'],['전압','220 V']]},
        {id:'result',role:'analysis',text:'측정 결과는 220 V이다. '.repeat(7).trim()},
        {id:'keep',role:'boilerplate',text:'개선빙한 검토'},
        {id:'exception',text:'개별 정렬',styleException:{align:'RIGHT'}}];
    const plan=await newChapterPlan({projectId:'project:harness',items,skill});
    const out=await writeChapterStages(plan,{}, {write:writePdfHwpx,render:renderChapter});
    const entries=readHwpxPackage(out.bytes);
    const header=strFromU8(entries['Contents/header.xml']);
    const xml=strFromU8(entries[a]);
    const {paragraphs}=indexHwpxSection(xml,a);
    const find=text=>paragraphs.find(p=>p.textSlots.map(s=>s.text).join('')===text);
    const align=p=>header.match(new RegExp('<hh:paraPr id="'+p.paragraphShapeId+'"[^>]*>.*?<hh:align horizontal="([^"]+)"','s'))[1];
    for(const i of [2,4,5])assert.equal(align(find(items[i].text)),'JUSTIFY');
    assert.equal(align(find(items[6].text)),'RIGHT');
    assert.equal(align(find('220 V')),'CENTER');
    assert.equal(align(find(items[0].text)),'CENTER');
    assert.match(header,new RegExp('<hh:style id="'+find(items[1].text).styleId+'"[^>]*nextStyleIDRef="'+find(items[2].text).styleId+'"'));
    assert.match(xml,/가상 현장/);
    assert.ok(out.review.chapterReview.stages.every(s=>s.pages>0&&s.adopted));
    assert.ok(out.review.chapterReview.hints.some(h=>h.objectId==='input/keep'&&h.reason.includes('오탈자')));
    assert.deepEqual(inspectChapter(plan,out.bytes).hints,[]);
    assert.ok(out.review.chapterReview.links.some(l=>l.objectId==='input/table/cell/table-1-1'&&l.targets.length===1));
    const swapped=xml.replace('>전압<','>교환<').replace('>220 V<','>전압<').replace('>교환<','>220 V<');
    const cellCheck=inspectChapter(plan,packHwpxPackage({...entries,[a]:strToU8(swapped)}));
    assert.equal(cellCheck.hints.filter(h=>h.stage==='H').length,2,'equal counts cannot conceal swapped cells');
    const changed=packHwpxPackage({...entries,[a]:strToU8(xml.replace('측정 기준을 확인했다.',''))});
    assert.ok(inspectChapter(plan,changed).hints.some(h=>h.objectId==='input/intro'));
    const base={pages:29,overlaps:0,defects:[]};
    assert.equal(stageRegressed(base,{...base,pages:26}),false);
    assert.equal(stageRegressed(base,{...base,pages:32}),false);
    assert.equal(stageRegressed(base,{...base,defects:['missing']}),true);
    const retried=await writeChapterStages(plan,{}, {write:writePdfHwpx,render:async bytes=>{
        const parts=readHwpxPackage(bytes);
        return {pages:1,overlaps:strFromU8(parts[a]).includes('가상 현장')?1:0};
    }});
    assert.ok(retried.review.chapterReview.stages.some(s=>s.stage==='E'&&!s.adopted));
    assert.doesNotMatch(strFromU8(readHwpxPackage(retried.bytes)[a]),/가상 현장/);
});

test('HWPX-01 compound controls, protected empty text, ambiguous repair and cache invalidation',async()=>{
    const {packHwpxPackage,readHwpxPackage,auditHwpxLinePositions}=await import(report+'hwpxPackage.js');
    const {changeFurnitureCellText}=await import(report+'reportRevise/furnitureTableCellEdits.js');
    const good=p('가<hp:fwSpace/>나<hp:nbSpace/>다<hp:tab></hp:tab>라',13)+
        '<hp:p><hp:run><hp:t/></hp:run><hp:linesegarray><hp:lineseg textpos="0"/></hp:linesegarray></hp:p>';
    const text='가'.repeat(82);
    const xml=section(good+'<hp:header><hp:tc>'+p(text,12)+'</hp:tc></hp:header>');
    const bytes=packHwpxPackage({[a]:xml});
    assert.deepEqual(auditHwpxLinePositions(bytes),[]);
    const start=strFromU8(xml).indexOf(text);
    const changed=changeFurnitureCellText(bytes,a,{cell:{text,textSpan:{start,end:start+82}}},text,'나'.repeat(40));
    const result=strFromU8(readHwpxPackage(changed)[a]);
    assert.ok(result.includes(good));
    assert.doesNotMatch(result,/textpos="12"/);
    assert.throws(()=>packHwpxPackage({[a]:section(p('가<hp:unknown/>',96))}),/HWPX-01/);
});
test('split tables retain row ownership and separate list lines in natural flow',async()=>{
    const {linkChapter}=await import(report+'chapterModel.js');
    const {flowingCellParagraphs}=await import(report+'pdfTableFlow.js');
    const blocks=[1,2].map(page=>{
        const bbox=page===1?[60,600,500,740]:[60,75,500,235];
        return {kind:'table',source:{page,bbox,tableId:'t'+page},table:{id:'t'+page,columns:2,
            cells:['측정','단위'].map((text,column)=>({id:'c'+column,text,column,row:0,colSpan:1,rowSpan:1}))}};
    });
    const {chapter}=linkChapter({blocks,source:{sha256:'c'.repeat(64)},
        sourcePages:[1,2].map(number=>({number,chapter:'A',heightPt:842}))},{version:1});
    assert.equal(chapter.objects[3].continuationOf,chapter.objects[0].id);
    assert.equal(chapter.objects[3].repeatedHeader,true);
    assert.equal(chapter.objects[4].sources[0].page,2);
    assert.ok(chapter.hints.some(h=>h.reason==='분할표 연결 확인'));
    const lines=['1) 첫 항목','2) 다음 항목','- 점검','A상: 220V','B상: 219V'];
    const paragraphs=flowingCellParagraphs({text:lines.join('\n')},lines.map(text=>({runs:[{text}],layout:{}})),true);
    assert.deepEqual(paragraphs.map(p=>p.text),lines);
    assert.ok(paragraphs.every(p=>p.layout.height===180));
});
test('natural chapter flow links the sentence across pages without restoring old fit',async()=>{
    const {pdfAuthoringPlan,writePdfHwpx}=await import(report+'chapterHwpxWriter.js');
    const projectId='project:synthetic';
    const pages=['측정 결과 전압은','220 V이다.'].map((text,i)=>({number:i+1,widthPt:595,heightPt:842,kind:'body',tables:[],images:[],
        lines:[{text,size:12,fonts:['Serif'],bbox:i?[60,85,180,97]:[60,740,530,752]}]}));
    const plan=pdfAuthoringPlan({schema:'hwpx-harness-pdf-analysis/1',projectId,source:{sha256:'a'.repeat(64)},pages},{pages:[1,2],harnessVersion:1},projectId,'reference');
    assert.equal(plan.blocks.length,1);
    assert.equal(plan.blocks[0].text,'측정 결과 전압은 220 V이다.');
    assert.deepEqual(plan.chapter.objects[0].sources.map(s=>s.page),[1,2]);
    const output=writePdfHwpx(plan,{spec:{headingPagination:'measured',preserveSourcePageStarts:true}});
    assert.equal(JSON.parse(strFromU8(require('fflate').unzipSync(output.bytes)['Contents/harness-source.json'])).bodyPagination,'flow');
    const {verifyInventory,pdfInventory}=await import(report+'harnessInventory.js');
    const source={schema:'hwpx-harness-pdf-analysis/1',projectId,source:{sha256:'a'.repeat(64)},pages};
    const inventory=pdfInventory(source,[1,2]);
    const verified=await verifyInventory(inventory,output.bytes);
    assert.equal(verified.links.filter(l=>l.status==='linked').length,2,JSON.stringify(verified.issues));
    assert.equal(verified.issues.some(issue=>issue.code==='missingPageAddress'),false);
});
