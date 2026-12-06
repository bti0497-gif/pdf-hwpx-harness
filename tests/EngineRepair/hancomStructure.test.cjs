const test=require('node:test'),assert=require('node:assert/strict');
const {zipSync,strToU8}=require('fflate');
test('한글 구조 검사는 개요 수준, 스타일, 본문 용지 고정과 캡션 번호 근거를 구별한다',async()=>{
    const dir='../../src/engine/';
    const {nativeInventory,verifyInventory}=await import(dir+'harnessInventory.js');
    const p=(id,style,text)=>'<p id="'+id+'" styleIDRef="'+style+'" paraPrIDRef="'+style+'"><run><t>'+text+'</t></run></p>';
    const entries={'Contents/header.xml':strToU8('<head><style id="0" name="바탕글"/><style id="1" name="큰 제목"/>'+
        '<paraPr id="1"><heading type="OUTLINE" level="1"/></paraPr></head>'),
        'Contents/section0.xml':strToU8('<sec>'+p(1,1,'5.1 개요')+p(2,0,'본문')+'<p styleIDRef="0"><run><pic id="7">'+
        '<pos vertRelTo="PAPER" flowWithText="0"/><caption><subList>'+p(3,0,'그림 1 사례')+'</subList></caption></pic>'+
        '<ctrl><footer><subList>'+p(4,0,'꼬리말')+'</subList></footer></ctrl></run></p></sec>')};
    const inspect=async()=>{
        const bytes=zipSync(entries),inventory=await nativeInventory(bytes);
        return (await verifyInventory(inventory,bytes)).compatibility;
    };
    const audit=await inspect();assert.equal(audit.bodyPaper,1);assert.equal(audit.paragraphs,5);
    assert.equal(audit.defaultStyleRatio,4/5);assert.equal(audit.roles.majorHeading['큰 제목'],1);
    assert.ok(audit.issues.some(i=>i.code==='bodyObjectFlowReview'));
    assert.ok(audit.issues.some(i=>i.code==='manualCaption'));
    assert.ok(!audit.issues.some(i=>i.code==='headingWithoutOutline'));
    entries['Contents/header.xml']=strToU8('<head><style id="1" name="큰 제목"/></head>');
    entries['Contents/harness-source.json']=strToU8(JSON.stringify({captionNumbers:[{section:'Contents/section0.xml',object:'7',text:'그림 1 사례',reason:'displayUnverified'}]}));
    const altered=await inspect();assert.ok(altered.issues.some(i=>i.code==='headingWithoutOutline'));
    assert.ok(!altered.issues.some(i=>i.code==='manualCaption'));
});
