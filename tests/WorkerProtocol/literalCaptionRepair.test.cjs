const test = require('node:test');
const assert = require('node:assert/strict');
const {strToU8, strFromU8} = require('fflate');
const base = '../../src/engine/';
const para = text => '<hp:p><hp:run><hp:t>'+text+'</hp:t></hp:run></hp:p>';
const caption = (type,text) => '<hp:p><hp:run><hp:'+type+'><hp:caption><hp:subList>'+para(text)+'</hp:subList></hp:caption></hp:'+type+'></hp:run></hp:p>';
async function repair(content,selectedReferences=null) {
    const {packHwpxPackage,readHwpxPackage} = await import(base+'hwpxPackage.js');
    const {repairReportNumbering} = await import(base+'reportNumbering.js');
    const name='Contents/section0.xml';
    const bytes=packHwpxPackage({[name]:strToU8('<hs:sec xmlns:hp="urn:p" xmlns:hs="urn:s">'+content+'</hs:sec>')});
    const result=repairReportNumbering(bytes,{literalOnly:true,selectedReferences});
    return {...result,original:bytes,xml:strFromU8(readHwpxPackage(result.bytes)[name])};
}
test('caption cleanup updates literal captions and references in chapter order with independent figure and table counters', async()=>{
    const r=await repair(para('제3장 대상')+caption('tbl','표 3-2 시설')+para('표 3-2 참조')+
        caption('pic','그림 3-2-7 결과')+para('비교는 그림 3-2-7 참조')+para('제4장 부록')+caption('tbl','표 4-4 시설')+para('표 4-4 참조'));
    assert.equal(r.report.corrections.length,6);
    for (const expected of ['표 3-1 시설','표 3-1 참조','그림 3-2-1 결과','그림 3-2-1 참조','표 4-1 참조']) assert.ok(r.xml.includes(expected));
    assert.ok(!r.xml.includes('autoNum'));
});
test('a deleted caption referenced under a reassigned number blocks application',async()=>{
    const r=await repair(caption('tbl','표 3-2 결과')+para('표 3-1 참조'));
    assert.equal(r.report.blocked,true);
    assert.deepEqual(r.bytes,r.original);
});

test('caption edits change only the approved body citation',async()=>{
    const r=await repair(caption('tbl','표 3-7 결과')+para('표 3-7 참조')+para('앞의 표 3-7 참조'),[2]);
    assert.equal(r.report.corrections.length,3);
    assert.ok(r.xml.includes('표 3-1 결과') && r.xml.includes('>표 3-7 참조') && r.xml.includes('앞의 표 3-1 참조'));
});
