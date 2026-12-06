const test=require('node:test');
const assert=require('node:assert/strict');
const engine='../../src/engine/';

test('source-bound image transcription changes raster credit and keeps the external text and token audits separate',async()=>{
    const {auditRegionText}=await import(engine+'harnessRegionText.js');
    const rasterBox=[20,20,180,35], bodyBox=[20,60,180,75];
    const raw=[{page:1,texts:[{text:'Existing 12 kW',bbox:bodyBox},{text:'Image overlay',bbox:rasterBox}]}];
    const source={id:'source-raster',kind:'textRegion',source:{page:1,bbox:rasterBox},parts:[{id:'strip'}],ocrBox:rasterBox};
    const reading={...source,id:'ocr-raster',readingOrigin:{kind:'ocr'},text:'Recovered 7 kW'};
    const outer={kind:'paragraph',page:1,text:'Existing 12 kW',
        hint:{page:1,bbox:bodyBox},address:{section:'s',offset:1}};
    const inner={...outer,text:reading.text,hint:{page:1,bbox:rasterBox},address:{section:'s',offset:2}};
    const base=auditRegionText(raw,[source],[reading],[outer]).pages[0];
    const score=auditRegionText(raw,[source],[reading],[outer,inner]).pages[0];
    assert.deepEqual(score.characters,base.characters);
    assert.deepEqual(score.tokens,base.tokens);
    assert.equal(base.regions[0].quality,0);
    assert.equal(score.regions[0].quality,1);
    assert.deepEqual(score.regions[0].numbers,{
        expected:['7 kW'],actual:['7 kW'],corroborated:[],matched:0,reviewRequired:true
    });
    const visual=[{renderer:'RHWP 0.8.7',findings:[{id:reading.id,metrics:{witness:{text:reading.text,confidence:92}}}],information:[]}];
    const strong=auditRegionText(raw,[source],[reading],[outer,inner],visual).pages[0].regions[0];
    assert.deepEqual(strong.numbers.corroborated,['7 kW']);
    assert.equal(strong.numbers.matched,1);
    const spaced=[{...visual[0],findings:[{id:reading.id,metrics:{witness:{text:'Recovered 7kW',confidence:92}}}]}];
    const numericFormat=auditRegionText(raw,[source],[reading],[outer,inner],spaced).pages[0].regions[0];
    assert.equal(numericFormat.numbers.matched,1);
    assert.deepEqual(numericFormat.numbers.corroborated,['7kW']);
    assert.equal(numericFormat.numbers.reviewRequired,true);
    const altered=auditRegionText(raw,[source],[reading],[outer,{...inner,text:'Changed 8 kW'}],visual).pages[0];
    assert.deepEqual(altered.characters,base.characters);
    assert.ok(altered.regions[0].quality<1);
    assert.equal(altered.regions[0].numbers.matched,0);
    const duplicate=auditRegionText(raw,[source],[reading],[outer,inner,{...inner,hint:{page:1,bbox:bodyBox}}]).pages[0];
    assert.equal(duplicate.tokens.extra['7 kW'],1);
    assert.ok(duplicate.characters.extra.R);
});

test('verified cell and paragraph links isolate just the raster transcription and its quantities', async()=>{
    const {auditRegionText}=await import(engine+'harnessRegionText.js');
    const cellBox=[20,50,180,80],rasterBox=[50,60,178,75];
    const raw=[{page:1,texts:[{text:'·',bbox:[23,65,28,70]}]}];
    const source={id:'source-raster',kind:'textRegion',source:{page:1,bbox:rasterBox},parts:[{id:'strip'}]};
    const cell={id:'source-cell',kind:'cell',source:{page:1,bbox:cellBox}};
    const reading={...source,id:'ocr-raster',readingOrigin:{kind:'ocr'},text:'Recovered 7 kW'};
    const nativeCell={key:'native-cell',kind:'cell',page:1,address:{section:'s',offset:1}};
    const paragraph={kind:'paragraph',page:1,text:'· Recovered 7 kW',container:'native-cell',
        hint:{page:1,bbox:cellBox},address:{section:'s',offset:2}};
    const links=[{id:reading.id,address:paragraph.address,status:'linked'},{id:cell.id,address:nativeCell.address,status:'linked'}];
    const audit=(p,verified=links)=>auditRegionText(raw,[source,cell],[reading],[nativeCell,p],[],verified).pages[0];
    const bound=audit(paragraph);
    assert.deepEqual(bound.characters.extra,{});
    assert.deepEqual(bound.characters.missing,{});
    assert.deepEqual(bound.tokens.extra,{});
    assert.deepEqual(bound.regions[0].numbers.actual,['7 kW']);
    assert.equal(audit(paragraph,links.slice(0,1)).tokens.extra['7 kW'],1);
    assert.equal(audit({...paragraph,container:'other-cell'}).tokens.extra['7 kW'],1);
    assert.equal(audit({...paragraph,text:'· Recovered 7 kW Recovered 7 kW'}).tokens.extra['7 kW'],2);
});

test('quantity receipts require rendered positions and retain true differences',async()=>{
    const {auditRegionText}=await import(engine+'harnessRegionText.js');
    const item={id:'body',kind:'paragraph',source:{page:8,bbox:[20,60,180,75]},text:'5.1 개요 3,000 A 및 1년'};
    const address={section:'Contents/section0.xml',offset:20,paragraph:0};
    const location={id:item.id,status:'located',output:{page:2,bbox:[20,61,181,76]}};
    const report={renderer:'RHWP 0.8.7',locations:[location],findings:[],information:[]};
    function verify(text,locationStatus){
        return auditRegionText([{page:8,texts:[{text:item.text,bbox:item.source.bbox}]}],
            [item],[],[{kind:'paragraph',page:8,text,address}], [{...report,locations:[{...location,status:locationStatus}]}],
            [{id:item.id,address,status:'linked'}]).pages[0].quantityPositions[0];
    }
    const equal=verify('5.1개요 3,000A 및 1 년','located');
    assert.deepEqual(equal.expected,['5.1','3,000A','1년']);
    assert.deepEqual(equal.quantities.missing,{});
    assert.deepEqual(equal.quantities.extra,{});
    assert.deepEqual(equal.output,location.output);
    assert.deepEqual(equal.addresses,[address]);
    const changed=verify('5.1 개요 3,001 A 및 1년','located');
    assert.deepEqual(changed.quantities.missing,{'3,000A':1});
    assert.deepEqual(changed.quantities.extra,{'3,001A':1});
    assert.equal(verify(item.text,'duplicate').status,'unconfirmed');
});

test('independent text keeps separate repetitions and joins units only on the same painted row',async()=>{
    const {collapsePdfOverprints,physicalTextRuns,locatedQuantityMatches}=await import(engine+'harnessDirect.js');
    const span=(text,x,y,w)=>({text,baseline:y+9,bbox:[x,y,x+w,y+10]});
    const rows=[span('2021',50,45,20),span('년도',70,45,15),span('2021',51,46,20),span('년도',71,46,15),
        span('3,000',70,200,21),span('A',92,200,5),span('3,000',70,200,21),span('3,000',70,224,21),span('A',155,224,5)];
    const evidence=collapsePdfOverprints(rows,box=>box[3]<70);
    assert.equal(evidence.overprints.filter(item=>item.kind==='header-shadow').length,2);
    assert.equal(evidence.overprints.filter(item=>item.kind==='same-position').length,1);
    assert.deepEqual(physicalTextRuns(evidence.texts).map(row=>row.text),['2021년도','3,000 A','3,000','A']);
    assert.deepEqual([...locatedQuantityMatches('IEEE-519 기준, 그림 5-2-4, 온도 −2℃')].map(m=>m[0]),['519','5','2','4','−2℃']);
    const percent=[span('8',70,251,5),span('%',81,251,6)];
    assert.deepEqual(physicalTextRuns(percent,()=> 'same cell').map(row=>row.text),['8 %']);
    assert.deepEqual(physicalTextRuns(percent,box=>box[0]<80?'left':'right').map(row=>row.text),['8','%']);
});
