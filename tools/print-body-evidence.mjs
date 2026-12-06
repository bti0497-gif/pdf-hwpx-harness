import {DOMMatrix, Path2D, ImageData} from '@napi-rs/canvas';
import {openVisualPdf} from '../src/worker/node-visual-regions.mjs';

const eligible=new Set(['paragraph','heading','textRegion','table','picture','caption','graph']);
const compact=text=>(text??'').normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'');

export async function printBodyAnchors(print, review){
    Object.assign(globalThis,{DOMMatrix,Path2D,ImageData});
    const visual=review.harness?.visual?.find(item=>item.renderer.startsWith('RHWP'));
    if(visual?.reviewRequest.renderedSha256!==review.scorecard.draftSha256)
        throw Error('RHWP evidence is missing or belongs to another revision.');
    const items=new Map(review.inventory.items.map(item=>[item.itemId,item]));
    const locations=(visual.locations??[]).filter(item=>item.status==='located'&&eligible.has(item.kind)&&!items.get(item.id)?.facts?.area);
    const textSources=visual.locations?locations.map(item=>({id:item.id,page:item.source.page})):
        review.inventory.items.flatMap(item=>item.binding==='bound'&&eligible.has(item.facts?.observedKind??item.kind)&&
            !item.facts?.area&&item.sources?.[0]?.pdf?[{id:item.itemId,page:item.sources[0].pdf.page}]:[]);
    const physical=new Map(), printed=await openVisualPdf(print,true);
    try{
        for(let page=1;page<=printed.doc.numPages;page++){
            const sheet=await printed.doc.getPage(page);
            try{
                const text=await sheet.getTextContent();
                physical.set(page,compact(text.items.map(row=>row.str??'').join('')));
            }finally{sheet.cleanup();}
        }
    }finally{await printed.close();}
    function uniquelyOnPrint(text){
        const matched=[...physical].flatMap(([page,content])=>content.includes(text)?[page]:[]);
        return matched.length===1?matched[0]:null;
    }
    const anchors=textSources.flatMap(({id,page})=>{
        const text=compact(items.get(id)?.facts?.text);
        if(text.length<18)return [];
        const whole=uniquelyOnPrint(text);
        if(whole!==null)return [{id,source:page,pages:[whole]}];
        // Both unique endpoints can bind a span divided by native pagination.
        if(text.length<40)return [];
        const start=uniquelyOnPrint(text.slice(0,18)),end=uniquelyOnPrint(text.slice(-18));
        return start!==null&&end!==null?[{id,source:page,pages:[...new Set([start,end])]}]:[];
    });
    const rhwp=visual.locations?locations.map(location=>({id:location.id,source:location.source.page,
        pages:[...new Set(location.output.fragments?.map(fragment=>fragment.page)??[location.output.page])]})):
        (visual.layoutEvidence?.correspondence??[]).map(row=>({source:row.sourcePage,pages:[row.page],count:row.anchors}));
    return {anchors,rhwp,aggregateRhwp:!visual.locations};
}

export function classifyPrintedBoundaries(rows,marks,pageKey,renderer,flowing=true){
    return rows.map(row=>{
        const source=row.sourcePage,page=row[pageKey];
        const origin=marks.filter(mark=>mark.source===source);
        const outbound=origin.filter(mark=>mark.pages.some(destination=>destination!==page));
        const inbound=marks.filter(mark=>mark.source!==source&&mark.pages.includes(page));
        const evidenceCount=origin.reduce((count,mark)=>count+(mark.count??1),0);
        const status=page==null?'unverified':outbound.length||inbound.length?'reflow':evidenceCount<3&&flowing?'unverified':'same';
        return {renderer,sourcePage:source,physicalPage:page,status,anchors:evidenceCount,
            inbound:inbound.map(mark=>({id:mark.id,page:mark.source})),
            outbound:outbound.map(mark=>({id:mark.id,pages:mark.pages})),
            top:row.topMarginDelta,bottom:row.delta?.bottom??null,
            topPass:row.topMarginDelta===null?null:Math.abs(row.topMarginDelta)<=2,
            bottomPass:status==='same'&&row.delta?Math.abs(row.delta.bottom)<=2:null};
    });
}
