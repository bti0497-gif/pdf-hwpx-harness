const test=require('node:test'),assert=require('node:assert/strict');
const base='../../src/engine/';
test('a sparse plot with a matching figure caption owns its ticks in the source inventory',async()=>{
    const {pdfContentRegions}=await import(base+'pdfReferenceLayout.js');
    const {pdfInventory}=await import(base+'harnessPdfInventory.js');
    const table={id:'plot',bbox:[20,100,160,180],rows:12,columns:10,rowHeights:Array(12).fill(6),
        cells:Array.from({length:120},()=>({text:''}))};
    const page={number:1,widthPt:420,heightPt:600,tables:[table],images:[],
        lines:[{text:'20',bbox:[24,120,34,130]},{text:'<그림 1-1> 분포',bbox:[35,186,120,201]}]};
    assert.equal(pdfContentRegions(page).tables.length,0);
    assert.deepEqual(pdfContentRegions(page,[]).tables,[table]);
    const {items}=pdfInventory({source:{sha256:'sample'},pages:[page]});
    assert.equal(items.filter(i=>i.kind==='table'||i.kind==='cell').length,0);
    assert.deepEqual(items.find(i=>i.kind==='graph').labels,[page.lines[0]]);
    assert.ok(!items.some(i=>i.kind==='paragraph'&&i.text==='20'));
});
test('a multi-column baseline cannot claim the same cell digit twice',async()=>{
    const {pdfInventory}=await import(base+'harnessPdfInventory.js');
    const cells=['1','2'].map((text,column)=>({text,column,row:0,rowSpan:1,colSpan:1,
        bbox:[20+80*column,100,100+80*column,125]}));
    const a={text:'1',bbox:[30,104,37,116]},b={text:'2',bbox:[111,104,119,116]};
    const page={number:1,widthPt:400,heightPt:600,images:[],
        tables:[{id:'t',cells,rows:1,columns:2,bbox:[20,100,180,125]}],
        lines:[{text:'11 2',runs:[a,{...a,bbox:[39,104,46,116]},b],bbox:[30,104,119,116]}]};
    assert.ok(pdfInventory({source:{sha256:'fixture'},pages:[page]}).items.some(i=>i.text==='11 2'));
});

test('an exact baseline spanning cells is observed through the cell text once',async()=>{
    const {pdfInventory}=await import(base+'harnessPdfInventory.js');
    const left={text:'12.0',bbox:[60,104,98,116],baseline:114};
    const right={text:'kW',bbox:[101,104,119,116],baseline:114};
    const cells=[left,right].map((line,column)=>({text:line.text,column,row:0,rowSpan:1,colSpan:1,
        bbox:[20+80*column,100,100+80*column,125],lines:[line]}));
    const page={number:1,widthPt:400,heightPt:600,images:[],tables:[{id:'t',cells,rows:1,columns:2,bbox:[20,100,180,125]}],
        lines:[{text:'12.0 kW',bbox:[60,104,119,116],baseline:114,runs:[{text:'12.0 kW',bbox:[60,104,119,116]}]}]};
    const inventory=()=>pdfInventory({source:{sha256:'fixture'},pages:[page]});
    assert.ok(!inventory().items.some(item=>item.text==='12.0 kW'));
    assert.equal(inventory().items.filter(item=>item.kind==='cell').length,2);
    cells[1].lines[0]={...right,baseline:112};
    assert.ok(inventory().items.some(item=>item.text==='12.0 kW'));
});

test('a bracketed reference followed by a particle stays in body text',async()=>{
    const {paragraphRole}=await import(base+'paragraphRole.js');
    const {assignTableCaptions}=await import(base+'pdfCaptionLines.js');
    const reference={text:'〈표 2-1>에 처리량을 나타내었다.',bbox:[20,145,180,156]};
    const title={text:'〈표 2-1> 에너지 사용량',bbox:[20,130,180,142]};
    assert.equal(paragraphRole(reference.text),'body');
    assert.equal(paragraphRole(title.text),'tableCaption');
    const table={id:'t',bbox:[20,160,180,200]};
    assert.equal(assignTableCaptions([title,reference],[table]).get(table.id),title);
});
