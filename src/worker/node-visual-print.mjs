import {pdfTextItems,pdfGraphics,pdfLines,recoverPdfTables} from '../engine/pdfStructure.js';
import {pdfFurniture} from '../engine/pdfRestoration.js';
import {scanPdfDirect} from './node-harness-pdf.mjs';
import {union} from './node-visual-layout.mjs';
const compact=t=>(t||'').normalize('NFC').replace(/\s/gu,'');
const grid=cells=>JSON.stringify(cells.map(c=>[c.row,c.column,c.rowSpan,c.colSpan,compact(c.text)])
    .sort((a,b)=>a[0]-b[0]||a[1]-b[1]));
const add=(map,k,v)=>{if(!map.has(k))map.set(k,[]);map.get(k).push(v);};
const unique=items=>items?.length===1?items:[];

// The print has its own pagination. Require unique text, a full grid
// signature, or decoded image bytes to bind a reopened HWPX object to it.
export async function printedRegions(pdf,bytes,index,signal){
    const texts=new Map(),tables=new Map(),images=new Map(),furniture=new Map();
    const {OPS}=await import('pdfjs-dist/legacy/build/pdf.mjs');
    const children=Map.groupBy(index.items,i=>i.parent),byKey=new Map(index.items.map(i=>[i.key,i]));
    const numbers=Array.from({length:pdf.doc.numPages},(_,i)=>i+1);
    if(numbers.length>1000)throw Error('Print page limit');
    for(const page of numbers){
        signal?.throwIfAborted();const p=await pdf.doc.getPage(page),vp=p.getViewport({scale:1});
        try{
            const data=await p.getTextContent(),g=pdfGraphics(await p.getOperatorList(),OPS,vp);
            const runs=pdfTextItems(data,vp),lines=pdfLines(runs,{splitGaps:true});
            const recovered=recoverPdfTables(runs,g,page).tables;
            for(const line of lines)add(texts,compact(line.text),{page,box:line.bbox,renderedText:line.text});
            for(const table of recovered)add(tables,grid(table.cells),{page,box:table.bbox,cells:table.cells});
            for(const area of pdfFurniture({lines,images:g.images,tables:recovered,heightPt:vp.height,decorationLines:g.segments,
                decorationFills:g.fills,vectorPaths:g.paths})){
                const rules=area.rules.map(s=>s.axis==='h'?[s.start,s.at,s.end,s.at]:[s.at,s.start,s.at,s.end]);
                const shapes=[...area.images,...area.fills,...area.paths].map(s=>s.bbox).concat(rules);
                const all=area.lines.map(l=>l.bbox).concat(shapes);
                if(all.length)furniture.set(page+':'+area.kind,{page,box:union(all),decoration:shapes.length?union(shapes):null});
            }
        }finally{p.cleanup();}
    }
    if(index.items.some(i=>i.kind==='picture'&&i.hash)){
        const raw=await scanPdfDirect(bytes,numbers,{signal,printed:true});
        for(const page of raw)for(const image of page.images)if(image.hash)add(images,image.hash,{page:page.page,box:image.bbox});
    }
    function locate(i){
        if(!i)return [];
        if(i.kind==='picture')return unique(images.get(i.hash));
        const container=byKey.get(i.container),cell=i.kind==='cell'?i:container?.kind==='cell'?container:null;
        const table=i.kind==='table'?i:cell?byKey.get(cell.parent):null;
        if(table){
            const matches=unique(tables.get(grid((children.get(table.key)||[]).filter(c=>c.kind==='cell'))));
            if(i.kind==='table')return matches;
            if(matches.length&&compact(cell.text)===compact(i.text)){
                const c=matches[0].cells.find(c=>c.row===cell.row&&c.column===cell.column);
                if(c)return [{page:matches[0].page,box:c.bbox,cellBox:c.bbox}];
            }
        }
        const literal=compact(i.text);
        if(literal&&(i.kind==='heading'||Number.isInteger(i.outline))){
            // A native print may put its generated number in the same line.
            // Accept only an unambiguous full title with an optional list label.
            const matches=[];
            for(const [text,rows] of texts){
                if(text===literal || text.endsWith(literal)&&/^(?:\d+|[가-힣A-Za-z])[.)]$/u.test(text.slice(0,-literal.length)))
                    matches.push(...rows);
            }
            return unique(matches);
        }
        return literal?unique(texts.get(literal)):[];
    }
    return {locate,furniture};
}
