import {compact} from './harnessNative.js';
import {runningFieldComparison} from './harnessPageFields.js';
import {quantityMatches,locatedQuantityMatches,collapsePdfOverprints,physicalTextRuns} from './harnessDirect.js';

const textKinds=new Set(['paragraph','heading','toc']);
const validBox=box=>Array.isArray(box)&&box.length===4&&box.every(Number.isFinite)&&box[0]<box[2]&&box[1]<box[3];
const inside=(box,region,pad=.75)=>validBox(box)&&validBox(region)&&box.every((value,i)=>i<2?value>=region[i]-pad:value<=region[i]+pad);
const closeBox=(a,b)=>inside(a,b,2)&&inside(b,a,2);
const addressKey=address=>address&&`${address.section}:${address.offset}`;
const quantityKeys=text=>[...quantityMatches(text)].map(m=>m[0].replace(/\s+/gu,' ').trim());
const normalizedQuantities=text=>[...locatedQuantityMatches(text)].map(match=>compact(match[0]));
function withoutQuantities(text){
    text=text.normalize('NFC');
    let result='',end=0;
    for(const match of quantityMatches(text)){
        result+=text.slice(end,match.index);
        end=match.index+match[0].length;
    }
    return [...compact(result+text.slice(end))];
}

function multiset(values){
    const counts=new Map();
    for(const value of values)counts.set(value,(counts.get(value)||0)+1);
    return counts;
}
function delta(source,target){
    const a=multiset(source),b=multiset(target);
    const diff=(x,y)=>Object.fromEntries([...x].filter(([key,n])=>n>(y.get(key)||0)).map(([key,n])=>[key,n-(y.get(key)||0)]));
    return {source:Object.fromEntries(a),candidate:Object.fromEntries(b),missing:diff(a,b),extra:diff(b,a)};
}
function matchCount(expected,actual){
    // OCR observations are individual strip groups. A long or malformed
    // transcription remains reviewable without an unbounded edit-distance pass.
    if(expected.length*actual.length>1_000_000)return 0;
    const row=new Uint32Array(actual.length+1);
    for(const ch of expected){
        let previous=0;
        for(let i=0;i<actual.length;i++){
            const diagonal=previous;
            previous=row[i+1];
            row[i+1]=ch===actual[i]?diagonal+1:Math.max(row[i],row[i+1]);
        }
    }
    return row.at(-1);
}

export function textEvidenceItems(snapshot){
    return snapshot.items.map(i=>({...i.facts,id:i.itemId,kind:i.facts.observedKind??i.kind,
        source:{page:i.sources[0]?.pdf?.page,bbox:i.facts.ocrBox??i.sources[0]?.pdf?.bbox}}));
}

function auditPage(page,sourceRows,transcripts,native,written,quantityWitness,linked,links,locations){
    const raster=sourceRows.filter(i=>i.kind==='textRegion');
    const pictures=sourceRows.filter(i=>i.kind==='picture'||i.kind==='graph');
    const areaFor=box=>raster.find(i=>inside(box,i.ocrBox??i.source.bbox,2))??pictures.find(i=>inside(box,i.source.bbox));
    const ocrByPart=new Map(transcripts.flatMap(i=>(i.parts??[]).map(part=>[part.id,i])));
    const areas=new Map(raster.map(region=>[region.id,{region,expected:[...new Set((region.parts??[])
        .map(part=>ocrByPart.get(part.id)).filter(Boolean))],segments:[]}]));
    const sourceCells=sourceRows.filter(item=>item.kind==='cell');
    const nativeCells=new Map(written.filter(item=>item.kind==='cell').map(item=>[addressKey(item.address),item]));
    const cellTranscripts=new Map();
    for(const expected of transcripts){
        const textLink=linked.get(expected.id);
        if(!textLink)continue;
        const box=expected.ocrBox??expected.source.bbox;
        const area=areaFor(box);
        if(!areas.has(area?.id))continue;
        const owners=sourceCells.filter(cell=>inside(box,cell.source.bbox,2));
        if(owners.length!==1)continue;
        const [cell]=owners, reopened=nativeCells.get(linked.get(cell.id));
        if(!reopened)continue;
        const values=cellTranscripts.get(textLink)??[];
        values.push({expected,cell,reopened,area});
        cellTranscripts.set(textLink,values);
    }
    const seenTranscripts=new Set();
    const layer=native.map(node=>{
        const text=(node.displayText??node.text).normalize('NFC');
        const points=[...text],indices=points.flatMap((ch,i)=>/\s/u.test(ch)?[]:[i]);
        const remove=new Set();
        const fragments=node.hint?.page===page.page ? node.hint.fragments??[] : [];
        function assign(area,start,end){
            if(!area||start<0||end>points.length||start>=end||points.slice(start,end).some((_,i)=>remove.has(start+i)))return;
            for(let i=start;i<end;i++)remove.add(i);
            areas.get(area.id)?.segments.push({text:points.slice(start,end).join(''),address:node.address});
        }
        for(const fragment of fragments){
            const [start,end]=fragment.range??[];
            if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end>indices.length||start>=end)continue;
            assign(areaFor(fragment.bbox),indices[start],indices[end-1]+1);
        }
        if(!fragments.length&&node.hint?.page===page.page){
            const area=areaFor(node.hint.bbox);
            if(closeBox(node.hint.bbox,area?.ocrBox??area?.source.bbox))assign(area,0,points.length);
            const dense=indices.map(i=>points[i]).join('');
            for(const claim of cellTranscripts.get(addressKey(node.address))??[]){
                if(node.container!==claim.reopened.key||!closeBox(node.hint.bbox,claim.cell.source.bbox))continue;
                const needle=compact(claim.expected.text),offset=dense.indexOf(needle);
                if(!needle||offset<0||dense.indexOf(needle,offset+1)!==-1)continue;
                const start=[...dense.slice(0,offset)].length,end=start+[...needle].length;
                assign(claim.area,indices[start],indices[end-1]+1);
            }
        }
        return {...node,displayText:points.map((ch,i)=>remove.has(i)?' ':ch).join('')};
    });
    const outside=page.texts.filter(t=>!areaFor(t.bbox));
    const fields=runningFieldComparison(outside,sourceRows,layer,written);
    const header=sourceRows.find(item=>item.kind==='header')?.source.bbox;
    const isHeader=box=>inside(box,header,3);
    const visible=collapsePdfOverprints(outside,isHeader);
    const glyphs=page.glyphs&&collapsePdfOverprints(page.glyphs.filter(glyph=>!areaFor(glyph.bbox)),isHeader).texts;
    const sequence=rows=>[...compact(rows.map(row=>row.text).join(''))].sort().join('');
    const useGlyphs=glyphs?.length>0&&sequence(glyphs)===sequence(visible.texts);
    const cellOf=box=>{
        const containing=sourceCells.filter(cell=>inside(box,cell.source.bbox,1));
        return containing.length===1?containing[0].id:null;
    };
    const painted=runningFieldComparison(physicalTextRuns(useGlyphs?glyphs:visible.texts,cellOf),sourceRows,layer,written);
    const visibleChars=runningFieldComparison(visible.texts,sourceRows,layer,written);
    const visibleText={characters:delta([...compact(visibleChars.source)],[...compact(visibleChars.target)]),
        geometry:useGlyphs?'glyphs':'pdf-text-runs',
        tokens:delta(painted.sourceRuns.flatMap(normalizedQuantities),painted.targetRuns.flatMap(normalizedQuantities)),overprints:visible.overprints};
    const quantityPositions=[];
    const writtenText=new Map(layer.map(node=>[addressKey(node.address),node]));
    const renderedText=new Map(native.map(node=>[addressKey(node.address),node]));
    for(const item of sourceRows){
        if(!textKinds.has(item.kind)||item.field||!item.source.bbox||typeof item.text!=='string')continue;
        if((item.source.fragments??[item.source]).some(fragment=>areaFor(fragment.bbox)))continue;
        const expected=normalizedQuantities(item.text);
        if(!expected.length)continue;
        const link=links.get(item.id),location=locations.get(item.id);
        const segments=link?.segments??(link?.address?[{address:link.address,range:link.normalizedRange}]:[]);
        const parts=segments.map(({address,range})=>{
            const key=addressKey(address),target=writtenText.get(key);
            if(!target)return null;
            if(!range)return target.displayText;
            const rendered=[...(renderedText.get(key)?.text??'').normalize('NFC')];
            const withoutRaster=[...target.displayText];
            const indices=rendered.flatMap((ch,index)=>/\s/u.test(ch)?[]:[index]);
            if(range[1]>indices.length)return null;
            return withoutRaster.slice(indices[range[0]],indices[range[1]-1]+1).join('');
        });
        const located=location?.status==='located'&&parts.length>0&&parts.every(part=>part!==null);
        quantityPositions.push({id:item.id,source:item.source,expected,addresses:segments.map(segment=>segment.address),
            output:location?.output,status:located?'compared':'unconfirmed',
            quantities:located?delta(expected,normalizedQuantities(parts.join(' '))):undefined});
    }
    const regions=[];
    for(const {region,expected,segments} of areas.values()){
        const unique=expected.filter(i=>!seenTranscripts.has(i.id));
        for(const i of unique)seenTranscripts.add(i.id);
        const reference=unique.map(i=>i.text).join('\n'),actual=segments.map(i=>i.text).join('\n');
        const source=withoutQuantities(reference),target=withoutQuantities(actual);
        const numbers=quantityKeys(reference),observed=quantityKeys(actual);
        // Agreement with an independent optical witness contributes to the
        // numeric metric. Even corroborated readings still require user review.
        const corroborated=unique.flatMap(i=>quantityWitness.get(i.id)??[]);
        const expectedTokens=multiset(corroborated.map(compact)),writtenTokens=multiset(observed.map(compact));
        const tokenMatches=[...expectedTokens].reduce((n,[key,count])=>n+Math.min(count,writtenTokens.get(key)??0),0);
        const matched=matchCount(source,target)+tokenMatches;
        const total=Math.max(source.length,target.length)+corroborated.length;
        regions.push({id:region.id,page:page.page,bbox:region.ocrBox??region.source.bbox,
            references:unique.map(i=>i.id),addresses:segments.map(i=>i.address),sourceCharacters:source.length,
            draftCharacters:target.length,matched,compared:total,quality:reference&&total?matched/total:0,
            numbers:numbers.length||observed.length?{expected:numbers,actual:observed,corroborated,matched:tokenMatches,reviewRequired:true}:undefined});
    }
    return {page:page.page,characters:delta([...compact(fields.source)],[...compact(fields.target)]),
        tokens:delta(quantityKeys(fields.source),quantityKeys(fields.target)),visibleText,quantityPositions,regions};
}

export function auditRegionText(raw,originalItems,recoveredItems,written,visual=[],links=[]){
    const original=Map.groupBy(originalItems,i=>i.source.page);
    const recovered=Map.groupBy(recoveredItems.filter(i=>i.kind==='textRegion'&&i.readingOrigin?.kind==='ocr'&&compact(i.text)),i=>i.source.page);
    const output=Map.groupBy(written,i=>i.page);
    const witnesses=new Map();
    const expected=new Map(recoveredItems.map(i=>[i.id,i]));
    const byId=new Map(links.map(link=>[link.id,link]));
    const locations=new Map(visual.find(r=>r.renderer==='RHWP 0.8.7')?.locations?.map(row=>[row.id,row]));
    const linked=new Map(links.filter(link=>link.status==='linked'&&(!link.addresses||link.addresses.length===1))
        .map(link=>[link.id,addressKey(link.address)]));
    for(const report of visual.filter(r=>r.renderer==='RHWP 0.8.7'))
        for(const row of [...report.findings.flatMap(i=>[i,...i.related??[]]),...report.information]){
            const item=expected.get(row.id),witness=row.metrics?.witness;
            if(item?.kind!=='textRegion'||!witness||witness.confidence<85||compact(witness.text)!==compact(item.text))continue;
            witnesses.set(row.id,quantityKeys(witness.text));
        }
    const pages=raw.map(page=>{
        const rows=output.get(page.page)??[];
        return auditPage(page,original.get(page.page)??[],recovered.get(page.page)??[],
            rows.filter(i=>textKinds.has(i.kind)),rows,witnesses,linked,byId,locations);
    });
    return {schema:'hwpx-harness-region-text/1',pages};
}
