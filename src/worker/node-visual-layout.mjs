import {createHash} from 'node:crypto';
import {createCanvas,GlobalFonts,loadImage,ImageData} from '@napi-rs/canvas';
import {renderAsync} from '@resvg/resvg-js';
import {readHwpxPackage} from '../engine/hwpxPackage.js';
import {pageEditRegions,pageStyleCatalog} from './node-page-edit-regions.mjs';
import {objectRegionLookup} from './node-harness-location.mjs';
import {stripEmbeddedPreviewFontFaces,resolvePreviewFonts} from './node-preview-fonts.mjs';
import {alignPreviewFurniture} from './node-preview-furniture.mjs';
import {correctPreviewBackground} from './node-preview-background.mjs';
import {validateNativePreviewSvg} from './node-preview-safety.mjs';
import {pixelsPerPoint,canvasFromPagePng} from './node-visual-regions.mjs';
import {nativeTableCaptionCell} from './node-caption-display.mjs';
import {createFontScopedRenderer} from './node-render-font-scope.mjs';

export const union=boxes=>[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
    Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
const addr=a=>a.section+':'+a.offset;
const regionBox=(r,info)=>[r.left*info.width*.75,r.top*info.height*.75,r.right*info.width*.75,r.bottom*info.height*.75];

// RHWP offsets refer to the native string. Refuse incomplete glyph coverage.
export function rangeBounds(text,runs,range){
    const chars=Array.from(text),indices=chars.flatMap((s,i)=>/\s/u.test(s)?[]:[i]).slice(...range);
    if(!indices.length)return [];
    const covered=new Set(),parts=[];
    for(const run of runs){
        const glyphs=Array.from(run.text);
        if(chars.slice(run.start,run.start+glyphs.length).join('')!==run.text)continue;
        const selected=indices.filter(i=>i>=run.start&&i<run.start+glyphs.length);
        if(!selected.length)continue;
        const start=selected[0]-run.start,end=selected.at(-1)-run.start+1;
        let box=run.box;
        if(start||end!==glyphs.length){
            if(!Number.isFinite(run.charX?.[start])||!Number.isFinite(run.charX?.[end]))continue;
            box=[box[0]+run.charX[start],box[1],box[0]+run.charX[end],box[3]];
        }
        selected.forEach(i=>covered.add(i));parts.push({...run,box});
    }
    return covered.size===indices.length?parts:[];
}

export function visualLayout(doc,bytes,index,signal,{svgCacheBytes=0,pageCache,onPageRendered,singlePageSheets=false,prefetch=true,bodyOnly=false,textRepairReuse,cacheTextPages=false}={}){
    const entries=readHwpxPackage(bytes),catalog=pageStyleCatalog(entries),infos=[],positions=new Map();
    const children=Map.groupBy(index.items,i=>i.parent);
    const nativeByAddress=new Map(index.items.map(i=>[addr(i.address),i]));
    const nativeByKey=new Map(index.items.map(i=>[i.key,i]));
    const captionRuns=new Map();
    const rasterize=singlePageSheets?createFontScopedRenderer():renderAsync;
    if(doc.pageCount()>1000)throw Error('Visual page limit');
    const objects=objectRegionLookup(doc,entries),sectionCache=new Map(),svgCache=new Map();
    const pending=new Map(),prepared=new Map(),inFlight=new Set(),prefetchSkipped=new Set();
    const inspectedObjectSections=new Set();
    // Stay within the process's native worker pool and cap queued canvases.
    const sheetConcurrency=Math.max(1,Math.min(6,Number.parseInt(process.env.UV_THREADPOOL_SIZE,10)||4));
    const outputKeys=new Map();
    let cachedBytes=0,svgCacheHits=0,sheets=0,sheetPages=0,prefetchedSheets=0,renderingStarted=false,deferredFrame,evidenceFrame;
    function layoutSvg(page,info,cache){
        // Only text positions are inspected here; omit bitmap payloads from the XML index.
        try{
            const raw=textRepairReuse?.rawSvg(doc,page)??doc.renderPageSvg(page);
            const cost=raw.length*2;
            if(cache&&cachedBytes+cost<=svgCacheBytes){svgCache.set(page+1,raw);cachedBytes+=cost;}
            const text=stripEmbeddedPreviewFontFaces(raw).replace(/data:image\/[\w+-]+;base64,[A-Za-z0-9+/=]+/g,'');
            return alignPreviewFurniture(text,entries,info).svg;
        }catch{return null; /* Body addresses can still be inspected. */}
    }
    function readPositions(page,info,svg,objectsOnly=false){
        for(const row of pageEditRegions(doc,entries,page,info,catalog,svg,sectionCache,true)){
            if(objectsOnly&&row.kind!=='object')continue;
            const key=row.section+':'+row.paragraphIndex;
            if(!positions.has(key))positions.set(key,[]);
            positions.get(key).push({page:page+1,box:union(row.regions.map(r=>regionBox(r,info))),target:row.liveTarget,
                renderedText:row.runs?.map(r=>r.text).join(''),
                label:row.renderedLabel&&{text:row.renderedLabel.text,box:[row.renderedLabel.x*.75,row.renderedLabel.y*.75,
                    (row.renderedLabel.x+row.renderedLabel.w)*.75,(row.renderedLabel.y+row.renderedLabel.h)*.75]},
                cellBox:row.container&&regionBox(row.container,info),text:row.text,runs:(row.runs||[]).map(r=>({page:page+1,text:r.text,start:r.charStart,
                    box:[r.x*.75,r.y*.75,(r.x+r.w)*.75,(r.y+r.h)*.75],charX:r.charX?.map(x=>x*.75),target:row.liveTarget})),fragment:row.fragmentLength!=null});
        }
    }
    for(let page=0;page<doc.pageCount();page++){
        signal?.throwIfAborted();
        const info=JSON.parse(doc.getPageInfo(page));infos.push(info);
        readPositions(page,info,bodyOnly?null:layoutSvg(page,info,true));
    }
    function readObjectText(section){
        if(inspectedObjectSections.has(section))return;
        inspectedObjectSections.add(section);
        for(const [page,info] of infos.entries()){
            signal?.throwIfAborted();
            if(section===`Contents/section${info.sectionIndex}.xml`)readPositions(page,info,layoutSvg(page,info,false),true);
        }
    }
    function regions(address,range){
        const i=nativeByAddress.get(addr(address));if(!i)return [];
        if(['cell','table','picture'].includes(i.kind))return objects(address.section,address.offset,i.kind)
            .map(r=>({page:r.page,box:regionBox(r,infos[r.page-1]),target:{sectionIndex:r.object.section,paragraphIndex:r.object.para,cellPath:r.object.cellPath}}));
        if(i.kind==='caption')return (children.get(i.key)||[]).flatMap(child=>regions(child.address));
        if(address.paragraph!=null){
            const key=address.section+':'+address.paragraph;
            if(bodyOnly&&!positions.has(key)&&(i.textBox||nativeByKey.get(i.container)?.kind==='caption'))readObjectText(address.section);
            const rows=positions.get(key)||[];
            if(!range&&!rows.length&&i.container){
                const caption=nativeByKey.get(i.container);
                if(caption?.kind==='caption')return captionRegions(i,caption);
            }
            return range?rangeBounds(i.text,rows.flatMap(r=>r.runs||[]),range):rows;
        }
        return [];
    }
    function captionRegions(item,caption){
        const owner=nativeByKey.get(caption.parent);
        if(!owner||!['table','picture'].includes(owner.kind))return [];
        const siblings=(children.get(caption.key)??[]).filter(row=>row.address.paragraph!=null);
        const ordinal=siblings.indexOf(item),compact=text=>text.normalize('NFC').replace(/\s/gu,'');
        if(ordinal<0||!compact(item.text))return [];
        return objects(owner.address.section,owner.address.offset,owner.kind).flatMap(({object,page})=>{
            if(object.cellPath.length)return [];
            if(!captionRuns.has(page)){
                const layout=doc.getPageTextLayout(page-1);
                captionRuns.set(page,layout.length<=8*1024*1024?JSON.parse(layout).runs:[]);
            }
            const runs=captionRuns.get(page).filter(run=>{
                const path=run.cellPath;
                const captionPath=path?.length===1&&path[0].cellIndex===nativeTableCaptionCell&&
                    path[0].controlIndex===object.control&&path[0].cellParaIndex===ordinal;
                return run.secIdx===object.section&&run.parentParaIdx===object.para&&run.controlIdx===object.control&&
                    run.paraIdx===ordinal&&captionPath&&[run.x,run.y,run.w,run.h].every(Number.isFinite)&&run.w>0&&run.h>0;
            });
            if(!runs.length||compact(runs.map(run=>run.text).join(''))!==compact(item.text))return [];
            return [{page,box:union(runs.map(run=>[run.x*.75,run.y*.75,(run.x+run.w)*.75,(run.y+run.h)*.75]))}];
        });
    }
    function furniture(address,page,decoration){
        const area=nativeByAddress.get(addr(address)),info=infos[page-1];
        if(!area||!['header','footer'].includes(area.kind))return null;
        const target=JSON.parse(doc.getHeaderFooterEditTarget(page-1,area.kind==='header'));
        if(!target.ok||address.section!=='Contents/section'+target.sectionIndex+'.xml'||
           (area.side||'BOTH')!==['BOTH','EVEN','ODD'][target.applyTo])return null;
        if(decoration){
            const controls=JSON.parse(doc.getPageControlLayout(page-1)).controls.filter(c=>c.headerFooter?.kind===area.kind&&
                c.secIdx===target.sectionIndex&&c.w>0&&c.h>0);
            if(controls.length)return union(controls.map(c=>[c.x*.75,c.y*.75,(c.x+c.w)*.75,(c.y+c.h)*.75]));
        }
        const texts=(children.get(area.key)||[]).flatMap(c=>regions(c.address)).filter(r=>r.page===page);
        if(!decoration&&texts.length)return union(texts.map(r=>r.box));
        const band=info[area.kind+'Area'];
        return band&&[band.x*.75,band.y*.75,(band.x+band.width)*.75,(band.y+band.height)*.75];
    }
    function activeFurniture(page,kind){
        const target=JSON.parse(doc.getHeaderFooterEditTarget(page-1,kind==='header'));
        if(!target.ok)return null;
        const section='Contents/section'+target.sectionIndex+'.xml',side=['BOTH','EVEN','ODD'][target.applyTo];
        const detail=JSON.parse(doc.getHeaderFooter(target.sectionIndex,kind==='header',target.applyTo));
        const candidates=index.items.filter(i=>i.kind===kind&&i.side===side&&i.address.section===section);
        const roots=index.items.filter(i=>i.address.section===section&&i.address.paragraph!=null&&!i.parent);
        const matching=candidates.filter(i=>i.parent===roots[detail.paraIndex]?.key);
        return matching.length===1?matching[0]:candidates.length===1?candidates[0]:null;
    }
    function furnitureLine(area,page,item){
        const childrenOfArea=(children.get(area.key)||[]).filter(i=>i.address.paragraph!=null);
        const matching=childrenOfArea.filter(i=>item.field?(children.get(i.key)||[]).some(c=>c.kind==='pageNumber'):
            i.text.replace(/\s/gu,'')===item.text.replace(/\s/gu,''));
        const line=matching.length===1?matching[0]:childrenOfArea.length===1?childrenOfArea[0]:null;
        if(!line)return null;
        const hits=regions(line.address).filter(h=>h.page===page);
        if(hits.length)return {box:union(hits.map(h=>h.box)),native:line};
        const para=childrenOfArea.indexOf(line),isHeader=area.kind==='header',side=['BOTH','EVEN','ODD'].indexOf(area.side);
        const rects=JSON.parse(doc.getSelectionRectsInHeaderFooter(infos[page-1].sectionIndex,isHeader,side,page-1,para,0,para,
            Array.from(line.text).length+(item.field?1:0))).filter(r=>r.width>0&&r.height>0&&r.pageIndex===page-1);
        if(rects.length)return {box:union(rects.map(r=>[r.x*.75,r.y*.75,(r.x+r.width)*.75,(r.y+r.height)*.75])),native:line};
        return null;
    }
    function takeSvg(number){
        const cached=svgCache.get(number);
        if(cached){svgCache.delete(number);svgCacheHits++;}
        return cached;
    }
    function peekFrame(number){
        if(deferredFrame?.number===number)return deferredFrame;
        if(evidenceFrame?.number===number)return evidenceFrame;
        const frame=visualFrame(doc,entries,number,svgCache.get(number),textRepairReuse,cacheTextPages);
        outputKeys.set(number,frame.key);
        return frame;
    }
    function useFrame(frame){
        takeSvg(frame.number);
        if(deferredFrame?.number===frame.number)deferredFrame=undefined;
        if(evidenceFrame?.number===frame.number)evidenceFrame=undefined;
        return frame;
    }
    function prepareBatch(first) {
        const batch=[first];
        let width=first.w,height=first.h,size=first.svg.length;
        const end=Math.min(first.number+6,infos.length+1);
        for(let next=first.number+1;next<end&&!prepared.has(next)&&!pending.has(next);next++){
            try{
                const frame=peekFrame(next);
                const sheetWidth=Math.max(width,frame.w),sheetHeight=height+frame.h;
                if(!frame.withImage||pageCache?.has(frame.key)||
                    sheetWidth*sheetHeight>14_000_000||size+frame.svg.length>24_000_000){deferredFrame=frame;break;}
                batch.push(useFrame(frame));width=sheetWidth;height=sheetHeight;size+=frame.svg.length;
            }catch(error){signal?.throwIfAborted();break;}
        }
        return batch;
    }
    function startSheet(first,single=false){
        const batch=single||singlePageSheets?[first]:prepareBatch(first);
        const result=(batch.length===1
            ? renderFrame(first,{pageCache,signal,rasterize}).then(canvas=>[canvas])
            : renderVisualSheet(batch,{pageCache,signal})).catch(()=>null).then(pages=>{
            if(pages&&onPageRendered&&!signal?.aborted){
                try{for(const frame of batch)onPageRendered(frame.number);}
                catch{/* The raster remains usable if the progress observer stops. */}
            }
            return pages;
        });
        const sheet={batch,result};
        for(const frame of batch)prepared.set(frame.number,sheet);
        inFlight.add(sheet);
        return sheet;
    }
    function prefetchAfter(sheet){
        let number=sheet.batch.at(-1).number+1;
        const end=Math.min(infos.length,number+5*sheetConcurrency);
        while(inFlight.size<sheetConcurrency&&number<=end){
            signal?.throwIfAborted();
            const queued=prepared.get(number);
            if(queued){number=queued.batch.at(-1).number+1;continue;}
            if(pending.has(number)||prefetchSkipped.has(number)){number++;continue;}
            const first=peekFrame(number);
            if(!first.withImage||pageCache?.has(first.key)){prefetchSkipped.add(number++);continue;}
            const next=startSheet(useFrame(first));
            if(next.batch.length>1)prefetchedSheets++;
            number=next.batch.at(-1).number+1;
        }
    }
    return {infos,regions,furniture,activeFurniture,furnitureLine,stats(){return {svgCacheHits,sheets,sheetPages,prefetchedSheets};},
        outputKey(number){
            if(!outputKeys.has(number))evidenceFrame=peekFrame(number);
            return outputKeys.get(number);
        },
        async clear(){
            for(const canvas of pending.values())canvas.width=canvas.height=1;
            pending.clear();
            const queued=await Promise.all([...inFlight].map(sheet=>sheet.result));
            for(const pages of queued)for(const canvas of pages??[])canvas.width=canvas.height=1;
            inFlight.clear();prepared.clear();deferredFrame=evidenceFrame=undefined;
        },
        async render(number){
            if(pending.has(number)){
                const canvas=pending.get(number);pending.delete(number);return canvas;
            }
            let sheet=prepared.get(number);
            if(!sheet){
                const first=useFrame(peekFrame(number));
                if(!prefetch||!first.withImage||pageCache?.has(first.key)||inFlight.size>=sheetConcurrency)
                    return renderFrame(first,{pageCache,signal,rasterize});
                // Deliver an initial cold page while the following sheets rasterize.
                sheet=startSheet(first,!renderingStarted);
                renderingStarted=true;
            }
            const {batch,result}=sheet;
            const position=batch.findIndex(frame=>frame.number===number);
            try{prefetchAfter(sheet);}catch(error){signal?.throwIfAborted();}
            const pages=await result;
            inFlight.delete(sheet);
            for(const frame of batch)prepared.delete(frame.number);
            if(signal?.aborted){
                for(const canvas of pages??[])canvas.width=canvas.height=1;
                signal.throwIfAborted();
            }
            if(pages){
                if(pages.length>1){sheets++;sheetPages+=pages.length;}
                for(const [index,item] of batch.entries()){
                    if(index===position)continue;
                    if(pending.size>=6){
                        const [key,canvas]=pending.entries().next().value;
                        canvas.width=canvas.height=1;pending.delete(key);
                    }
                    pending.set(item.number,pages[index]);
                }
                try{prefetchAfter(sheet);}catch(error){
                    if(signal?.aborted){
                        pages[position].width=pages[position].height=1;
                        signal.throwIfAborted();
                    }
                }
                return pages[position];
            }
            return renderFrame(batch[position],{pageCache,signal,rasterize});
    }};
}

function svgFor(doc,entries,page,info,cached){
    const svg=stripEmbeddedPreviewFontFaces(cached??doc.renderPageSvg(page));
    validateNativePreviewSvg(svg);
    return correctPreviewBackground(alignPreviewFurniture(svg,entries,info).svg,doc,page);
}
function visualFrame(doc,entries,number,cachedSvg,textRepairReuse,cacheTextPages){
    const info=JSON.parse(doc.getPageInfo(number-1)),w=Math.ceil(info.width*.75*pixelsPerPoint),h=Math.ceil(info.height*.75*pixelsPerPoint);
    if(w*h>16e6)throw Error('Visual page exceeds pixel budget');
    let svg=resolvePreviewFonts(svgFor(doc,entries,number-1,info,cachedSvg??textRepairReuse?.rawSvg(doc,number-1)),GlobalFonts.families);
    svg=svg.replace(/<svg\b[^>]*>/,root=>root.replace(/\bwidth="[^"]*"/,'width="'+w+'"').replace(/\bheight="[^"]*"/,'height="'+h+'"'));
    const withImage=/<image\b/i.test(svg);
    const key=withImage||textRepairReuse||cacheTextPages?'rhwp:'+createHash('sha256').update(svg).digest('hex'):null;
    return {number,w,h,svg,withImage,key,textRepairReuse};
}

async function renderFrame({w,h,svg,withImage,key,textRepairReuse},{pageCache,signal,rasterize=renderAsync}){
    const cached=key&&pageCache?.get(key);
    if(cached){textRepairReuse?.recordRaster(true);return canvasFromPagePng(cached);}
    const canvas=createCanvas(w,h),ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,w,h);
    if(withImage){
        const rendered=await rasterize(svg,{background:'white'},signal);
        if(rendered.width!==w||rendered.height!==h)throw Error('Invalid visual page dimensions');
        const pixels=rendered.pixels;
        ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer,pixels.byteOffset,pixels.byteLength),w,h),0,0);
        if(key&&pageCache)pageCache.set(key,rendered.asPng());
    }else{
        ctx.drawImage(await loadImage(Buffer.from(svg)),0,0,w,h);
        if(key&&pageCache)pageCache.set(key,canvas.toBuffer('image/png'));
    }
    textRepairReuse?.recordRaster(false);
    return canvas;
}

export function renderVisualPage(doc,entries,number,cachedSvg,options={}){
    return renderFrame(visualFrame(doc,entries,number,cachedSvg),options);
}

export async function forEachVisualSample(doc,entries,numbers,{pageCache,signal,batch=true,textRepairReuse},use){
    const frames=[];
    for(const number of numbers){
        try{frames.push(visualFrame(doc,entries,number,undefined,textRepairReuse));}
        catch(error){signal?.throwIfAborted(); /* Other pages retain their sample. */}
    }
    const sheet=frames.filter(frame=>frame.withImage&&!pageCache?.has(frame.key));
    const batched=new Map();
    if(batch&&sheet.length>1&&sheet.reduce((size,frame)=>size+frame.svg.length,0)<=24_000_000){
        try{
            const pages=await renderVisualSheet(sheet,{pageCache,signal});
            sheet.forEach((frame,index)=>batched.set(frame.number,pages[index]));
        }catch(error){signal?.throwIfAborted();}
    }
    try{
        for(const frame of frames){
            let canvas;
            try{
                signal?.throwIfAborted();
                canvas=batched.get(frame.number)??await renderFrame(frame,{pageCache,signal});
                use(canvas,frame.number);
            }catch(error){signal?.throwIfAborted(); /* Vector observations remain usable. */}
            finally{if(canvas)canvas.width=canvas.height=1;batched.delete(frame.number);}
        }
    }finally{for(const canvas of batched.values())canvas.width=canvas.height=1;}
}

// Resvg can rasterize several independent SVG viewports with one font setup.
// Keep their integer pixel grids, local definitions, and clipped page edges.
export async function renderVisualSheet(frames,{pageCache,signal}={}){
    const width=Math.max(...frames.map(frame=>frame.w)),height=frames.reduce((n,frame)=>n+frame.h,0);
    if(width*height>16_000_000)throw Error('Visual sheet exceeds pixel budget');
    let y=0;
    const viewports=frames.map(({w,h,svg},index)=>{
        const prefix=`report-sheet-${index}-source-`, clipId=`report-sheet-${index}-viewport`;
        const nested=svg.replace(/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/u,`<svg x="0" y="${y}"`)
            .replace(/(\sid\s*=\s*)(['"])([\w.:-]+)\2/gu,(_whole,start,quote,id)=>start+quote+prefix+id+quote)
            .replace(/url\(\s*(['"]?)#([\w.:-]+)\1\s*\)/gu,(_whole,quote,id)=>`url(${quote}#${prefix}${id}${quote})`)
            .replace(/(\bhref\s*=\s*)(['"])#([\w.:-]+)\2/gu,(_whole,start,quote,id)=>`${start}${quote}#${prefix}${id}${quote}`);
        const crop=`<clipPath id="${clipId}"><rect x="0" y="${y}" width="${w}" height="${h}"/></clipPath>`;
        y+=h;
        return `<defs>${crop}</defs><g clip-path="url(#${clipId})">${nested}</g>`;
    }).join('');
    const image=await renderAsync(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${viewports}</svg>`,
        {background:'white'},signal);
    if(image.width!==width||image.height!==height)throw Error('Invalid visual sheet dimensions');
    const pixels=image.pixels;
    y=0;
    return frames.map(({w,h,key,textRepairReuse})=>{
        const canvas=createCanvas(w,h),data=new Uint8ClampedArray(w*h*4);
        for(let row=0;row<h;row++){
            const start=(y+row)*width*4;
            data.set(pixels.subarray(start,start+w*4),row*w*4);
        }
        canvas.getContext('2d').putImageData(new ImageData(data,w,h),0,0);
        textRepairReuse?.recordRaster(false);
        if(key&&pageCache)pageCache.set(key,canvas.toBuffer('image/png'));
        y+=h;
        return canvas;
    });
}
