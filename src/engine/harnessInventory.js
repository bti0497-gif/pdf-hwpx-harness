import {reconcileOpticalLines} from './harnessOpticalReview.js';
import {filterObjectAppearance} from './harnessObjectAppearance.js';
import {compatibilityAudit} from './harnessCompatibility.js';
import {indexCandidate,compact} from './harnessNative.js';
import {inside} from './harnessPdfInventory.js';
import {compareDirect} from './harnessDirect.js';
import {auditRegionText} from './harnessRegionText.js';
import {headerTileBand} from './pdfTypesetting/headerTileBand.js';
import {engineHash} from './engineContract.js';
import {confirmedSourceObjects} from './harnessStructuralCorrespondence.js';
export {pdfInventory} from './harnessPdfInventory.js';

const textKinds=new Set(['paragraph','heading','toc']);
const groupBy=(values,key)=>{
    const groups=new Map();
    for(const item of values){const k=key(item);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(item);}
    return groups;
};
export async function nativeInventory(bytes){
    const {items,candidateSha256}=await indexCandidate(bytes);
    return {schema:'hwpx-harness-content-inventory/1',format:'hwpx',sourceSha256:candidateSha256,issues:[],items:items.map(i=>({
        ...i,id:candidateSha256+':'+i.key,source:i.address,classification:i.role||i.kind,basis:'hwpx-node',
        confidence:'observed',selection:'unreviewed',libraryMatch:null})),reportReady:false,supervisorAccepted:false};
}

// Repeat header/footer definitions on the inferred source-page timeline. Pagination in a layout engine is a separate check.
export function visiblePages(index){
    const rows=[],issues=[];
    const bySection=groupBy(index.items,i=>i.address.section);
    let number=0;
    for(const section of index.source.sections||[]){
        const items=bySection.get(section.section)||[];
        const definitions=items.filter(i=>['header','footer'].includes(i.kind));
        const policy=index.policies[section.section]||{};
        if(+policy.startNum?.page>0)number=+policy.startNum.page-1;
        for(const [sequence,page] of (section.sourcePages||[]).entries()){
            number++;
            const hide=sequence===0?policy.visibility||{}:{};
            const printed=index.source.sourcePages?.find(p=>p.number===page)?.printedPageNumber;
            const parity=number%2?'ODD':'EVEN';
            for(const area of ['header','footer']){
                if((area==='header'?hide.hideFirstHeader:hide.hideFirstFooter)==='1')continue;
                const applicable=definitions.filter(i=>i.area===area&&(!i.side||i.side==='BOTH'||i.side===parity)&&
                    (i.page==null||i.page<=page));
                const def=applicable.at(-1);
                if(def){
                    const subset=items.filter(i=>i.key===def.key||i.key.startsWith(def.key+'/'));
                    for(const i of subset){
                        if(i.kind==='pageNumber'&&hide.hideFirstPageNum==='1')continue;
                        const value={...i,page};
                        if(i.kind==='pageNumber')value.projectedNumber=number;
                        if(textKinds.has(i.kind)&&hide.hideFirstPageNum!=='1'){
                            const field=subset.find(f=>f.kind==='pageNumber'&&f.parent===i.key);
                            if(field&&(!field.format||field.format.type==='DIGIT')){
                                const formatted=(field.format?.prefixChar||'')+number+(field.format?.suffixChar||'');
                                value.displayText=i.text.slice(0,field.textOffset)+formatted+i.text.slice(field.textOffset);
                            }
                        }
                        rows.push(value);
                    }
                    if(printed==null&&def.side!=='BOTH')issues.push({code:'inferredPageParity',source:{page},address:def.address});
                }
            }
        }
    }
    rows.push(...index.items.filter(i=>!i.area));
    return {rows,issues};
}
const countTemplate=()=>({expected:0,linked:0,missing:0,duplicate:0,uneditable:0,unconfirmed:0,unexpected:0});
export async function verifyInventory(inventory,bytes,{direct,originalInventory,pixelHash,checkLineLayout,checkVisual,printedPdfBytes,pdfBytes,signal}={}){
    const index=await indexCandidate(bytes,{pixelHash}),pdf=inventory.format==='pdf';
    const {rows,issues:pageIssues}=pdf?visiblePages(index):{rows:index.items,issues:[]};
    const issues=[...(inventory.issues||[]),...pageIssues],counts={},links=[],found=new Map(),used=new Set(),ranges=new Map();
    if(pdf){
        if(index.source.source?.sha256!==inventory.sourceSha256)issues.push({code:'sourceBindingMismatch'});
        const mapped=new Set(rows.filter(i=>textKinds.has(i.kind)&&!i.area).map(i=>i.page));
        for(const row of rows)for(const page of row.hint?.sourcePages??[])mapped.add(page);
        for(const page of inventory.pages)if(!mapped.has(page))issues.push({code:'missingPageAddress',source:{page}});
    }
    const keys=groupBy(rows,i=>i.key),byPage=groupBy(rows,i=>i.page),children=groupBy(rows,i=>i.parent);
    // Cross-page text shares one physical address and one occupied range set.
    if(pdf)for(const row of rows)for(const page of row.hint?.sourcePages??[]){
        if(page===row.page||!inventory.pages.includes(page))continue;
        if(!byPage.has(page))byPage.set(page,[]);
        byPage.get(page).push(row);
    }
    const addr=(i,n)=>pdf&&!i.hint?.sourcePages?i.key+'@'+(n??''):i.key;
    const count=k=>(counts[k]??=countTemplate());
    const nativeCells=groupBy(rows.filter(i=>i.kind==='cell'),i=>i.parent+'/'+i.row+','+i.column);
    const bands=new Map();
    // A PDF title and its source line describe the same editable text. Resolve
    // both to one paragraph, using a fragment for adjacent, tabbed titles.
    const literalTitles=pdf&&index.details?.literalObjectTitles===true;
    const titleFragment=(row,box)=>[...row.hint?.fragments??[],row.hint].find(hint=>
        inside(box,hint?.bbox,.05)&&inside(hint?.bbox,box,.05));
    for(const item of inventory.items){
        signal?.throwIfAborted();
        const {kind,source}=item,n=source.page,c=count(kind);c.expected++;
        const parent=found.get(item.parent),page=byPage.get(n)||[];
        let candidates=[],range,problem,code;
        if(pdf&&item.parts){
            const parts=item.parts.map(p=>({...p,targets:page.filter(t=>t.kind==='picture'&&
                (t.sourceImage===p.id||kind==='textRegion'&&t.compositedTextStrips?.includes(p.id)||
                    kind==='picture'&&t.compositedFigureTiles?.includes(p.id)))}));
            let targets=[...new Set(parts.flatMap(p=>p.targets))];
            if(kind==='textRegion'&&item.text){
                targets=page.filter(t=>textKinds.has(t.kind)&&inside(item.ocrBox,t.hint?.bbox)&&compact(t.text).includes(compact(item.text)));
                if(targets.length!==1)problem='ocrTextBindingReview';
            }else if(parts.some(p=>p.targets.length!==1))problem=parts.some(p=>p.targets.length>1)?'duplicate':'missing';
            else if(kind==='textRegion'||item.imageKind==='text-raster'&&kind==='picture'&&
                !targets.every(t=>t.transparentRasterTile))problem='rasterTextNotEditable';
            if(!problem&&targets.some(t=>t.problem))problem='missingResource';
            const addresses=targets.map(t=>t.address);
            if(targets.length){
                links.push({id:item.id,address:addresses[0],addresses,status:problem?'review':'linked'});
                for(const t of targets)used.add(addr(t,n));
            }
            if(problem){
                c[problem==='missing'||problem==='duplicate'?problem:problem==='rasterTextNotEditable'?'uneditable':'unconfirmed']++;
                issues.push({code:problem,kind,id:item.id,source,candidates:addresses,
                    unresolvedParts:parts.filter(p=>p.targets.length!==1).map(p=>p.id)});
            }else c.linked++;
            continue;
        }
        if(!pdf){
            candidates=kind==='cell'?(nativeCells.get(item.parent+'/'+item.row+','+item.column)||[]):(keys.get(item.key)||[]);
        }else if(kind==='table')candidates=page.filter(t=>t.kind===kind&&t.sourceTable===item.sourceTable);
        else if(kind==='decoration'&&item.bandKey){
            if(!bands.has(item.bandKey)){
                const band=headerTileBand({fills:source.fragments});
                bands.set(item.bandKey,await engineHash(band.png()));
            }
            candidates=page.filter(t=>t.kind==='decoration'&&t.bandResource===bands.get(item.bandKey));
        }
        else if(kind==='picture'||kind==='graph')candidates=page.filter(t=>t.kind==='picture'&&t.sourceImage===item.sourceImage);
        else if(kind==='cell')candidates=(children.get(parent?.key)||[]).filter(t=>t.row===item.row&&t.column===item.column);
        else if(['header','footer','pageNumber'].includes(kind))candidates=page.filter(t=>t.kind===kind);
        else if(kind==='caption'&&literalTitles){
            candidates=page.filter(t=>{
                if(t.kind!=='paragraph'||t.area||t.hint?.page!==n)return false;
                const fragment=titleFragment(t,source.bbox);
                if(!fragment)return false;
                const text=[...compact(t.text)];
                return (fragment.range?text.slice(...fragment.range):text).join('')===compact(item.text);
            });
            if(candidates.length>1)code='ambiguousCaption';
        }
        else if(kind==='caption'){
            const exact=page.filter(t=>t.kind===kind&&compact(t.text)===compact(item.text));
            const title=compact(item.text).replace(/^\D*\d+(?:[-.]\d+)*/,'');
            candidates=exact.length?exact:page.filter(t=>t.kind===kind&&title&&compact(t.text).includes(title));
            if(candidates.length>1)code='ambiguousCaption';
        }
        else if(textKinds.has(kind)){
            const text=compact(item.text);
            let targets=page.filter(t=>textKinds.has(t.kind)&&(!item.area||t.area===item.area)&&
                (!item.parent?!t.area&&!t.container:parent&&(literalTitles&&t===parent||t.container===parent.key||t.key.startsWith(parent.key+'/'))));
            if(pdf&&!parent&&text==='<표계속>'&&source.bbox&&!targets.some(t=>compact(t.text)===text)){
                const tables=inventory.items.filter(i=>i.kind==='table'&&i.source.page===n&&i.source.bbox&&
                    i.source.bbox[1]>=source.bbox[3]&&i.source.bbox[1]-source.bbox[3]<18&&
                    Math.abs(i.source.bbox[0]-source.bbox[0])<3);
                const table=tables.length===1&&found.get(tables[0].id);
                if(table)targets=page.filter(t=>textKinds.has(t.kind)&&t.container?.startsWith(table.key+'/caption[')&&compact(t.text)===text);
            }
            const parts=targets.filter(t=>t.formulaLane&&t.hint?.formula?.part&&
                inside(source.bbox,t.hint.formula.part.bbox,.05)&&inside(t.hint.formula.part.bbox,source.bbox,.05))
                .sort((a,b)=>a.hint.formula.part.part-b.hint.formula.part.part);
            if(parts.length>1&&parts.every((t,i)=>t.hint.formula.part.part===i&&t.hint.formula.part.count===parts.length&&
                !t.problem&&!ranges.has(addr(t,n)))&&parts.map(t=>compact(t.text)).join('')===text){
                const segments=parts.map(t=>{
                    const value=compact(t.text),key=addr(t,n);
                    ranges.set(key,[[0,value.length]]);
                    used.add(key);
                    return {address:t.address,range:[0,[...value].length]};
                });
                links.push({id:item.id,address:parts[0].address,addresses:parts.map(t=>t.address),segments,status:'linked'});
                c.linked++;
                continue;
            }
            const positioned=targets.filter(t=>t.hint&&inside(source.bbox,t.hint.bbox)&&
                (item.area||t.hint.page==null||t.hint.page===n));
            if(positioned.length)targets=positioned;
            const cellParts=parent?.kind==='cell'&&text&&compact(parent.text)===text&&
                page.filter(t=>textKinds.has(t.kind)&&t.container===parent.key&&compact(t.text));
            if(cellParts?.length>1&&cellParts.map(t=>compact(t.text)).join('')===text&&
                cellParts.every(t=>!ranges.get(addr(t,n))?.length)){
                const segments=cellParts.map(t=>{
                    const value=compact(t.text),key=addr(t,n);
                    ranges.set(key,[[0,value.length]]);
                    used.add(key);
                    return {address:t.address,range:[0,[...value].length]};
                });
                const addresses=segments.map(segment=>segment.address);
                links.push({id:item.id,address:addresses[0],addresses,segments,tableCellAddress:parent.address,status:'linked'});
                c.linked++;
                continue;
            }
            // Match disjoint ranges of a native paragraph. The same occurrence cannot satisfy two source lines.
            const matches=[];
            for(const t of targets){
                const value=compact(item.field?t.displayText??t.text:t.text),usedRanges=ranges.get(addr(t,n))||[];
                if(!text){if(!value&&!used.has(addr(t,n)))matches.push({t,start:0});continue;}
                for(let at=value.indexOf(text);at>=0;at=value.indexOf(text,at+text.length)){
                    if(!usedRanges.some(([a,b])=>at<b&&a<at+text.length))matches.push({t,start:at});
                }
            }
            if(matches.length===1){
                const m=matches[0];candidates=[m.t];range=[m.start,m.start+text.length];
            }else if(matches.length>1){candidates=matches.map(m=>m.t);code='ambiguousText';}
            else if(item.source.fragments?.length&&item.source.fragments.every(f=>targets.some(t=>compact(t.text).includes(compact(f.text))))){
                code='paragraphSplit';candidates=targets.filter(t=>item.source.fragments.some(f=>compact(t.text).includes(compact(f.text))));
                const parts=item.source.fragments.map(fragment=>{
                    const expected=compact(fragment.text);
                    const matches=candidates.flatMap(t=>{
                        const dense=compact(t.text),start=dense.indexOf(expected),end=start+expected.length;
                        const placed=t.hint?.page===n&&[t.hint,...t.hint.fragments??[]].some(p=>
                            inside(fragment.bbox,p.bbox)&&inside(p.bbox,fragment.bbox));
                        return expected&&placed&&start>=0&&dense.indexOf(expected,start+1)<0 ? [{t,dense,start,end}] : [];
                    });
                    return matches.length===1?matches[0]:null;
                });
                if(parts.every(Boolean)&&parts.every(({t,start,end},index)=>
                    ![...(ranges.get(addr(t,n))??[]),...parts.slice(0,index).filter(p=>p.t===t).map(p=>[p.start,p.end])]
                        .some(([a,b])=>start<b&&a<end))){
                    const segments=parts.map(({t,dense,start,end})=>{
                        const key=addr(t,n);
                        if(!ranges.has(key))ranges.set(key,[]);
                        ranges.get(key).push([start,end]);
                        used.add(key);
                        return {address:t.address,range:[start,end].map(offset=>[...dense.slice(0,offset)].length)};
                    });
                    const addresses=[...new Set(segments.map(segment=>segment.address))];
                    links.push({id:item.id,address:addresses[0],addresses,segments,status:'linked'});
                    c.linked++;
                    continue;
                }
            }
            else if(item.field&&page.some(t=>t.kind==='pageNumber')){problem='dynamicFieldText';}
            else if(targets.length===1&&parent)candidates=targets;
        }
        if(candidates.length===1&&!code){
            const t=candidates[0];
            if(pdf&&kind==='caption'&&item.expectedOwnerId){
                const owner=inventory.items.find(i=>i.id===item.expectedOwnerId);
                const tableId=titleFragment(t,source.bbox)?.titleOwner?.tableId??t.hint?.titleOwner?.tableId;
                const targetOwner=literalTitles?page.find(i=>i.kind==='table'&&i.sourceTable===tableId):
                    page.find(i=>i.key===t.parent);
                if(owner?.sourceTable!==targetOwner?.sourceTable)problem='captionOwnerMismatch';
            }
            if(!pdf&&kind==='paragraph'&&item.parent&&parent&&t.parent!==parent.key)problem='parentMismatch';
            if((kind==='cell'||!pdf&&textKinds.has(kind)||pdf&&textKinds.has(kind)&&!range)&&compact(item.text)!==compact(t.text))problem='contentMismatch';
            if(kind==='table'&&(item.rows!==t.rows||item.columns!==t.columns))problem='tableDimensions';
            if(kind==='cell'&&(item.rowSpan!==t.rowSpan||item.colSpan!==t.colSpan))problem='mergeMismatch';
            if(!pdf&&textKinds.has(kind)&&item.text.normalize('NFC')!==t.text.normalize('NFC'))problem='contentMismatch';
            if(pdf&&kind==='caption'&&t.number){
                const expected=item.text.match(/(?:표|그림|사진)\s*(\d+(?:\s*[-.]\s*\d+)*)/);
                const sequence=expected?.[1].split(/[-.]/).at(-1);
                if(!sequence||Number(sequence)!==Number(t.number.value)||
                    (item.role==='tableCaption'?'TABLE':'PICTURE')!==t.number.type)problem='captionNumberMismatch';
            }
            if(!pdf&&kind==='picture'&&item.fileHash!==t.fileHash)problem='resourceMismatch';
            if(!pdf&&JSON.stringify(item.field)!==JSON.stringify(t.field))problem='fieldMismatch';
            if(!pdf&&item.side!==t.side)problem='parityMismatch';
            if(!pdf&&kind==='caption'&&item.number&&t.number&&JSON.stringify(item.number)!==JSON.stringify(t.number))problem='captionNumberMismatch';
            if(pdf&&kind==='heading'&&t.kind!=='heading')problem='headingWithoutStyle';
            if(pdf&&kind==='pageNumber'&&Number(item.text.match(/\d+/)?.[0])!==t.projectedNumber)problem='projectedNumberMismatch';
            if(t.problem)problem=t.problem;
            if(range){const k=addr(t,n);if(!ranges.has(k))ranges.set(k,[]);ranges.get(k).push(range);}
            if(pdf&&item.imageKind==='text-raster')problem='rasterTextNotEditable';
            used.add(addr(t,n));found.set(item.id,t);if(item.key)found.set(item.key,t);
            const matchedText=compact(item.field?t.displayText??t.text:t.text);
            const normalizedRange=range?.map(offset=>Array.from(matchedText.slice(0,offset)).length);
            links.push({id:item.id,address:t.address,...(normalizedRange?{normalizedRange}:{}),status:problem?'review':'linked'});
            if(problem){c[/manual|WithoutStyle|NotEditable|unsupported/i.test(problem)?'uneditable':'unconfirmed']++;
                issues.push({code:problem,id:item.id,kind,source,address:t.address});}
            else c.linked++;
        }else{
            const unresolved=code||problem||(candidates.length?'duplicate':pdf&&kind==='picture'&&item.imageKind==='text-raster'?'rasterRecognitionReview':'missing');
            c[unresolved==='missing'?'missing':unresolved==='duplicate'?'duplicate':'unconfirmed']++;
            issues.push({code:unresolved,kind,id:item.id,source,address:null,candidates:candidates.map(t=>t.address)});
        }
    }
    for(const t of rows){
        if(used.has(addr(t,t.page)))continue;
        // Generated blank host paragraphs are still represented in the reopened index; they contain no additional PDF content.
        if(pdf&&textKinds.has(t.kind)&&!t.text)continue;
        count(t.kind).unexpected++;
        issues.push({code:'unexpected',kind:t.kind,source:pdf?{page:t.page}:null,address:t.address});
    }
    const decorations=(inventory.decorations||[]).map(d=>{
        const nativeShapes=index.shapeCounts[d.page]||0;
        if(d.source!==nativeShapes)issues.push({code:'decorationCountDifference',source:{page:d.page},sourceCount:d.source,nativeShapes});
        return {...d,nativeShapes};
    });
    const independent=direct?compareDirect(direct,inventory.items,rows):null;
    if(independent){
        const linked=new Map(links.map(l=>[l.id,l]));
        for(const issue of independent.issues){
            const link=linked.get(issue.id);
            if(issue.code==='instancePixelMismatch'&&link?.status==='linked'){
                const kind=issue.kind||'picture';
                link.status='review';count(kind).linked--;count(kind).unconfirmed++;
            }
        }
    }
    if(pdf&&!independent)issues.push({code:'independentScanUnavailable'});
    let lineLayout;
    if(checkLineLayout){
        try {
            lineLayout=await checkLineLayout(bytes,signal);
            for(const page of lineLayout.pages)if(page.count)issues.push({code:'lineBoundsOverlap',page:page.page,count:page.count});
        } catch(error) {
            if(signal?.aborted)throw error;
            issues.push({code:'lineLayoutUnavailable'});
        }
    } else issues.push({code:'lineLayoutUnavailable'});
    const compatibility=compatibilityAudit(index,inventory,links);
    const reported=new Set(issues.map(i=>[i.code,i.address?.section,i.address?.offset].join('/')));
    issues.push(...compatibility.issues.filter(i=>!reported.has([i.code,i.address?.section,i.address?.offset].join('/'))));
    const visual=[];
    if(pdf&&checkVisual){
        for(const printed of printedPdfBytes?[undefined,printedPdfBytes]:[undefined]){
            try{
                const report=await checkVisual({pdfBytes,bytes,inventory,index,links,issues,lineLayout,signal,printedPdfBytes:printed});
                reconcileOpticalLines(report,inventory,index);
                filterObjectAppearance(report,inventory,index,links,direct);
                visual.push(report);
                for(const finding of report.findings)issues.push({code:'visual.'+finding.kind,id:finding.id,kind:finding.itemKind,
                    source:finding.source,address:finding.address,severity:'review',relatedItems:finding.related?.map(r=>r.id),renderer:report.renderer,output:finding.output});
                if(report.unverified.length)issues.push({code:'visualBindingsUnverified',count:report.unverified.length,renderer:report.renderer});
            }catch(error){signal?.throwIfAborted();issues.push({code:'visualAuditUnavailable',renderer:printed?'printed PDF':'RHWP'});}
        }
    }else if(pdf)issues.push({code:'visualAuditUnavailable',renderer:'RHWP'});
    const regionText=direct&&pdf?auditRegionText(direct,(originalInventory??inventory).items,inventory.items,rows,visual,links):null;
    if(regionText){
        const textIssues={characters:'characterMultiplicity',tokens:'numericUnitDelta'};
        independent.issues=independent.issues.filter(issue=>!Object.values(textIssues).includes(issue.code));
        for(const page of regionText.pages)
            for(const [key,code] of Object.entries(textIssues))
                if(Object.keys(page[key].missing).length||Object.keys(page[key].extra).length)
                    independent.issues.push({code,source:{page:page.page},basis:'outside-image-regions'});
    }
    for(const page of regionText?.pages??[])
        for(const region of page.regions.filter(item=>item.numbers?.reviewRequired))
            issues.push({code:'rasterQuantityReview',kind:'textRegion',id:region.references[0]??region.id,
                source:{page:region.page,bbox:region.bbox},address:region.addresses[0],
                expected:region.numbers.expected,actual:region.numbers.actual,corroborated:region.numbers.corroborated});
    const objectCorrespondence=pdf?confirmedSourceObjects({rows,counts,issues,sourceItems:inventory.items}):undefined;
    return {visual,compatibility,lineLayout,schema:'hwpx-harness-stage2/1',sourceSha256:inventory.sourceSha256,candidateSha256:index.candidateSha256,counts,links,issues,regionText,objectCorrespondence,
        decorations,independent,
        status:issues.length||independent?.issues.length?'review-required':'content-checked',reportReady:false,supervisorAccepted:false};
}
