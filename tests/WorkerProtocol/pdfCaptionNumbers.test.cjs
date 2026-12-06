const test=require('node:test'),assert=require('node:assert/strict'),{strToU8,strFromU8,zipSync}=require('fflate');
const base='../../src/engine/';
test('reference captions retain the prefix and suffix; an incompatible printed ordinal remains literal',async()=>{
    const {numberPdfCaptions}=await import(base+'pdfCaptionNumbers.js');
    const {indexCandidate}=await import(base+'harnessNative.js');
    const caption=(kind,type,text)=>'<hp:'+kind+' numberingType="'+type+'"><hp:caption><hp:subList><hp:p><hp:run><hp:t>'+text+'</hp:t></hp:run></hp:p></hp:subList></hp:caption></hp:'+kind+'>';
    const labels=['&lt;표 3-1&gt; 제목','&lt;표 3-7&gt; 검토','&lt;그림 3-2-1&gt; 그림'];
    const entries={'Contents/section0.xml':strToU8('<sec>'+labels.map((t,i)=>caption(i===2?'pic':'tbl',i===2?'PICTURE':'TABLE',t)).join('')+'</sec>')};
    const before=strFromU8(entries['Contents/section0.xml']);
    assert.deepEqual(numberPdfCaptions(entries).map(r=>r.reason),['displayUnverified','ordinalMismatch','displayUnverified']);
    assert.deepEqual(numberPdfCaptions(entries,()=>new Set()).map(r=>r.reason),['displayMismatch','ordinalMismatch','displayMismatch']);
    assert.equal(strFromU8(entries['Contents/section0.xml']),before);
    assert.deepEqual(numberPdfCaptions(entries,(_,records)=>new Set(records)).map(r=>r.reason),['automatic','ordinalMismatch','automatic']);
    assert.equal((strFromU8(entries['Contents/section0.xml']).match(/<hp:autoNum /g)||[]).length,2);
    entries['Contents/harness-source.json']=strToU8(JSON.stringify({mode:'reference'}));
    const {items}=await indexCandidate(zipSync(entries));
    assert.deepEqual(items.filter(i=>i.kind==='caption').map(i=>i.text),['<표 3-1> 제목','<표 3-7> 검토','<그림 3-2-1> 그림']);
});

test('a continuation caption records why it does not start another number',async()=>{
    const {numberPdfCaptions}=await import(base+'pdfCaptionNumbers.js');
    const {indexCandidate}=await import(base+'harnessNative.js');
    const section='Contents/section0.xml',entries={[section]:strToU8('<sec><p><run><tbl id="7"><caption><subList>'+
        '<p id="10"><run><t>&lt;표 계속&gt;</t></run></p></subList></caption></tbl></run></p></sec>')};
    const captionNumbers=numberPdfCaptions(entries);
    assert.equal(captionNumbers[0].reason,'continuationWithoutNewNumber');
    entries['Contents/harness-source.json']=strToU8(JSON.stringify({mode:'reference',captionNumbers}));
    const native=await indexCandidate(zipSync(entries));
    assert.equal(native.items.find(i=>i.kind==='caption').literalNumberReason,'continuationWithoutNewNumber');
});
