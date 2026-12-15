import {simpleFurnitureLine} from './furnitureScope.js';
import {headerTileBand} from './headerTileBand.js';

// Printer media boxes and embedded font matrices are often rounded during PDF export.
const unitsPerMm=7200/25.4;
const paperMm=[[210,297],[297,420],[148,210],[176,250],[182,257],[216,330],[215.9,279.4],[215.9,355.6]];

export function printedPaper(width,height) {
    const short=Math.min(width,height),long=Math.max(width,height);
    const match=paperMm.find(([w,h])=>Math.abs(w*72/25.4-short)<=1 && Math.abs(h*72/25.4-long)<=1);
    const sides=match?.map(n=>Math.round(n*unitsPerMm));
    return sides ? (width>height?sides.reverse():sides) : [Math.round(width*100),Math.round(height*100)];
}

export function nominalPrintSize(size) {
    const rounded=Math.round(size*2)/2;
    return Math.abs(rounded-size)<=0.075 ? rounded : size;
}

// Without running furniture the first body line is a better origin than
// paragraph space-before, which native readers can discard on page starts
// or when reflowing a table. Require consistent, unobstructed text starts
// across a chapter with a native table. Text-only groups keep their original
// margins, including at deliberate blank sheets.
export function measuredBodyOrigins(groups) {
    const candidates=new Map(),origins=new Map();
    for(const {page,blocks} of groups){
        if(page.kind!=='body')continue;
        const key=JSON.stringify([page.chapter,page.widthPt,page.heightPt]);
        if(!candidates.has(key))candidates.set(key,[]);
        const entry={page:page.number,table:blocks.some(b=>b.kind==='table')};
        candidates.get(key).push(entry);
        const first=blocks.filter(b=>b.source?.bbox).sort((a,b)=>a.source.bbox[1]-b.source.bbox[1])[0];
        if(!first?.text||first.kind!=='paragraph'||first.source.titleOwner||first.vertical||first.pairedParagraph||
            first.source.roleEvidence?.role!=='body'||!Number.isFinite(first.source.baseline)||!(first.size>0))continue;
        if(blocks.some(b=>(b.images??(b.image?[b.image]:[])).some(im=>im.bbox[1]<first.source.bbox[1])))continue;
        entry.top=first.source.baseline-.85*nominalPrintSize(first.size);
    }
    for(const entries of candidates.values()){
        if(!entries.some(e=>e.table)||entries.some(e=>!Number.isFinite(e.top)))continue;
        const top=Math.min(...entries.map(e=>e.top));
        if(entries.some(e=>e.top-top>.5))continue;
        for(const e of entries)origins.set(e.page,top);
    }
    return origins;
}

function marginUnits(pt) {
    const halfMm=Math.round(pt*100/unitsPerMm*2)/2;
    return Math.round(Math.abs(halfMm*unitsPerMm-pt*100)<=30 ? halfMm*unitsPerMm : pt*100);
}

// Only invert a single, isolated header above an ordinary first text line.
// For a title page, a table or a graphic at the top the two margins are ambiguous.
export function printedTextMargins(area,blocks) {
    if(area?.lines?.length!==1 || ['images','tables','fills','paths','rules'].some(k=>area[k]?.length))return null;
    const first=blocks.filter(b=>b.source?.bbox).reduce((a,b)=>!a||b.source.bbox[1]<a.source.bbox[1]?b:a,null),line=area.lines[0];
    if(!['paragraph','heading'].includes(first?.kind) || !Number.isFinite(first.source?.baseline) || !Number.isFinite(line.baseline))return null;
    const top=line.baseline-.85*nominalPrintSize(line.size);
    const header=first.source.baseline-.85*nominalPrintSize(first.size)-top;
    if(top<0 || header<line.size || header>72 || line.vertical || first.vertical)return null;
    return {top:marginUnits(top),header:marginUnits(header),headerBaseline:line.baseline,bodyBaseline:first.source.baseline};
}

export function printedChapterTitleTop(area, block) {
    const foreground = simpleFurnitureLine(area);
    if (!foreground || area.lines.length !== 2 || !Number.isFinite(foreground.baseline) ||
        !Number.isFinite(block?.source?.baseline) || !Number.isFinite(block.size)) return null;
    const band = headerTileBand(area);
    const rule = band?.bbox[1] ?? area.rules?.find(r => r.axis === 'h' && r.end - r.start >= 300)?.at;
    if (!Number.isFinite(rule) || rule < foreground.baseline || rule - foreground.baseline > 20) return null;
    const top = block.source.baseline - .85 * nominalPrintSize(block.size);
    return top - rule >= 6 && top - rule <= 65 ? top : null;
}

const textBlock=b=>b?.text && ['paragraph','heading'].includes(b.kind) && !b.vertical && !b.pairedParagraph;
export function printedPitch(block,next,previous) {
    const size=nominalPrintSize(block.size);
    const maxPitch=size*(block.lineHeight?2.5:2.35);
    let pitch=block.lineHeight;
    if(!pitch && textBlock(block) && textBlock(next) && Math.abs(block.source.bbox[0]-next.source.bbox[0])<=2){
        pitch=next.source.baseline-block.source.baseline-.85*(nominalPrintSize(next.size)-size);
    }
    if(!Number.isFinite(pitch) || pitch<size*.85 || pitch>maxPitch){
        if(!textBlock(block)||!textBlock(previous)||Math.abs(previous.size-block.size)>.1)return null;
        pitch=block.source.baseline-(previous.flowLines?.at(-1)||previous).source.baseline;
    }
    if(!Number.isFinite(pitch)||pitch<size*.85||pitch>maxPitch)return null;
    const raw=100*pitch/size;
    const common=[100,120,130,140,150,160,170,180,200,220,230,240].find(n=>Math.abs(n-raw)<=1.7);
    return {percent:common??Math.round(raw),observedPt:pitch};
}
