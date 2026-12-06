import {createHash} from 'node:crypto';
import {availableParallelism} from 'node:os';
import {openNativePreview} from './node-native-preview.mjs';
import {openVisualPdf,cropPoints,cropBounds,cropRegion,compareRegions,canvasFromPagePng,pixelsPerPoint} from './node-visual-regions.mjs';
import {visualLayout,union} from './node-visual-layout.mjs';
import {opticalWitness} from './node-visual-ocr.mjs';
import {judgeVisual,ocrReviewKind} from './node-visual-decision.mjs';
const sha=data=>createHash('sha256').update(data).digest('hex');
const addressKey=a=>a.section+':'+a.offset;
const normalized=s=>(s||'').normalize('NFC').replace(/\s/gu,'');
function rangeText(text,range){
    const chars=Array.from(text.normalize('NFC')),indices=chars.flatMap((c,i)=>/\s/u.test(c)?[]:[i]);
    return chars.slice(indices[range[0]],indices[range[1]-1]+1).join('');
}
const areaKinds=new Set(['header','footer']);
const kinds=new Set(['paragraph','heading','toc','table','cell','picture','graph','caption','textRegion','header','footer']);
const informative=new Set(['similar','positionOnly','insufficientInk']);
const pad=(b,p)=>[b[0]-p,b[1]-p,b[2]+p,b[3]+p];
const sameBox=(a,b)=>a&&b&&a.every((v,i)=>Math.abs(v-b[i])<1);
function cachePages(render,{pixels=28_000_000,pages=Infinity}={}){
    const cache=new Map(),failed=new Map();
    let used=0, renders=0, hits=0, peak=0, renderMs=0;
    function remove(key){
        const canvas=cache.get(key);used-=canvas.width*canvas.height;
        canvas.width=canvas.height=1;cache.delete(key);
    }
    return {async get(n){
        if(failed.has(n))throw failed.get(n);
        if(cache.has(n)){
            const canvas=cache.get(n);cache.delete(n);cache.set(n,canvas);hits++;return canvas;
        }
        const started=performance.now();
        try{
            const canvas=await render(n);renders++;
            const size=canvas.width*canvas.height;
            while(cache.size&&(cache.size>=pages||used+size>pixels))remove(cache.keys().next().value);
            cache.set(n,canvas);used+=size;peak=Math.max(peak,used);return canvas;
        }catch(error){failed.set(n,error);throw error;}
        finally{renderMs+=performance.now()-started;}
    },stats(){return {renders,hits,peakPixels:peak,renderMs:Math.round(renderMs)};},clear(){for(const key of cache.keys())remove(key);}};
}
export async function checkVisualReview({pdfBytes,bytes,inventory,index,links,issues,lineLayout,signal,printedPdfBytes,saveCrop,onProgress,preliminaryBaseline=false,
    renderCache, witnessCache, pageCache, sourcePixels, textRepairReuse, observationRun}){
    const started=performance.now();
    const pdf=await openVisualPdf(pdfBytes);
    const workers=inventory.pages.length>=40?Math.max(2,Math.min(6,Math.floor(availableParallelism()/2))):2;
    const witness=opticalWitness(signal,witnessCache,workers);
    const pending=[];
    let pendingPixels=0;
    let preview,print,sourcePages,outputPages,layout,startedDraftRendering=false;
    const renderedDraft = new Set();
    const draftPageCount=()=>print?print.doc.numPages:layout.infos.length;
    const markDraftRendered=page=>{
        if(renderedDraft.has(page))return;
        renderedDraft.add(page);
        onProgress?.({stage:'render-draft',current:renderedDraft.size,total:draftPageCount()});
    };
    try{
        if(!printedPdfBytes)preview=await openNativePreview(bytes);
        const provisional=preliminaryBaseline&&preview&&inventory.pages.length>=40&&preview.document.pageCount()!==inventory.pages.length&&lineLayout;
        const pageSizes=new Map();
        if(provisional)for(const page of inventory.pages){
            signal?.throwIfAborted();
            const view=(await pdf.doc.getPage(page)).getViewport({scale:pixelsPerPoint});
            pageSizes.set(page,[Math.ceil(view.width),Math.ceil(view.height)]);
        }
        layout=preview&&visualLayout(preview.document,bytes,index,signal,{svgCacheBytes:renderCache?.pages?0:64*1024*1024,pageCache,
            singlePageSheets:inventory.pages.length>=40,prefetch:!provisional,textRepairReuse,
            onPageRendered:markDraftRendered,cacheTextPages:!!observationRun});
        const byId=new Map(links.map(l=>[l.id,l]));
        const byAddress=new Map(index.items.map(i=>[addressKey(i.address),i]));
        const bySourceId=new Map(inventory.items.map(i=>[i.id,i]));
        const hints=Map.groupBy(index.items.filter(i=>i.hint),i=>i.hint.page??i.page);
        const bindingIssues=Map.groupBy(issues,i=>i.id);
        let printIndex;
        if(printedPdfBytes){print=await openVisualPdf(printedPdfBytes,true);printIndex=await (await import('./node-visual-print.mjs')).printedRegions(print,printedPdfBytes,index,signal);}
        const observations=[],counts={},requests=[],unverified=[],pendingFurniture=[],unbound=[],votes=new Map();
        const locate=(item,addresses)=>{
            if(printIndex)return addresses.flatMap(a=>printIndex.locate(byAddress.get(addressKey(a))));
            return addresses.flatMap(a=>layout.regions(a));
        };
        const misses=(i,reason)=>unverified.push({id:i.id,page:i.source.page,bbox:i.source.bbox,reason});
        for(const item of inventory.items){
            if(!kinds.has(item.kind)||!item.source.bbox)continue;
            const link=byId.get(item.id),sourcePage=item.source.page;
            let addresses=link?.addresses||(link?[link.address]:[]);
            if(!addresses.length){
                // Text may have changed; identify it by the writer's original
                // block placement, never by proximity on the rendered page.
                const match=(hints.get(sourcePage)||[]).filter(n=>sameBox(n.hint.bbox,item.source.bbox));
                if(match.length===1)addresses=[match[0].address];
            }
            if(areaKinds.has(item.kind)||!print&&areaKinds.has(item.area)){pendingFurniture.push({item,addresses});continue;}
            const native=addresses.length===1&&byAddress.get(addressKey(addresses[0]));
            const whole=normalized(native?.text),needle=normalized(item.text);
            const owner=bySourceId.get(item.parent);
            const cellLink=owner?.kind==='cell'&&byId.get(owner.id);
            const wholeCell=cellLink?.status==='linked'&&sameBox(owner.source.bbox,item.source.bbox)&&normalized(owner.text)===needle;
            let range;
            if(native&&needle&&whole!==needle&&whole.includes(needle)){
                const fragment=native.hint?.fragments?.find(f=>sameBox(f.bbox,item.ocrBox||item.source.bbox));
                const at=whole.indexOf(needle);
                const unique=whole.indexOf(needle,at+1)<0?[...whole.slice(0,at)].length:null;
                range=fragment?.range||link?.normalizedRange||(unique==null?null:[unique,unique+[...needle].length]);
                if(!range||[...whole].slice(...range).join('')!==needle||print){misses(item,'subrangeWithoutInkBounds');continue;}
            }
            let hits=link?.segments&&!print?link.segments.flatMap(segment=>layout.regions(segment.address,segment.range)):
                range?layout.regions(native.address,range):locate(item,addresses);
            if(!hits.length&&wholeCell&&link?.tableCellAddress&&
                addressKey(link.tableCellAddress)===addressKey(cellLink.address))
                hits=locate(owner,[cellLink.address]);
            if(!hits.length&&wholeCell&&native?.container&&
                native.container===byAddress.get(addressKey(cellLink.address))?.key&&whole===needle)
                hits=locate(owner,[cellLink.address]);
            if(!hits.length){
                if(!print&&(!addresses.length||(bindingIssues.get(item.id)||[]).some(i=>i.code==='missing')))unbound.push(item);
                else misses(item,'noRenderedRegion');
                continue;
            }
            const pages=[...new Set(hits.map(h=>h.page))];
            const fragments=pages.length>1?pages.sort((a,b)=>a-b).map(page=>({page,bbox:pad(union(hits.filter(h=>h.page===page).map(h=>h.box)),1)})):null;
            const page=pages[0],first=hits[0];
            if(!item.area && !item.parent){
                const key=sourcePage+':'+page;votes.set(key,(votes.get(key)||0)+1);
            }
            // Source cell observations have the grid box, not a glyph box. Use
            // the same grid extent on the other side only for the complete cell.
            let box=fragments?fragments[0].bbox:wholeCell&&first.cellBox?first.cellBox:union(hits.map(h=>h.box));
            const targetText=link?.segments?.map(segment=>
                rangeText(byAddress.get(addressKey(segment.address))?.text??'',segment.range)).join(' ') ??
                (range?rangeText(native.text,range):native?.text);
            let headingText;
            if(!range && (item.kind==='heading'||native?.kind==='heading'||Number.isInteger(native?.outline)) &&
                hits.every(h=>typeof h.renderedText==='string')){
                headingText=hits.map(h=>(h.label?.text||'')+h.renderedText).join('');
                const labels=hits.filter(h=>h.label);
                if(labels.length && !fragments)box=union([box,...labels.map(h=>h.label.box)]);
                if(fragments)for(const f of fragments)
                    f.bbox=union([f.bbox,...labels.filter(h=>h.page===f.page).map(h=>h.label.box)]);
            }
            observations.push({item,page,box,fragments,addresses,target:first.target,targetText,headingText});

        }
        const anchored=Map.groupBy(observations.filter(o=>!o.item.area&&!o.item.parent&&o.item.source.bbox),o=>o.item.source.page);
        for(const item of unbound){
            const problems=bindingIssues.get(item.id)||[];
            const alternatives=problems.flatMap(p=>p.candidates||[]);
            if(alternatives.length>1){
                const unique=new Map(alternatives.map(a=>[addressKey(a),a]));
                const candidates=[...unique.values()].filter(a=>normalized(byAddress.get(addressKey(a))?.text)===normalized(item.text));
                const boxes=candidates.flatMap(a=>layout.regions(a));
                if(candidates.length>=2&&boxes.length===candidates.length&&new Set(boxes.map(b=>b.page)).size===1){
                    observations.push({item,page:boxes[0].page,box:union(boxes.map(b=>b.box)),addresses:candidates,duplicate:true});
                    continue;
                }
            }
            // When an entire output node is missing, project its expected region
            // only between two surviving neighbours with consistent translations.
            const bbox=item.source.bbox,anchors=anchored.get(item.source.page)||[];
            const near=anchors.filter(o=>Math.abs(o.item.source.bbox[0]-bbox[0])<24);
            const above=near.filter(o=>o.item.source.bbox[3]<=bbox[1]).sort((a,b)=>b.item.source.bbox[3]-a.item.source.bbox[3])[0];
            const below=near.filter(o=>o.item.source.bbox[1]>=bbox[3]).sort((a,b)=>a.item.source.bbox[1]-b.item.source.bbox[1])[0];
            if(!above||!below||above.page!==below.page||!problems.some(p=>p.code==='missing')){misses(item,'noBoundNode');continue;}
            const delta=o=>[o.box[0]-o.item.source.bbox[0],o.box[1]-o.item.source.bbox[1]];
            const a=delta(above),b=delta(below);
            if(a.some((v,i)=>Math.abs(v-b[i])>3)){misses(item,'neighbourOffsetsDiffer');continue;}
            observations.push({item,page:above.page,box:bbox.map((v,i)=>v+(a[i%2]+b[i%2])/2),
                addresses:[],projected:true});
        }
        for(const {item,addresses} of pendingFurniture){
            // Use body anchors to associate the repeated header/footer instance
            // with a rendered page. Multiple plausible pages remain unverified.
            if(printIndex){
                const candidates=[...votes].filter(([key])=>key.startsWith(item.source.page+':')).sort((a,b)=>b[1]-a[1]);
                const page=Number(candidates[0]?.[0].split(':')[1]);
                const band=printIndex.furniture.get(page+':'+item.kind);
                if(!addresses.length||!band||candidates[0]?.[1]===candidates[1]?.[1]){misses(item,'printedFurniturePageUncertain');continue;}
                const useShape=item.source.decorationBbox&&band.decoration;
                observations.push({item,page,addresses,box:useShape||band.box,sourceBox:useShape?item.source.decorationBbox:null,band:true});
                continue;
            }
            const matches=layout.infos.map((info,i)=>({page:i+1,info,n:votes.get(item.source.page+':'+(i+1))||0}))
                .filter(v=>v.n&&addresses.some(a=>a.section==='Contents/section'+v.info.sectionIndex+'.xml')).sort((a,b)=>b.n-a.n);
            if(!matches.length||matches[1]?.n===matches[0].n){misses(item,'repeatedFurniturePageUncertain');continue;}
            const {page,info}=matches[0],decoration=item.source.decorationBbox;
            const kind=item.area||item.kind,active=layout.activeFurniture(page,kind);
            if(!active){misses(item,'inactiveFurnitureBinding');continue;}
            if(item.area){
                const line=layout.furnitureLine(active,page,item);
                if(!line){misses(item,'noRenderedFurnitureLine');continue;}
                const expected=addresses.map(a=>byAddress.get(addressKey(a))).filter(Boolean);
                const originalNumber=index.source.sourcePages?.find(p=>p.number===item.source.page)?.printedPageNumber;
                const paritySwitch=Number.isInteger(originalNumber)&&originalNumber%2!==info.pageNumber%2&&
                    active.side!=='BOTH'&&expected.some(i=>i.address.section===active.address.section&&i.container!==active.key&&
                    normalized(i.text)===normalized(item.text)&&byAddress.get(addressKey(i.address))?.area===active.area);
                observations.push({item,page,box:line.box,addresses:[line.native.address],targetText:line.native.text,paritySwitch});
                continue;
            }
            const box=layout.furniture(active.address,page,!!decoration);
            if(!box){misses(item,'inactiveFurnitureBinding');continue;}
            const middle=info.height*.75/2,wrongEdge=kind==='footer'?box[3]<middle:box[1]>middle;
            observations.push({item,page,box,addresses:[active.address],band:true,sourceBox:decoration,wrongEdge});
        }
        const initialCacheHits=pageCache?.hits??0;
        const initialDiskHits=pageCache?.diskHits??0;
        const sourceKey=page=>'pdf:'+inventory.sourceSha256+':'+page;
        async function renderSource(page){
            const key=sourceKey(page);
            const pixels=inventory.pages.length>=40?sourcePixels:null;
            const retained=pixels?.get(key);
            if(retained)return retained;
            const cached=pageCache?.get(key);
            const canvas=await (cached?canvasFromPagePng(cached):pdf.render(page));
            if(pageCache&&!cached)pageCache.set(key,canvas.toBuffer('image/png'));
            pixels?.remember(key,canvas);
            return canvas;
        }
        sourcePages=cachePages(renderSource,renderCache);
        outputPages=cachePages(async page=>{
            if(!startedDraftRendering){
                startedDraftRendering=true;
                onProgress?.({stage:'render-draft',current:0,total:draftPageCount()});
            }
            const canvas=await (print?print.render(page):layout.render(page));
            markDraftRendered(page);
            return canvas;
        },renderCache);
        const sourceProofs=new Map(),draftProofs=new Map();
        async function pageProof(page,key,pages,proofs){
            if(!proofs.has(page)){
                let png=key&&pageCache?.get(key);
                if(png)proofs.set(page,'png:'+sha(png));
                else{
                    const canvas=await pages.get(page);
                    png=key&&pageCache?.get(key);
                    proofs.set(page,png?'png:'+sha(png):'pixels:'+observationRun.canvasDigest(canvas));
                }
            }
            return proofs.get(page);
        }
        const comparisonStarted=performance.now();
        const sourcePngs=new Map(),draftPngs=new Map();
        let encoded=0,pngHits=0,pngMs=0,pixelMs=0;
        async function describe(c,loc,cache){
            const key=JSON.stringify(loc);
            if(cache.has(key)){pngHits++;return {...loc,pngSha256:cache.get(key)};}
            const started=performance.now(),png=c.toBuffer('image/png'),digest=sha(png);
            await saveCrop?.(digest,png);
            pngMs+=performance.now()-started;encoded++;
            cache.set(key,digest);
            return {...loc,pngSha256:digest};
        }
        const findings=[],information=[],locations=[];
        const pageCount=print?print.doc.numPages:layout.infos.length;
        const placementVotes=new Map(),positionErrors=[];
        const overlaps=new Map((lineLayout?.pages||[]).map(p=>[p.page,p.samples]));
        let checked = 0;
        let deferred=0;
        const outSha=print?sha(printedPdfBytes):index.candidateSha256;
        function unavailable(item,error){
            signal?.throwIfAborted();
            // A failed render or evidence sink is observable, never a pass.
            if(error?.code==='ENOSPC'||error?.code==='EACCES')throw error;
            misses(item,'regionRenderUnavailable');
        }
        async function publish(record){
            const {a,b,item,source,page,box,addresses,band,duplicate,projected,sourceBox,fragments,targetText,paritySwitch,headingText,
                srcBox,output,native,result,reading,observation,witnessEvidence}=record;
            let crops=observation?.cached?.crops;
            try{
                if(reading){
                    const observed=await reading;
                    signal?.throwIfAborted();
                    const target=targetText??native?.text;
                    if(observed){
                        witnessEvidence?.save(observed);
                        result.metrics.witness={text:observed.text,confidence:observed.confidence};
                        const marker=item.readingOrigin.listMarker?.after;
                        const witnessed=marker && target?.startsWith(marker) ?
                            observed.text.replace(/^[ㅇ○◦●](?=\s)/u,marker) : observed.text;
                        if(observed.confidence>=85&&normalized(witnessed)&&normalized(witnessed)===normalized(target)&&
                            normalized(target)===normalized(item.text)){
                            result.kind=item.readingOrigin.requiresConfirmation?ocrReviewKind(item.text,target,witnessed):'ocrCorroborated';
                            result.severity=item.readingOrigin.requiresConfirmation?'review':'reference';
                        }
                    }
                }
                if(!observation?.cached && headingText!=null && normalized(headingText)!==normalized(item.text)){
                    result.kind='differentText';result.severity='review';
                    result.metrics.textBasis='rendered-heading';
                    result.metrics.renderedText=headingText;
                }
                if(!observation?.cached&&paritySwitch&&result.kind==='differentText'){
                    result.kind='furnitureParity';result.severity='reference';result.metrics.activeDefinition='alternate';
                }
                if(!observation?.cached&&(bindingIssues.get(item.id)||[]).some(issue=>issue.code==='captionOwnerMismatch')){
                    result.kind='captionOwnerMismatch';result.severity='review';
                }
                if(!projected && addresses.length) locations.push({id:item.id,kind:item.kind,
                    source:{page:source.page,bbox:sourceBox||source.bbox},
                    output:{page,bbox:box,...(fragments?{fragments}:{})},addresses,
                    status:duplicate?'duplicate':result.kind==='missing'?'inkUnconfirmed':'located'});
                const entry={id:item.id,kind:result.kind,itemKind:item.kind,source:{page:source.page,bbox:srcBox},
                    output,severity:result.severity,address:addresses[0],basis:projected?'bracketedMissingNode':duplicate?'multipleBoundNodes':band?'boundFurnitureBand':'boundNode',metrics:result.metrics};
                if(informative.has(result.kind)){
                    counts[result.kind]=(counts[result.kind]||0)+1;
                    if(result.kind!=='similar')information.push(entry);
                    if(!observation?.cached)observation?.save({result});
                    return;
                }
                if(result.severity==='reference'){
                    information.push(entry);counts[result.kind]=(counts[result.kind]||0)+1;
                    if(!observation?.cached)observation?.save({result});
                    return;
                }
                if(!crops){
                    crops=[(await describe(a,entry.source,sourcePngs)).pngSha256,(await describe(b,entry.output,draftPngs)).pngSha256];
                    observation?.save({result,crops});
                }
                requests.push({itemId:item.id,kind:result.kind,quantityBound:result.kind==='ocrQuantity',
                    source:{...entry.source,pngSha256:crops[0]},output:{...entry.output,pngSha256:crops[1]}});
                if(item.readingOrigin)entry.reading=item.readingOrigin.kind;
                findings.push(entry);counts[result.kind]=(counts[result.kind]||0)+1;
            }catch(error){unavailable(item,error);}
            finally{if(a)a.width=a.height=1;if(b)b.width=b.height=1;}
        }
        observations.sort((a,b)=>a.item.source.page-b.item.source.page||a.page-b.page);
        for(const {item,page,box,addresses,target,band,duplicate,projected,sourceBox,wrongEdge,fragments,targetText,paritySwitch,headingText} of observations){
            signal?.throwIfAborted();
            const source=item.source,srcBox=pad(sourceBox||source.bbox,1),outBox=pad(box,1);
            if (checked++ % 25 === 0) onProgress?.({stage:'visual-compare',current:checked-1,total:observations.length});
            let a,b;
            try{
                const output={page,bbox:outBox,...(fragments?{fragments}:{})};
                const native=addresses.length===1&&byAddress.get(addressKey(addresses[0]));
                const displaced=Math.abs(source.bbox[0]-box[0])>3||Math.abs(source.bbox[1]-box[1])>3||page!==inventory.pages.indexOf(source.page)+1;
                const collision=!print&&target&&(overlaps.get(page)||[]).some(s=>(!s.boxes||s.boxes.some(b=>Math.min(box[2],b[2]*.75)>Math.max(box[0],b[0]*.75)&&Math.min(box[3],b[3]*.75)>Math.max(box[1],b[1]*.75)))&&[s.first,s.second].some(e=>
                    e.section===target.sectionIndex&&e.para===target.paragraphIndex&&JSON.stringify(e.cell||[])===JSON.stringify(target.cellPath||[])));
                let observation,sourceEvidence;
                if(provisional&&!collision){
                    const [width,height]=pageSizes.get(source.page)??[];
                    const valid=cropBounds(width,height,srcBox)&&(fragments??[output]).every(fragment=>{
                        const info=layout.infos[fragment.page-1];
                        return info&&cropBounds(Math.ceil(info.width*.75*pixelsPerPoint),Math.ceil(info.height*.75*pixelsPerPoint),fragment.bbox);
                    });
                    if(!valid){misses(item,'clippedEmptyRegion');continue;}
                }else{
                    if(observationRun&&!provisional){
                        const outputDigests=[];
                        for(const fragment of fragments??[output])
                            outputDigests.push(await pageProof(fragment.page,layout.outputKey(fragment.page),outputPages,draftProofs));
                        const sourceProof=await pageProof(source.page,sourceKey(source.page),sourcePages,sourceProofs);
                        sourceEvidence=[inventory.sourceSha256,source.page,sourceProof];
                        observation=observationRun.observation(sourceEvidence,
                            outputDigests,[item,srcBox,output,native?.text,native?.characterBold,native?.sizePt,collision,displaced,wrongEdge,
                                band,duplicate,projected,headingText,targetText,paritySwitch,
                                (bindingIssues.get(item.id)||[]).some(issue=>issue.code==='captionOwnerMismatch')]);
                    }
                    if(!observation?.cached){
                        a=cropPoints(await sourcePages.get(source.page),srcBox);
                        b=await cropRegion(outputPages.get,output);
                        if(!a||!b){misses(item,'clippedEmptyRegion');continue;}
                    }
                }
                if(!fragments&&!projected&&!duplicate&&!item.area&&!item.parent&&source.bbox){
                    const key=source.page+':'+page;
                    placementVotes.set(key,(placementVotes.get(key)||0)+1);
                    positionErrors.push({id:item.id,sourcePage:source.page,page,dx:box[0]-source.bbox[0],dy:box[1]-source.bbox[1]});
                }
                if(provisional&&!collision){deferred++;continue;}
                const pixelStarted=performance.now();
                let result=observation?.cached?.result,reading,witnessEvidence;
                const sourceWitness=JSON.stringify([inventory.sourceSha256,source.page,srcBox]);
                if(result?.metrics?.witness){
                    witness.remember(sourceWitness,result.metrics.witness);
                }else if(!result){
                    const pixel=compareRegions(a,b,{text:!!item.text,ocr:item.readingOrigin?.kind==='ocr',intersects:collision,displaced});
                    pixelMs+=performance.now()-pixelStarted;
                    if(projected&&pixel.kind!=='missing'){misses(item,'unboundRegionContainsInk');continue;}
                    if(duplicate&&pixel.kind!=='similar'&&pixel.kind!=='positionOnly')pixel.kind='extraOrDuplicate';
                    if(band&&pixel.kind==='appearanceDifference')pixel.kind='furnitureDifference';
                    result=judgeVisual(item,native?{...native,text:targetText??native.text}:null,pixel,{wrongEdge,displaced});
                    if(result.kind==='differentText'&&item.readingOrigin?.method==='windows-korean-ocr'){
                        if(sourceEvidence)witnessEvidence=observationRun.witness(sourceEvidence,srcBox);
                        const prior=witnessEvidence?.cached;
                        if(prior)witness.remember(sourceWitness,prior);
                        reading=witness.read(a,sourceWitness).catch(()=>null);
                    }
                }
                const pixels=a&&b?a.width*a.height+b.width*b.height:0;
                pendingPixels+=pixels;
                pending.push({a,b,pixels,item,source,page,box,addresses,band,duplicate,projected,sourceBox,fragments,targetText,paritySwitch,headingText,
                    srcBox,output,native,result,reading,observation,witnessEvidence});
                a=b=null;
            }catch(error){unavailable(item,error);}
            finally{if(a)a.width=a.height=1;if(b)b.width=b.height=1;}
            // Preserve report ordering and bound the number of crops retained while OCR runs.
            while(pending.length>=8||pendingPixels>6_000_000||pending.length&&!pending[0].reading){
                const next=pending.shift();
                pendingPixels-=next.pixels;
                await publish(next);
            }
        }
        while(pending.length)await publish(pending.shift());
        signal?.throwIfAborted();
        if(witness.stats().failures===0)observationRun?.commit();
        const referenceCounts={};
        for(const entry of information)referenceCounts[entry.kind]=(referenceCounts[entry.kind]||0)+1;
        onProgress?.({stage:'visual-compare',current:checked,total:observations.length});
        const layoutEvidence={pageCount,positionErrors,correspondence:[...placementVotes].map(([key,anchors])=>{
            const [sourcePage,page]=key.split(':').map(Number);
            return {sourcePage,page,anchors};
        })};
        const elapsed=performance.now();
        return {reviewCounts:{},referenceCounts,renderer:print?'Hancom printed PDF':'RHWP 0.8.7',dpi:144,counts,findings,information,unverified,locations,layoutEvidence,
            ...(deferred?{provisionalBaseline:{deferred,collisionUnavailable:unverified.some(item=>item.reason==='regionRenderUnavailable')}}:{}),
            timing:{observations:checked,deferred,totalMs:Math.round(elapsed-started),prepareMs:Math.round(comparisonStarted-started),
                comparisonMs:Math.round(elapsed-comparisonStarted),sourceCache:sourcePages.stats(),draftCache:outputPages.stats(),
                ...(observationRun?{observationReuse:observationRun.stats()}:{}),
                ...layout?.stats(),revisionPageCacheHits:(pageCache?.hits??0)-initialCacheHits,diskHits:(pageCache?.diskHits??0)-initialDiskHits,
                pixelMs:Math.round(pixelMs),png:{encoded,hits:pngHits,ms:Math.round(pngMs)},witness:witness.stats()},
            reviewRequest:{schema:'hwpx-harness-visual-review/1',sourceSha256:inventory.sourceSha256,candidateSha256:index.candidateSha256,
                renderedSha256:outSha,pairs:requests,reportReady:false,supervisorAccepted:false}};
    }finally{
        sourcePages?.clear();outputPages?.clear();await layout?.clear();preview?.dispose();await witness.close();
        for(const {a,b} of pending){a.width=a.height=1;b.width=b.height=1;}
        await print?.close();await pdf.close();
    }
}
