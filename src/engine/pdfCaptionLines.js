import {pdfFontFamily} from './pdfFonts.js';
import {paragraphRole} from './paragraphRole.js';
import {reproductionPitch} from './pdfTypesetting/reproductionStyle.js';

// The native part editor also uses the reference writer. Its unpaged blocks
// can have a table/image bbox but no relationship to a PDF source page.
export function isPdfReproduction(plan) {
    return plan.mode==='reference' && Boolean(plan.sourcePages?.length || plan.positionedPages?.length ||
        plan.blocks.some(block=>block.source?.page!=null || block.captionSource?.page!=null));
}

// Older page-based plans kept the source on the linked title, table or
// image. Reuse that evidence only if it selects a single source sheet.
export function recoverPageSources(plan) {
    if(!plan.sourcePages?.length || !plan.blocks.some(b=>b.source?.page==null))return plan.blocks;
    return plan.blocks.map(block=>{
        if(block.source?.page!=null)return block;
        const images=block.images??(block.image?[block.image]:[]);
        const pages=new Set([block.captionSource?.page,block.table?.source?.page,
            ...images.map(image=>plan.imageSources?.[image.id]),
            plan.sourcePages.length===1?plan.sourcePages[0].number:null].filter(n=>n!=null));
        if(pages.size!==1)return block;
        const [page]=pages;
        const bbox=block.source?.bbox??block.table?.bbox??(images.length===1?images[0].bbox:undefined);
        return {...block,source:{...block.source,page,bbox}};
    });
}

// PDF text extraction can put two neighbouring table titles on one baseline.
// Split only when every source run can be assigned to one title without slicing a glyph.
export function splitCaptionLine(line) {
    const starts=[...line.text.matchAll(/[<〈\[]\s*표\s*\d+(?:\s*[-.]\s*\d+)*\s*[>〉\]]/gu)];
    if(starts.length<2 || line.text.slice(0,starts[0].index).trim() || !line.runs?.length)return [line];
    const dense=s=>s.replace(/\s+/gu,'');
    if(dense(line.runs.map(r=>r.text).join(''))!==dense(line.text))return [line];
    let runIndex=0;
    const parts=[];
    for(const [i,start] of starts.entries()){
        const text=line.text.slice(start.index,starts[i+1]?.index).trim();
        const runs=[];
        let length=0;
        while(length<dense(text).length && runIndex<line.runs.length){
            const run=line.runs[runIndex++];runs.push(run);length+=dense(run.text).length;
        }
        if(!runs.length||dense(runs.map(r=>r.text).join(''))!==dense(text)||runs.some(r=>!r.bbox))return [line];
        const bbox=[Math.min(...runs.map(r=>r.bbox[0])),Math.min(...runs.map(r=>r.bbox[1])),
            Math.max(...runs.map(r=>r.bbox[2])),Math.max(...runs.map(r=>r.bbox[3]))];
        parts.push({...line,text,runs,bbox});
    }
    return parts;
}

export function assignTableCaptions(lines,tables){
    const options=[];
    for(const line of lines.filter(l=>paragraphRole(l.text)==='tableCaption'||/^\s*[<〈[(]?\s*표\s*계속/u.test(l.text))){
        for(const table of tables){
            const a=line.bbox,b=table.bbox,gap=b[1]-a[3];
            const overlap=Math.min(a[2],b[2])-Math.max(a[0],b[0]);
            if(gap>=-3 && gap<45 && overlap>=Math.min(15,(a[2]-a[0])*.5))
                options.push({line,table,gap:Math.abs(gap),coverage:overlap/Math.max(1,a[2]-a[0]),left:Math.abs(a[0]-b[0])});
        }
    }
    const result=new Map(),used=new Set();
    for(const {line,table} of options.sort((a,b)=>a.gap-b.gap||b.coverage-a.coverage||a.left-b.left)){
        if(!used.has(line)&&!result.has(table.id)){result.set(table.id,line);used.add(line);}
    }
    return result;
}

// Protect only an actual title immediately followed by its source table(s).
// Other paragraphs with the same wording have no pagination relationship.
export function precedesOwnedTable(block,next) {
    if (!block?.text || !next) return false;
    const ids = next.table ? [next.table.id] : next.tableIds;
    return ids?.length > 0 && [block.source, ...(block.source?.fragments ?? [])]
        .some(part => part?.titleOwner?.tableId != null && ids.includes(part.titleOwner.tableId));
}

// Native keep-with-next can be ignored at an inline table. Retain an observed
// sheet boundary only if a title alone fits in the previous sheet's remaining
// space, its first row would be orphaned, and the pair fits on the new sheet.
export function openingTableBoundary(previous,title,table,frameTop,frameBottom) {
    if (!table?.rowHeights?.length || previous?.page.kind!=='body' ||
        previous.page.number+1!==title.source.page || !Number.isFinite(title.source.baseline)) return null;
    const last=Math.max(...previous.blocks.map(b=>b.source?.bbox?.[3]??-Infinity));
    const room=frameBottom-last;
    const inkTop=title.source.baseline-.85*title.size;
    const firstRow=Math.max(reproductionPitch(title.size),table.bbox[1]-inkTop);
    const required=firstRow+table.rowHeights[0];
    if (!(room>=title.size && room<required && Math.max(frameTop,inkTop)+required<=frameBottom)) return null;
    return {from:previous.page.number,to:title.source.page,tableId:table.id,headroomPt:room,titleAndFirstRowPt:required};
}

// A linked title is evidence about the object's source, never part of its
// native XML. Older plans stored the only copy on the object. Match by page
// and geometry so repeated wording in other positions is not de-duplicated.
export function literalObjectParagraphs(blocks,{restoreMissing=true}={}) {
    const key=(page,bbox,text)=>JSON.stringify([page,bbox,text]);
    const lines=new Map(blocks.filter(b=>b.text&&b.source?.bbox).map(b=>[key(b.source.page,b.source.bbox,b.text),b]));
    const replacements=new Map();
    for (const block of blocks) {
        if (!['table','picture'].includes(block.kind) || !block.caption) continue;
        const line = block.captionSource ?? {};
        const page = block.source?.page ?? line.page;
        const table = block.kind === 'table';
        const images = block.images ?? [block.image];
        const box = block.table?.bbox ?? block.source?.bbox ?? images[0]?.bbox;
        const size = line.size || 10;
        const top = box && (table ? box[1]-size : box[3]);
        const bbox = line.bbox ?? (box && [box[0],top,box[2],top+size]);
        const role = table ? 'tableCaption' : 'caption';
        const owner = table ? {tableId:block.table.id} : {imageIds:images.map(image=>image.id)};
        const title = lines.get(key(page,bbox,block.caption));
        const object = {...block, caption:undefined};
        replacements.set(block,[object]);
        // The analysis may have already assigned the line to a table cell
        // or furniture. Only legacy linked-only plans need another paragraph.
        if(!title&&!restoreMissing)continue;
        const paragraph = title ?? {
            text:block.caption, y:bbox?.[1], size, runs:line.runs, bold:line.bold,
            color:line.color, fontFamily:line.fontFamily||line.fonts?.map(pdfFontFamily).find(Boolean),
            source:{page,line:line.line,bbox,baseline:line.baseline??(bbox&&bbox[3]-.15*size),
                ...(!line.bbox?{inferredTitleBox:true}:{})}
        };
        const source = {...paragraph.source, titleOwner:owner,
            roleEvidence:{...paragraph.source.roleEvidence, role, reason:'source-object-title'}};
        const literal = {...paragraph, kind:'paragraph', source};
        if(title)replacements.set(title,[literal]);
        else replacements.set(block,table?[literal,object]:[object,literal]);
    }
    return blocks.flatMap(block=>replacements.get(block)??[block]);
}
