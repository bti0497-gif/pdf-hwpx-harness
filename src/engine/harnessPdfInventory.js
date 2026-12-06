import {pdfFurniture,pdfFurnitureRegion,isPdfPageNumber} from './pdfRestoration.js';
import {headerTileBand} from './pdfTypesetting/headerTileBand.js';
import {pdfBodyParagraphs} from './pdfBodyFlow.js';
import {paragraphRole} from './paragraphRole.js';
import {compact} from './harnessNative.js';
import {pdfContentRegions} from './pdfReferenceLayout.js';
import {splitCaptionLine} from './pdfCaptionLines.js';
import {pdfPictureInventory} from './pdfPictureInventory.js';

export const inside=(a,b,pad=2)=>a&&b&&a[0]>=b[0]-pad&&a[2]<=b[2]+pad&&a[1]>=b[1]-pad&&a[3]<=b[3]+pad;
const ruleBox=r=>r.axis==='h'?[r.start,r.at,r.end,r.at]:[r.at,r.start,r.at,r.end];

function coveredByCellLines(line,tables){
    return Number.isFinite(line.baseline)&&tables.some(table=>{
        if(!inside(line.bbox,table.bbox))return false;
        const matches=table.cells.map(cell=>(cell.lines??[]).filter(row=>
            Math.abs(row.baseline-line.baseline)<=.5&&inside(row.bbox,line.bbox)));
        if(matches.some(rows=>rows.length>1))return false;
        const segments=matches.flat().sort((a,b)=>a.bbox[0]-b.bbox[0]);
        return segments.length>1&&Math.abs(segments[0].bbox[0]-line.bbox[0])<=2&&
            Math.abs(Math.max(...segments.map(row=>row.bbox[2]))-line.bbox[2])<=2&&
            compact(segments.map(row=>row.text).join(''))===compact(line.text);
    });
}

export function pdfInventory(pdf,numbers=pdf.pages.map(p=>p.number),recovered=pdf,evidence={},chartsByPage={}){
    const items=[],decorations=[],issues=[],pages=[],pageEvidence=[];
    const selected=new Set(numbers);
    for(const original of pdf.pages.filter(p=>selected.has(p.number))){
        const page=recovered.pages.find(p=>p.number===original.number)||original;
        const n=original.number;pages.push(n);
        const pageStart=items.length;
        pageEvidence.push({page:n,kind:original.kind,chapter:original.chapter,reason:original.classificationReason,
            observedLines:original.lines?.length??0,observedPlacements:original.images?.length??0});
        const add=(kind,key,bbox,data={})=>{
            const id=pdf.source.sha256+':'+n+':'+key;
            const item={id,kind,source:{page:n,bbox:bbox||null},classification:kind,confidence:'inferred',
                basis:key,selection:'unreviewed',libraryMatch:null,...data};
            items.push(item);return item;
        };
        function observeFont(item,observation){
            if(observation.size>0)item.sourceSize=observation.size;
            const faces=observation.fonts||[];
            if(faces.length===1) item.sourceFontFamily=faces[0];
            const weights=faces.map(family=>(original.fontEvidence||[]).find(f=>f.family===family)?.weight);
            if(weights.length&&weights[0]&&weights.every(w=>w?.bold===weights[0].bold))
                item.sourceWeight={bold:weights[0].bold,basis:weights[0].reason};
            return item;
        }
        const content=pdfContentRegions(page,chartsByPage[n]);
        for(const chart of content.charts)add('graph',chart.imageId,chart.bbox,{
            sourceImage:chart.imageId,captionBox:chart.captionBox,labels:(original.lines||[])
                .filter(l=>inside(l.bbox,chart.bbox)).map(l=>({text:l.text,bbox:l.bbox}))});
        const cells=[];
        for(const table of content.tables){
            const t=add('table',table.id,table.bbox,{sourceTable:table.id,rows:table.rows,columns:table.columns});
            for(const c of table.cells){
                const key=table.id+':'+c.row+','+c.column;
                const cell=add('cell',key,c.bbox,{parent:t.id,edges:c.borders,background:c.background,row:c.row,column:c.column,rowSpan:c.rowSpan,colSpan:c.colSpan,text:c.text});
                observeFont(cell,c);cells.push(cell);
                const parts=String(c.text||'').split(/\n(?=\s*·)/);
                for(const [i,text] of parts.entries())observeFont(add('paragraph',key+':p'+i,c.bbox,{parent:cell.id,text,role:'tableBody'}),c);
            }
        }
        const areas=new Map(),blocks=[],observations=new Map();
        const lines=(page.ocr?.mergedLines||page.lines||[]).flatMap(splitCaptionLine);
        const lineKey=l=>JSON.stringify([l.bbox,l.text]);
        const originals=new Map();
        const originalLines=[];
        const inlineSymbols=new Set(lines.filter(line=>line.ocr&&line.rasterInlineSymbol).map(line=>lineKey(line.rasterInlineSymbol)));
        for(const [ordinal,observedLine] of (original.lines||[]).entries()){
            const parts=splitCaptionLine(observedLine);
            for(const [part,line] of parts.entries()){
                const key=lineKey(line);
                if(inlineSymbols.has(key))continue;
                originalLines.push(line);
                if(!originals.has(key))originals.set(key,[]);
                originals.get(key).push(parts.length===1?ordinal:ordinal+'.'+part);
            }
        }
        const observed=new Set(lines.map(lineKey));
        const all=[...lines,...originalLines.filter(l=>!observed.has(lineKey(l)))];
        for(const [i,l] of all.entries()){
            const ordinal=originals.get(lineKey(l))?.shift();
            const observation=ordinal==null?'ocr'+i:String(ordinal);
            if(!compact(l.text))continue;
            if(content.charts.some(chart=>inside(l.bbox,chart.bbox)))continue;
            if(cells.some(c=>inside(l.bbox,c.source.bbox)&&compact(c.text).includes(compact(l.text))))continue;
            // The PDF line may join runs on either side of a cell border. Count the
            // line once through the same-baseline source segments if they cover it exactly.
            if(coveredByCellLines(l,content.tables))continue;
            // A PDF baseline may span several columns. Suppress it only when
            // every painted text run can be read inside its own observed cell.
            if(l.runs?.length){
                const observedCells=new Map();let complete=true;
                for(const r of l.runs.filter(r=>compact(r.text))){
                    const owners=cells.filter(c=>inside(r.bbox,c.source.bbox));
                    if(owners.length!==1){complete=false;break;}
                    const c=owners[0];observedCells.set(c,(observedCells.get(c)||'')+compact(r.text));
                }
                if(complete&&observedCells.size&&[...observedCells].every(([c,text])=>compact(c.text).includes(text)))continue;
            }
            const area=pdfFurnitureRegion(l.bbox,{...page,tables:original.tables||[]},l.text);
            let parent;
            if(area){
                if(!areas.has(area))areas.set(area,add(area,area,l.bbox));
                parent=areas.get(area).id;
            }
            const role=area||paragraphRole(l.text);
            const kind=/Heading|heading|chapterTitle/.test(role)?'heading':/^(목차|차례)$/.test(compact(l.text))?'toc':'paragraph';
            if(role==='caption'||role==='tableCaption')parent=add('caption','caption'+observation,l.bbox,{text:l.text,role}).id;
            const field=area==='footer'&&isPdfPageNumber(l.text);
            const p=add(kind,'line'+observation,l.bbox,{text:l.text,role,parent,area,field,unitOfObservation:'pdf-line'});
            p.textLayer=ordinal==null?'unavailable':'pdf';
            if(ordinal!=null)observeFont(p,l);
            if(!parent&&kind==='paragraph'){
                observations.set(i,p);
                blocks.push({kind,text:l.text,size:l.size||10,bold:l.bold,vertical:l.vertical,
                    source:{line:i,bbox:l.bbox,baseline:l.baseline}});
            }else blocks.push({kind:'boundary',source:{bbox:l.bbox}});
            if(field)add('pageNumber','number'+observation,l.bbox,{parent:p.id,text:l.text,area});
        }
        // Derive editable paragraphs from source geometry before running the HWPX writer.
        for(const obj of [...original.tables||[],...original.images||[]].filter(o=>o.kind!=='text-raster'))
            blocks.push({kind:'boundary',source:{bbox:obj.bbox}});
        blocks.sort((a,b)=>a.source.bbox[1]-b.source.bbox[1]);
        const merged=new Set();
        for(const group of pdfBodyParagraphs(blocks,page.widthPt-15)){
            const parts=(group.source.lines||[]).map(i=>observations.get(i)).filter(Boolean);
            if(parts.length<2)continue;
            const first=parts[0];
            first.source.fragments=parts.map(p=>({text:p.text,bbox:p.source.bbox}));
            if(parts.some(p=>p.textLayer==='unavailable'))first.textLayer='unavailable';
            first.source.bbox=group.source.bbox;first.text=group.text;first.unitOfObservation='inferred-paragraph';
            for(const extra of parts.slice(1))merged.add(extra);
        }
        if(merged.size){
            let write=0;
            for(const item of items)if(!merged.has(item))items[write++]=item;
            items.length=write;
        }
        const ocr=evidence?.pages?.find(p=>p.page===n);
        for(const group of pdfPictureInventory(original,ocr)){
            const item=add(group.kind,group.key,group.bbox,group.data);
            // A narrow PDF image can be an edge tile or a rule. Only strip groups
            // attributed to text by the independent geometry/OCR pass are body lines.
            if(group.kind!=='textRegion')continue;
            const reading=item.text?'ocr':'retained-raster';
            const marker=ocr?.rows?.find(r=>r.listMarker && r.sourceImageIds.some(id=>item.parts.some(p=>p.id===id)))?.listMarker;
            const requiresConfirmation=reading==='ocr'&& (!!(marker && !marker.after) || /[\d%‰℃㎎㎥㎾㎷㎜㎝]|(?:mg|mL|kW|kV|m³|ppm|MPa)\b/iu.test(item.text));
            const origin={kind:reading,...(marker?{listMarker:marker}:{}),...(evidence?.method?{method:evidence.method}:{}),requiresConfirmation,imageIds:item.parts.map(part=>part.id)};
            item.readingOrigin=origin;
            if(reading==='ocr')for(const owner of items.slice(pageStart)){
                if(!['paragraph','heading','cell','caption'].includes(owner.kind)||!inside(item.ocrBox,owner.source.bbox,3))continue;
                if(!compact(owner.text).includes(compact(item.text)))continue;
                owner.readingOrigin={...origin,requiresConfirmation:requiresConfirmation||!!owner.readingOrigin?.requiresConfirmation,
                    imageIds:[...new Set([...(owner.readingOrigin?.imageIds||[]),...origin.imageIds])]};
            }
        }
        for(const area of pdfFurniture({...original,images:original.images||[],tables:original.tables||[]})){
            const boxes=[...area.lines,...area.images,...area.fills,...area.paths,...area.tables].map(o=>o.bbox).concat(area.rules.map(ruleBox));
            if(!boxes.length)continue;
            const owner=areas.get(area.kind);
            if(!owner)continue;
            const ornaments=[...area.fills,...area.paths,...area.images].map(o=>o.bbox).concat(area.rules.map(ruleBox));
            if(ornaments.length)owner.source.decorationBbox=[Math.min(...ornaments.map(b=>b[0])),Math.min(...ornaments.map(b=>b[1])),
                Math.max(...ornaments.map(b=>b[2])),Math.max(...ornaments.map(b=>b[3]))];
            owner.source.bbox=[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
                Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
        }
        let headerBand;
        if(original.decorationFills?.length){
            const header=pdfFurniture({...original,tables:content.tables,images:original.images||[]}).find(a=>a.kind==='header');
            headerBand=headerTileBand(header);
            if(headerBand){
                const item=add('decoration','headerTileBand',headerBand.bbox,{
                    area:'header',basis:'continuous header shading',bandKey:headerBand.key});
                item.source.fragments=header.fills.map(f=>({bbox:f.bbox,color:f.color,operator:f.operator}));
            }
        }
        for(const o of ocr?.reviewItems||[])
            issues.push({code:'ocrReview',kind:'paragraph',source:{page:n,bbox:o.bbox},text:o.text,reasons:o.reasons});
        const regions=[...content.tables,...content.charts,...(original.images||[]),...(headerBand?[headerBand]:[])].map(o=>o.bbox);
        const shapes=[...(original.decorationLines||[]).map(ruleBox),...(original.decorationFills||[]).map(f=>f.bbox),...(original.vectorPaths||[]).map(f=>f.bbox)];
        const assigned=shapes.filter(b=>b&&(regions.some(r=>inside(b,r))||[...areas.values()].some(a=>inside(b,a.source.bbox)))).length;
        decorations.push({page:n,source:shapes.length,regionAssigned:assigned,unassigned:shapes.length-assigned});
        if(shapes.length>assigned)issues.push({code:'unassignedDecoration',source:{page:n},count:shapes.length-assigned});
        for(const warning of original.warnings||[])issues.push({code:'analyzerWarning',source:{page:n},message:warning});
    }
    return {schema:'hwpx-harness-content-inventory/1',format:'pdf',sourceSha256:pdf.source.sha256,pages,pageEvidence,items,decorations,issues,reportReady:false,supervisorAccepted:false};
}
