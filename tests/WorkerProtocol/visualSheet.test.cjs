const test=require('node:test');
const assert=require('node:assert/strict');
const {createCanvas}=require('@napi-rs/canvas');
const {Resvg}=require('@resvg/resvg-js');
const {zipSync,strToU8}=require('fflate');

test('first-line ink uses adjacent dark rows on the 144 dpi page grid',async()=>{
    const {firstLineInkTop}=await import('../../src/worker/node-body-boundary-ink.mjs');
    const page=createCanvas(200,150),ctx=page.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,200,150);
    ctx.fillStyle='black';ctx.fillRect(23,42,1,1);ctx.fillRect(22,44,30,1);
    ctx.fillRect(22,49,30,8);ctx.fillRect(22,80,30,8);
    assert.equal(firstLineInkTop(page,[10,24,72,35]),24.5);
    assert.equal(firstLineInkTop(page,[10,21,72,22]),null);
});

test('a render sheet preserves page pixels and keeps local clip identifiers separate',async()=>{
    const {renderVisualSheet}=await import('../../src/worker/node-visual-layout.mjs');
    const bitmap=createCanvas(4,4);
    const context=bitmap.getContext('2d');
    context.fillStyle='#004488';
    context.fillRect(0,0,4,4);
    const png=bitmap.toBuffer('image/png').toString('base64');
    const frames=[{w:72,h:48,left:1},{w:61,h:39,left:17}].map(({w,h,left})=>({w,h,svg:
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
        <defs><clipPath id="viewport"><rect x="${left}" y="4" width="25" height="12"/></clipPath></defs>
        <g clip-path="url(#viewport)"><image href="data:image/png;base64,${png}" width="80" height="80"/></g>
        <rect x="7" y="20" width="4" height="29" fill="#bb0033" />
        <text x="12" y="32" font-family="Arial" font-size="8">Report 5</text></svg>`}));
    const canvases=await renderVisualSheet(frames);
    for(const [index,{w,h,svg}] of frames.entries()){
        const expected=new Resvg(svg,{background:'white'}).render();
        const actual=canvases[index].getContext('2d').getImageData(0,0,w,h).data;
        assert.deepEqual(Buffer.from(actual),Buffer.from(expected.pixels));
        canvases[index].width=canvases[index].height=1;
    }
});

test('cold layout prefetches rendered pages without saved SVGs and returns the requested page',async()=>{
    const {visualLayout}=await import('../../src/worker/node-visual-layout.mjs');
    const bitmap=createCanvas(1,1).toBuffer('image/png').toString('base64');
    const doc={
        pageCount:()=>23,
        getPageInfo:()=>JSON.stringify({width:40,height:32}),
        getPageTextLayout:()=>JSON.stringify({runs:[]}),
        getPageControlLayout:()=>JSON.stringify({controls:[]}),
        renderPageSvg:page=>`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="32" viewBox="0 0 40 32">
          ${[5,11,17].includes(page)?'':`<image href="data:image/png;base64,${bitmap}" width="1" height="1"/>`}
          <rect x="2" y="2" width="30" height="24" fill="rgb(${page+30},60,120)"/>
        </svg>`
    };
    const bytes=zipSync({'Contents/section0.xml':strToU8('<section/>')});
    const rendered=[];
    const layout=visualLayout(doc,bytes,{items:[]},undefined,{onPageRendered:page=>rendered.push(page)});
    try{
        for(const page of [1,13,3,6,23,8]){
            const canvas=await layout.render(page);
            const pixel=canvas.getContext('2d').getImageData(8,8,1,1).data;
            assert.deepEqual([...pixel],[page+29,60,120,255]);
            canvas.width=canvas.height=1;
        }
        assert.equal(layout.stats().svgCacheHits,0);
        const workers=Math.max(1,Math.min(6,Number.parseInt(process.env.UV_THREADPOOL_SIZE,10)||4));
        assert.ok(layout.stats().prefetchedSheets>=Math.min(workers-1,3));
        assert.ok(rendered.includes(1));
        assert.ok(rendered.includes(13));
    }finally{await layout.clear();}
});

test('concurrent source prefetch transfers the same 144 dpi pixels as direct comparison',async()=>{
    const {PDFDocument,rgb}=require('pdf-lib');
    const {createHash}=require('node:crypto');
    const {openVisualPdf,visualSourcePixels}=await import('../../src/worker/node-visual-regions.mjs');
    const {prefetchVisualSource}=await import('../../src/worker/node-source-visual-prefetch.mjs');
    const doc=await PDFDocument.create();
    const page=doc.addPage([45,60]);
    page.drawText('Figure 1',{x:2,y:41,size:8});
    page.drawRectangle({x:3,y:12,width:30,height:12,color:rgb(0,.4,.8)});
    const bytes=await doc.save(),sourceSha256=createHash('sha256').update(bytes).digest('hex');
    const cache=visualSourcePixels();
    const key=`pdf:${sourceSha256}:1`,pdf=await openVisualPdf(bytes);
    const stop=prefetchVisualSource(bytes,{pdf:{pages:[{number:1,widthPt:45,heightPt:60}]}},{pages:[1],sourceSha256},cache);
    const source=await pdf.render(1);
    try{
        const limit=Date.now()+10000;
        while(!cache.has(key)&&Date.now()<limit)await new Promise(resolve=>setTimeout(resolve,25));
        const cached=cache.get(key);
        assert.ok(cached);
        const pixels=canvas=>canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
        assert.deepEqual(pixels(cached),pixels(source));
        cached.width=cached.height=1;
    }finally{source.width=source.height=1;await stop?.();await pdf.close();}
});
