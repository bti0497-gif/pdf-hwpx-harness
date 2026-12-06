const test=require('node:test'),assert=require('node:assert/strict');
test('side-by-side PDF captions retain their source words and bind once',async()=>{
    const {splitCaptionLine,assignTableCaptions}=await import('../../src/engine/pdfCaptionLines.js');
    const runs=[{text:'<표 1-1> 첫 표',bbox:[20,80,100,95]},{text:'<표 1-2> 둘째 표',bbox:[210,80,292,95]}];
    const line={text:runs.map(r=>r.text).join(' '),bbox:[20,80,292,95],runs};
    const tables=[{id:'a',bbox:[18,105,190,205]},{id:'b',bbox:[202,105,390,205]}];
    const captions=assignTableCaptions(splitCaptionLine(line),tables);
    assert.deepEqual([...captions.values()].map(x=>x.text),runs.map(r=>r.text));
    assert.equal(assignTableCaptions([{...line,runs:[]}],tables).size,1);
});
