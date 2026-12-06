import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {createCanvas,loadImage,ImageData} from '@napi-rs/canvas';
const root=dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
export const pixelsPerPoint=2; // 144 dpi on both sides, including native printed PDF.

// A fit can inspect many revisions. Cache lossless page pixels within this run
// only, keyed by the exact source PDF or validated SVG, with a byte budget.
export function visualPageCache(budget=96*1024*1024,disk){
    const entries=new Map();
    let used=0,hits=0,diskHits=0;
    function remember(key,value){
        if(entries.has(key)||value.length>budget)return;
        while(used+value.length>budget){
            const [old,bytes]=entries.entries().next().value;
            used-=bytes.length;entries.delete(old);
        }
        entries.set(key,value);used+=value.length;
    }
    return {
        has:key=>entries.has(key)||!!disk?.has(key),
        get(key){
            const value=entries.get(key);
            if(value){entries.delete(key);entries.set(key,value);hits++;return value;}
            const saved=disk?.get(key);
            if(saved){remember(key,saved);hits++;diskHits++;}
            return saved;
        },
        set(key,value){
            if(entries.has(key))return;
            remember(key,value);disk?.set(key,value);
        },
        get hits(){return hits;},
        get diskHits(){return diskHits;}
    };
}

export async function canvasFromPagePng(bytes){
    const image=await loadImage(bytes),canvas=createCanvas(image.width,image.height);
    canvas.getContext('2d').drawImage(image,0,0);
    return canvas;
}

export function visualSourcePixels(budget=384*1024*1024){
    const pages=new Map();
    let used=0;
    function remember(key,image){
        const size=image.width*image.height*4;
        if(pages.has(key)||used+size>budget)return;
        pages.set(key,image);
        used+=size;
    }
    return {
        has:key=>pages.has(key),
        remaining:()=>budget-used,
        get(key){
            const image=pages.get(key);
            if(!image)return null;
            const canvas=createCanvas(image.width,image.height);
            canvas.getContext('2d').putImageData(image,0,0);
            return canvas;
        },
        remember(key,canvas){
            const {width,height}=canvas,size=width*height*4;
            if(pages.has(key)||used+size>budget)return;
            remember(key,canvas.getContext('2d').getImageData(0,0,width,height));
        },
        rememberPixels(key,width,height,pixels){remember(key,new ImageData(pixels,width,height));}
    };
}

export async function openVisualPdf(bytes,printed=false){
    // PDF.js 5.4 keeps PagesMapper's page count static within the module.
    // A separate cached instance lets source p101 coexist with a 29-page print.
    const moduleUrl=import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
    const {getDocument}=await import(printed?moduleUrl+'?report-print':moduleUrl);
    const task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:false,disableFontFace:true,
        useWorkerFetch:false,enableXfa:false,cMapPacked:true,cMapUrl:join(root,'cmaps')+'/',
        standardFontDataUrl:join(root,'standard_fonts')+'/',wasmUrl:join(root,'wasm')+'/'});
    const doc=await task.promise;
    return {doc,close:()=>task.destroy(),async render(number){
        const p=await doc.getPage(number),vp=p.getViewport({scale:pixelsPerPoint});
        if(vp.width*vp.height>16e6)throw Error('Visual page exceeds pixel budget');
        const canvas=createCanvas(Math.ceil(vp.width),Math.ceil(vp.height));
        try{await p.render({canvas,canvasContext:canvas.getContext('2d'),viewport:vp,background:'white'}).promise;}
        finally{p.cleanup();}
        return canvas;
    }};
}
export function cropBounds(width,height,box){
    const [l,t,r,b]=box.map(v=>v*pixelsPerPoint);
    const x=Math.max(0,Math.floor(l)),y=Math.max(0,Math.floor(t));
    const w=Math.min(width,Math.ceil(r))-x,h=Math.min(height,Math.ceil(b))-y;
    if(!Number.isFinite(w*h)||w<1||h<1||w*h>16e6)return null;
    return {x,y,w,h};
}
export function cropPoints(page,box){
    const bounds=cropBounds(page.width,page.height,box);
    if(!bounds)return null;
    const {x,y,w,h}=bounds;
    const crop=createCanvas(w,h);
    // The regions already share a pixel grid. Copy exactly these pixels without resampling the full page.
    crop.getContext('2d').putImageData(page.getContext('2d').getImageData(x,y,w,h),0,0);
    return crop;
}
export async function cropRegion(getPage,location,anchors=[]){
    if(!location.fragments&&!anchors.length)return cropPoints(await getPage(location.page),location.bbox);
    async function render(fragment){
        const crop=cropPoints(await getPage(fragment.page),fragment.bbox);
        if(!crop||!anchors.length)return crop;
        const [x,y]=fragment.bbox.map(value=>Math.max(0,Math.floor(value*pixelsPerPoint)));
        const ctx=crop.getContext('2d');
        ctx.strokeStyle='#0066cc';
        ctx.lineWidth=2;
        for(const anchor of anchors.filter(item=>item.page===fragment.page)){
            const [left,top,right,bottom]=anchor.bbox.map(value=>value*pixelsPerPoint);
            const l=Math.floor(left)-x-2,t=Math.floor(top)-y-2;
            const r=Math.ceil(right)-x+2,b=Math.ceil(bottom)-y+2;
            if(l>=1&&t>=1&&r<crop.width&&b<crop.height)ctx.strokeRect(l,t,r-l,b-t);
        }
        return crop;
    }
    if(!location.fragments)return render(location);
    const pieces=[];
    try{
        for(const fragment of location.fragments){
            const piece=await render(fragment);
            if(!piece)return null;
            pieces.push(piece);
        }
        const width=Math.max(...pieces.map(p=>p.width)),height=pieces.reduce((h,p)=>h+p.height,0);
        if(!pieces.length||width*height>16e6)return null;
        const sheet=createCanvas(width,height),ctx=sheet.getContext('2d');
        ctx.fillStyle='white';ctx.fillRect(0,0,width,height);
        let y=0;for(const p of pieces){ctx.drawImage(p,0,y);y+=p.height;}
        return sheet;
    }finally{for(const p of pieces)p.width=p.height=1;}
}
function ink(c){
    const {width:w,height:h}=c,rgba=c.getContext('2d').getImageData(0,0,w,h).data;
    let x0=w,y0=h,x1=-1,y1=-1,count=0;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=4*(y*w+x);
        // Ignore paper and pale antialias fringes. Count dark coloured glyphs as ink.
        if(.299*rgba[i]+.587*rgba[i+1]+.114*rgba[i+2]>198)continue;
        count++;x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1);
    }
    return {count,x:x0,y:y0,w:x1-x0+1,h:y1-y0+1};
}
function mask(c,b,w,h){
    const thumbnail=createCanvas(w,h),ctx=thumbnail.getContext('2d');
    ctx.drawImage(c,b.x,b.y,b.w,b.h,0,0,w,h);
    const data=ctx.getImageData(0,0,w,h).data;
    const result=Uint8Array.from({length:w*h},(_,i)=>255-Math.round((data[i*4]+data[i*4+1]+data[i*4+2])/3));
    thumbnail.width=thumbnail.height=1;
    return result;
}
// A one-pixel neighbourhood at normalized glyph height discounts hinting and
// subpixel placement. Local windows retain evidence of a single substituted digit.
function difference(a,b,w,h){
    let worst=0,sum=0,ink=0;
    const step=Math.max(8,Math.round(h*.7));
    for(let x0=0;x0<w;x0+=step){
        let err=0,mass=0;
        for(let y=0;y<h;y++)for(let x=x0;x<Math.min(w,x0+step);x++){
            const i=y*w+x,high=Math.max(a[i],b[i]);if(high<30)continue;
            const other=a[i]>b[i]?b:a;
            const neighbor=Math.max(other[i],x?other[i-1]:0,x+1<w?other[i+1]:0,y?other[i-w]:0,y+1<h?other[i+w]:0);
            err+=Math.max(0,high-neighbor);mass+=high;
        }
        if(mass>255*4)worst=Math.max(worst,err/mass);
        sum+=err;ink+=mass;
    }
    return {worst:worst,average:sum/Math.max(1,ink)};
}
export function compareRegions(original,candidate,{text=false,displaced=false,intersects=false,ocr=false}={}){
    const a=ink(original),b=ink(candidate);
    if(a.count>=8&&b.count<4)return {kind:'missing'};
    if(b.count>=8&&a.count<4)return {kind:'extraOrDuplicate'};
    if(a.count<8||b.count<8)return {kind:'insufficientInk'};
    const w=Math.min(512,Math.max(16,a.w)),h=Math.min(128,Math.max(12,a.h));
    const {worst,average}=difference(mask(original,a,w,h),mask(candidate,b,w,h),w,h);
    const density=(b.count/(b.w*b.h))/(a.count/(a.w*a.h)),height=b.h/a.h;
    const metrics={density:+density.toFixed(3),height:+height.toFixed(3),localError:+worst.toFixed(3),meanError:+average.toFixed(3)};
    // At 144 dpi the synthetic 18 -> 18.2 pt control stays below these limits,
    // while Helvetica Bold adds ~31% ink density. A local 2 -> 7 substitution
    // must survive alignment even when its line-wide mean is small.
    // A geometric crossing without changed ink is not a visual collision.
    let kind='similar';
    if(intersects&&(average>.015||Math.abs(height-1)>.08||Math.abs(density-1)>.1))kind='overlap';
    else if(text&&(density>1.28||density<.72||height>1.36||height<.74)&&!ocr)kind='weightOrSize';
    else if(worst>(ocr ? .12 : .17)||average>.10)kind=text?'differentText':'appearanceDifference';
    else if(displaced)kind='positionOnly';
    return {kind,metrics};
}
