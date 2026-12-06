import {compact} from './harnessNative.js';

// Full paragraph crops can include ink from adjacent lines. Restrict a second
// reading to the actual source strips, and require complete transcription of
// both the source paragraph and its reopened native paragraph before clearing it.
export function reconcileOpticalLines(report,inventory,index){
    if(!report.reviewCounts||!report.reviewRequest)return;
    const src=new Map(inventory.items.map(i=>[i.id,i]));
    const addr=a=>a.section+':'+a.offset;
    const native=new Map(index.items.map(i=>[addr(i.address),i]));
    const pending=report.findings.flatMap(f=>[f,...f.related||[]]);
    const all=[...pending,...report.information];
    const byParagraph=Map.groupBy(all.filter(r=>r.address&&r.itemKind==='textRegion'&&r.metrics?.witness?.confidence>=85&&
        ['ocrQuantity','ocrTextReview','ocrCorroborated'].includes(r.kind)&&compact(r.metrics.witness.text)===compact(src.get(r.id)?.text)),
        r=>r.source.page+'/'+addr(r.address));
    const cleared=new Set();
    for(const f of pending){
        delete f.related;
        if(f.kind!=='differentText'||f.itemKind!=='paragraph'||!f.address||f.metrics?.textBasis==='rendered-heading')continue;
        const item=src.get(f.id),images=new Set(item?.readingOrigin?.imageIds||[]);
        if(!images.size||compact(item.text)!==compact(native.get(addr(f.address))?.text))continue;
        const lines=(byParagraph.get(f.source.page+'/'+addr(f.address))||[]).filter(r=>
            src.get(r.id)?.readingOrigin?.imageIds.every(id=>images.has(id))).sort((a,b)=>a.source.bbox[1]-b.source.bbox[1]||a.source.bbox[0]-b.source.bbox[0]);
        const covered=new Set(lines.flatMap(r=>src.get(r.id).readingOrigin.imageIds));
        if(lines.length<2||covered.size!==images.size||compact(lines.map(r=>r.metrics.witness.text).join(''))!==compact(item.text))continue;
        report.counts[f.kind]--;
        // Required number checks stay on the source lines that contain them.
        f.kind='ocrCorroborated';f.severity='reference';f.metrics.witnessItems=lines.map(r=>r.id);
        report.counts[f.kind]=(report.counts[f.kind]||0)+1;
        report.referenceCounts[f.kind]=(report.referenceCounts[f.kind]||0)+1;
        report.information.push(f);cleared.add(f.id);
    }
    report.reviewRequest.pairs=report.reviewRequest.pairs.filter(p=>!cleared.has(p.itemId));
    report.findings=[];report.reviewCounts={};
    const byEdit=new Map();
    for(const f of pending.filter(f=>!cleared.has(f.id))){
        const key=f.reading&&f.address&&JSON.stringify([f.source.page,addr(f.address),f.kind]);
        const previous=key&&byEdit.get(key);
        if(previous){(previous.related??=[]).push(f);continue;}
        if(key)byEdit.set(key,f);
        report.findings.push(f);
        report.reviewCounts[f.kind]=(report.reviewCounts[f.kind]||0)+1;
    }
}
