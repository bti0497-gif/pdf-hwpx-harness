import {openNativePreview} from './node-native-preview.mjs';
import {renderVisualPage} from './node-visual-layout.mjs';
import {canvasFromPagePng,cropPoints,openVisualPdf,pixelsPerPoint} from './node-visual-regions.mjs';
import {readHwpxPackage} from '../engine/hwpxPackage.js';
import {matchingFirstBodyLineBoxes} from '../engine/styleFitMeasurement.js';

export function firstLineInkTop(page,[left,top,right,bottom]){
    const windowTop=Math.max(0,top-3),crop=cropPoints(page,[left,windowTop,right,bottom+1]);
    if(!crop)return null;
    try{
        const {width,height}=crop;
        const {data}=crop.getContext('2d').getImageData(0,0,width,height);
        const minimum=Math.max(6,Math.ceil(width*.018)),rows=[];
        for(let y=0;y<height;y++){
            let dark=0;
            for(let x=0;x<width;x++){
                const i=(y*width+x)*4;
                if(data[i]<150&&data[i+1]<150&&data[i+2]<150&&data[i+3]>200)dark++;
            }
            rows.push(dark>=minimum);
        }
        // Require adjacent rows of text ink, not a stray antialias pixel or dot.
        const first=rows.findIndex((ink,index)=>ink&&rows[index+1]);
        return first<0?null:(Math.floor(windowTop*pixelsPerPoint)+first)/pixelsPerPoint;
    }finally{crop.width=crop.height=1;}
}

export async function recordBoundaryInk(pdfBytes,source,candidate,boundaries,{signal,pageCache}){
    const bySource=new Map(source.pages.map(page=>[page.page,page]));
    const byDraft=new Map(candidate.measurement.pages.map(page=>[page.page,page]));
    const checks=boundaries.evidence.flatMap(edge=>{
        const error=Math.abs(edge.top);
        if(!(error>2&&error<=3))return [];
        const boxes=matchingFirstBodyLineBoxes(bySource.get(edge.page),byDraft.get(edge.draftPage));
        return boxes?[{edge,...boxes}]:[];
    }).slice(0,3);
    if(!checks.length)return;
    const pdf=await openVisualPdf(pdfBytes);
    let preview;
    try{
        preview=await openNativePreview(candidate.bytes);
        const entries=readHwpxPackage(candidate.bytes);
        for(const {edge,sourceBox,draftBox} of checks){
            signal?.throwIfAborted();
            let original,draft;
            try{
                const key='pdf:'+candidate.score.sourceSha256+':'+edge.page;
                const cached=pageCache.get(key);
                original=cached?await canvasFromPagePng(cached):await pdf.render(edge.page);
                draft=await renderVisualPage(preview.document,entries,edge.draftPage,undefined,{pageCache,signal});
                const sourceTop=firstLineInkTop(original,sourceBox),draftTop=firstLineInkTop(draft,draftBox);
                if(sourceTop!=null&&draftTop!=null)edge.topInk={source:sourceTop,draft:draftTop,residual:draftTop-sourceTop};
            }catch{signal?.throwIfAborted(); /* Keep the nominal boundary when ink cannot be checked. */}
            finally{if(original)original.width=original.height=1;if(draft)draft.width=draft.height=1;}
        }
    }finally{preview?.dispose();await pdf.close();}
}
