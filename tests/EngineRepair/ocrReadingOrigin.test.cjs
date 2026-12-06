const test=require('node:test'),assert=require('node:assert/strict');
test('OCR 수치와 남긴 문자 그림을 각각의 원본 위치에 결부한다',async()=>{
    const {pdfInventory}=await import('../../src/engine/harnessPdfInventory.js');
    const boxes=[[40,180,160,194],[40,220,160,234]],text='유량 15.2 ㎥/일';
    const images=boxes.map((bbox,i)=>({id:'image'+i,bbox,kind:'text-raster',transform:[120,0,0,-14,bbox[0],bbox[3]]}));
    images.push({id:'rule',bbox:[40,280,180,281],kind:'text-raster',transform:[140,0,0,-1,40,281]});
    const page={number:1,widthPt:595,heightPt:842,lines:[],images,tables:[]};
    const pdf={pages:[page],source:{sha256:'fixture'}};
    const recovered={pages:[{...page,ocr:{mergedLines:[{text,bbox:boxes[0],size:12,baseline:192}]}}]};
    const result=pdfInventory(pdf,[1],recovered,{pages:[{page:1,rows:[{text,bbox:boxes[0],sourceImageIds:['image0']}],
        reviewItems:[{reasons:['unread'],bbox:boxes[1],sourceImageIds:['image1']}]}]});
    assert.deepEqual(result.items.find(i=>i.kind==='paragraph').readingOrigin,{kind:'ocr',requiresConfirmation:true,imageIds:['image0']});
    assert.equal(result.items.find(i=>i.sourceImage==='image1').readingOrigin.kind,'retained-raster');
    assert.equal(result.items.find(i=>i.sourceImage==='rule').readingOrigin,undefined);
});
