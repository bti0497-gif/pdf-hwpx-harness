import {compact} from './harnessNative.js';
import {hwpxBorderWidth} from './pdfAppearance.js';
const key=a=>a.section+':'+a.offset;
const sides=['top','bottom','left','right'];
const color=value=>(value||'#FFFFFF').toUpperCase();
function matchingCell(source,native){
    const box=source.source.bbox;
    if(!box||!native||!source.edges||!native.fill||source.rowSpan!==native.rowSpan||source.colSpan!==native.colSpan||
        compact(source.text)!==compact(native.text)||color(source.background)!==color(native.fill.background)||
        Math.abs(native.widthPt-(box[2]-box[0]))>1||Math.abs(native.heightPt-(box[3]-box[1]))>1)return false;
    return sides.every(side=>{
        const a=source.edges[side],b=native.fill[side];
        return a&&b&&a.type===b.type&&(a.type==='NONE'||(color(a.color)===color(b.color)&&hwpxBorderWidth(a.widthPt)===b.width));
    });
}
// An identical resource alone does not prove the same visible painting. Only
// discount a minor raster residual after dimensions and source assets/grid match.
export function filterObjectAppearance(report,inventory,native,links,direct){
    if(!report.information||!report.referenceCounts)return;
    const src=new Map(inventory.items.map(i=>[i.id,i])),out=new Map(native.items.map(i=>[key(i.address),i]));
    const bound=new Map(links.map(l=>[l.id,out.get(key(l.address))]));
    const children=Map.groupBy(inventory.items.filter(i=>i.kind==='cell'),i=>i.parent);
    const images=new Map((direct||[]).map(p=>[p.page,p.images]));
    function relabel(row,kind){
        report.referenceCounts[row.kind]--;report.counts[row.kind]--;
        row.kind=kind;
        report.referenceCounts[kind]=(report.referenceCounts[kind]||0)+1;
        report.counts[kind]=(report.counts[kind]||0)+1;
    }
    for(const row of report.information){
        // A content match despite different glyph spacing is not evidence that
        // the two painted shapes were identical up to translation.
        if(row.kind==='positionOnly'&&(row.metrics.meanError>.10||row.metrics.localError>.17)){
            const source=src.get(row.id),target=bound.get(row.id);
            if(source?.text&&!source.readingOrigin&&compact(target?.text)===compact(source.text))
                relabel(row,'textLayerMatched');
        }
        if(row.kind!=='appearanceDifference')continue;
        const item=src.get(row.id),target=bound.get(row.id);
        if(!item||!target)continue;
        let matched=false;
        if(item.kind==='table'){
            const cells=children.get(item.id)||[];
            matched=item.rows===target.rows&&item.columns===target.columns&&cells.length>0&&!target.problem&&
                cells.every(c=>matchingCell(c,bound.get(c.id)));
        }else if(item.kind==='cell')matched=matchingCell(item,target);
        else if(item.kind==='picture'&&item.parts?.length===1&&target.hash){
            const hits=(images.get(item.source.page)||[]).filter(i=>i.operator===item.parts[0].operator);
            matched=hits.length===1&&hits[0].hash===target.hash&&[0,1].every(k=>
                Math.abs((row.source.bbox[k+2]-row.source.bbox[k])-(row.output.bbox[k+2]-row.output.bbox[k]))<=1);
        }else continue;
        row.metrics.structuralAgreement=matched;
        if(!matched||row.metrics.meanError>.04)continue;
        relabel(row,'structureMatched');
    }
}
