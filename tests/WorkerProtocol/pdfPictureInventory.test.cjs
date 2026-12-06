const test=require('node:test'),assert=require('node:assert/strict');
test('vertically tiled pictures retain every source tile and a clipped lower edge',async()=>{
    const {pdfPictureInventory,tiledFigureBands}=await import('../../src/engine/pdfPictureInventory.js');
    const image=(id,kind,x,y,height,physicalHeight=height)=>({id,kind,bbox:[x,y,x+120,y+height],
        transform:[120,0,0,-physicalHeight,x,y+physicalHeight],pixelWidth:1000,operator:Math.round(y*10)});
    const tiles=Array.from({length:30},(_,index)=>image(`tile${index}`,'text-raster',110,150+index*2,2));
    const photo=image('photo','figure',110,305,76);
    const clipped=image('clip','text-raster',110,381,1.5,3);
    const line=image('line','text-raster',110,420,2);
    const groups=tiledFigureBands([...tiles,photo,clipped,line]);
    assert.deepEqual(groups.map(group=>[group.id,group.tileParts.length]),[['tile0',30],['photo',2]]);
    const inventory=pdfPictureInventory({heightPt:800,tables:[],images:[...tiles,photo,clipped,line]},{rows:[]});
    assert.deepEqual(inventory.map(item=>[item.key,item.data.imageKind,item.data.parts.length]),
        [['tile0','figure',30],['photo','figure',2],['line','text-raster',1]]);
});
test('keeps source attribution for text strips, running decorations and rectangular picture tiles',async()=>{
    const {pdfPictureInventory}=await import('../../src/engine/pdfPictureInventory.js');
    const tile=(id,x,y)=>({id,bbox:[x,y,x+40,y+50],transform:[40,0,0,-50,x,y+50],kind:'figure'});
    const images=[tile('a',20,100),tile('b',60,100),tile('c',105,100),tile('d',20,1),tile('e',60,1),tile('f',40,200)];
    const groups=pdfPictureInventory({heightPt:800,tables:[],images},{rows:[{text:'자료',bbox:images[5].bbox,sourceImageIds:['f']}]});
    assert.deepEqual(groups.map(g=>[g.kind,g.data.parts.map(p=>p.id)]),[
        ['textRegion',['f']],['picture',['a','b']],['picture',['c']],['decoration',['d','e']]]);
    assert.equal(groups.flatMap(g=>g.data.parts).length,images.length);
});
test('first-tab inventory groups text strips before OCR and leaves a lone icon independent',async()=>{
    const {pdfPictureInventory}=await import('../../src/engine/pdfPictureInventory.js');
    const strip=(id,x,w)=>({id,kind:'text-raster',transform:[w,0,0,-12,x,160],bbox:[x,148,x+w,160]});
    const page={heightPt:800,tables:[],images:[strip('a',50,42),strip('b',94,45),strip('icon',235,10)]};
    const items=pdfPictureInventory(page);
    assert.deepEqual(items.map(i=>[i.kind,i.data.parts.length]),[['textRegion',2],['picture',1]]);
    assert.equal(items[0].data.recognition,'pending');
});
test('continuous header fills form one decoration with every source rectangle',async()=>{
    const {pdfInventory}=await import('../../src/engine/harnessPdfInventory.js');
    const fills=[{bbox:[20,32,25,35],color:'#101010'},{bbox:[25,32,30,35],color:'#202020'}];
    const page={number:1,heightPt:800,widthPt:600,images:[],lines:[],tables:[],decorationFills:fills};
    const result=pdfInventory({pages:[page],source:{sha256:'fixture'}});
    assert.deepEqual(result.items.map(i=>i.kind),['decoration']);
    assert.deepEqual(result.items[0].source.fragments.map(f=>f.bbox),fills.map(f=>f.bbox));
    assert.equal(result.decorations[0].unassigned,0);
});
