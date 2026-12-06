import {createHash} from 'node:crypto';
import {strFromU8} from 'fflate';
import {readHwpxPackage} from '../engine/hwpxPackage.js';
import {openNativePreview} from './node-native-preview.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const valid=({x,y,w,h})=>[x,y,w,h].every(Number.isFinite)&&w>0&&h>0;

// Count each pair of distinct rendered lines once, even when each word has its
// own font run. Test occupied spans, not the empty space between columns/tabs.
export function lineIntersections(runs, strips=[]) {
    const rows=new Map(), ordered=[];
    function add(rect,owner,anchor){
        if(!valid(rect))return;
        const key=JSON.stringify([owner,Math.round(rect.y*10)]);
        let row=rows.get(key);
        // A later scalar range can wrap back to the left at exactly the
        // same y. Keep both lines so a fully superimposed line is detectable.
        const prior=row?.spans.at(-1);
        if(!row || (Number.isInteger(rect.charStart)&&rect.charStart>=prior.charStart+[...prior.text].length &&
                rect.x<=prior.x+.1 && rect.x<prior.x+prior.w-1)){
            row={top:rect.y,bottom:rect.y,anchor,spans:[]};rows.set(key,row);ordered.push(row);
        }
        row.spans.push(rect);row.bottom=Math.max(row.bottom,rect.y+rect.h);
    }
    for(const r of runs){
        if(!r.text?.trim())continue;
        const anchor={section:r.secIdx,para:r.parentParaIdx??r.paraIdx,cell:r.cellPath,area:r.headerFooter};
        // Superscripts and style changes belong to their own font bounds. Two
        // glyph fragments on one baseline in the same paragraph are one line.
        add(r,anchor,anchor);
    }
    for(const r of strips)add(r,['raster',r.secIdx],{section:r.secIdx,para:r.paraIdx,kind:'text-raster'});
    ordered.sort((a,b)=>a.top-b.top);
    const samples=[];let count=0, comparisons=0;
    for(let i=0;i<ordered.length;i++){
        const a=ordered[i];
        for(let j=i+1;j<ordered.length&&ordered[j].top<a.bottom-.5;j++){
            const b=ordered[j];
            const boxes=[];
            for(const s of a.spans)for(const t of b.spans){
                if(++comparisons>4_000_000)throw new RangeError('Line layout verification limit exceeded');
                const box=[Math.max(s.x,t.x),Math.max(s.y,t.y),Math.min(s.x+s.w,t.x+t.w),Math.min(s.y+s.h,t.y+t.h)];
                if(box[2]-box[0]>1&&box[3]-box[1]>.5)boxes.push(box);
            }
            if(!boxes.length)continue;
            count++;
            if(samples.length<1000)samples.push({first:a.anchor,second:b.anchor,yPx:[a.top,b.top],boxes});
        }
    }
    return {count,samples};
}

export async function checkLineLayout(bytes,signal){
    const entries=readHwpxPackage(bytes),source=entries['Contents/harness-source.json'];
    const assets=source?JSON.parse(strFromU8(source)).assets??[]:[];
    const rasterIds=new Set(assets.filter(a=>a.kind==='text-raster').map(a=>a.binaryItemId));
    const raster=new Map();
    for(const [name,data] of Object.entries(entries)){
        if(!rasterIds.has(/^BinData\/([^/.]+)\./.exec(name)?.[1]))continue;
        if(!raster.has(data.length))raster.set(data.length,new Set());
        raster.get(data.length).add(hash(data));
    }
    const {document,dispose}=await openNativePreview(bytes);
    try{
        const pages=[];
        const total=document.pageCount();
        if(total<1||total>1000)throw new RangeError('Line layout page limit exceeded');
        for(let page=0;page<total;page++){
            signal?.throwIfAborted();
            const {runs}=JSON.parse(document.getPageTextLayout(page));
            const strips=[];
            if(raster.size){
                for(const c of JSON.parse(document.getPageControlLayout(page)).controls){
                    if(c.type!=='image'||!Number.isInteger(c.controlIdx)||c.headerFooter)continue;
                    const data=document.getControlImageData(c.secIdx,c.paraIdx,JSON.stringify(c.cellPath??[]),c.controlIdx);
                    const candidates=data&&raster.get(data.length);
                    if(candidates && candidates.has(hash(data)))strips.push(c);
                }
            }
            pages.push({page:page+1,...lineIntersections(runs,strips)});
        }
        return {renderer:'RHWP',unit:'px-at-96dpi',count:pages.reduce((sum,p)=>sum+p.count,0),pages};
    }finally{dispose();}
}
