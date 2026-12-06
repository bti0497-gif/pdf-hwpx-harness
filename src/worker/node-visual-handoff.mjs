import {createHash} from 'node:crypto';
import {createCanvas} from '@napi-rs/canvas';
const digest=b=>createHash('sha256').update(b).digest('hex');
// The host supplies the two local crops. Only validated pairs enter a future
// request. A replay is advisory and has no path to draft edits or approval.
export async function visualReviewInput(request,itemId,loadCrop){
    const matches=request.pairs.filter(p=>p.itemId===itemId);
    if(request.schema!=='hwpx-harness-visual-review/1'||matches.length!==1)throw Error('Invalid visual review item');
    const pair=matches[0],images=[];
    for(const region of [pair.source,pair.output]){
        const png=await loadCrop(region,request);
        if(!png||digest(png)!==region.pngSha256)throw Error('Visual crop has changed');
        images.push(png);
    }
    return {binding:{sourceSha256:request.sourceSha256,candidateSha256:request.candidateSha256,
        renderedSha256:request.renderedSha256,itemId,kind:pair.kind,sourceCrop:pair.source.pngSha256,outputCrop:pair.output.pngSha256},
        kind:pair.kind,images};
}
export function replayVisualResponse(input,response){
    const keys=Object.keys(input.binding);
    if(response?.schema!=='hwpx-harness-visual-response/1'||!keys.every(k=>response.binding?.[k]===input.binding[k])||
        !['confirm','dismiss','uncertain'].includes(response.verdict))throw Error('Visual review response does not match this pair');
    return {itemId:input.binding.itemId,verdict:response.verdict,advisory:true,reportReady:false,supervisorAccepted:false};
}

const pt=value=>value*.75;
const containingCell=(cells,[left,top,right,bottom])=>cells
    .filter(([l,t,r,b])=>l<=left+2&&r>=right-2&&t<=(top+bottom)/2&&b>=(top+bottom)/2)
    .sort((a,b)=>(a[2]-a[0])*(a[3]-a[1])-(b[2]-b[0])*(b[3]-b[1]))[0];
function nativeFrame(doc,page){
    const info=JSON.parse(doc.getPageInfo(page-1));
    return [pt(info.marginLeft),pt(info.marginTop+info.marginHeader),
        pt(info.width-info.marginRight),pt(info.height-info.marginBottom-info.marginFooter)];
}

function paragraphContext(document,region){
    const runs=page=>JSON.parse(document.getPageTextLayout(page-1)).runs.filter(run=>run.text?.trim()&&!run.headerFooter);
    const box=run=>[run.x,run.y,run.x+run.w,run.y+run.h].map(pt);
    const coverage=(a,b)=>Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]))*
        Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1]));
    const firstRuns=runs(region.page);
    const owner=firstRuns.reduce((best,run)=>coverage(box(run),region.bbox)>(best?coverage(box(best),region.bbox):0)?run:best,null);
    if(!owner||owner.cellPath?.length||!Number.isInteger(owner.secIdx)||!Number.isInteger(owner.paraIdx))return null;
    const bound=run=>!run.cellPath?.length&&run.secIdx===owner.secIdx&&
        (run.parentParaIdx??run.paraIdx)===(owner.parentParaIdx??owner.paraIdx);
    const fragments=[],anchors=[];
    for(let page=region.page;page<=Math.min(document.pageCount(),region.page+2);page++){
        const pageRuns=page===region.page?firstRuns:runs(page);
        const selected=pageRuns.filter(bound);
        if(!selected.length)break;
        const [bodyLeft,,bodyRight]=nativeFrame(document,page);
        // A preserved OCR line may be an adjacent native paragraph. Follow it
        // when the previous line fills the frame and its sentence is unfinished.
        for(let step=0;step<6;step++){
            const y=Math.max(...selected.map(run=>run.y));
            const last=selected.filter(run=>run.y===y).sort((a,b)=>a.x-b.x);
            const lead=last[0],tail=last.at(-1);
            if(/[.!?。！？]["'”’)]*\s*$/u.test(tail.text)||pt(tail.x+tail.w)<bodyRight-30)break;
            const next=pageRuns.filter(run=>run.secIdx===lead.secIdx&&run.paraIdx===lead.paraIdx+1&&!run.cellPath?.length)
                .sort((a,b)=>a.y-b.y||a.x-b.x);
            const first=next[0];
            if(!first||first.y-y<lead.h||first.y-y>2.6*lead.h||first.x-lead.x< -10||first.x-lead.x>40||
                first.fontFamily!==lead.fontFamily||Math.abs(first.fontSize-lead.fontSize)>1||first.bold!==lead.bold||
                /^\s*(?:[-–—•○◦※]|\d+[.)]\s|[<(]\s*(?:표|그림)\s*\d)/u.test(first.text))break;
            selected.push(...next);
        }
        const boxes=selected.map(box);
        const [left,top,right,bottom]=[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
            Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
        const sheet=JSON.parse(document.getPageInfo(page-1));
        const clamp=([l,t,r,b])=>[Math.max(0,l),Math.max(0,t),Math.min(pt(sheet.width),r),Math.min(pt(sheet.height),b)];
        fragments.push({page,bbox:clamp([Math.min(bodyLeft,left)-8,top-30,Math.max(bodyRight,right)+8,bottom+36])});
        anchors.push({page,bbox:clamp([Math.min(bodyLeft,left)-4,top-3,Math.max(bodyRight,right)+4,bottom+3])});
    }
    if(region.fragments?.some(required=>!fragments.some(({page,bbox})=>page===required.page&&
        bbox[0]<=required.bbox[0]&&bbox[1]<=required.bbox[1]&&bbox[2]>=required.bbox[2]&&bbox[3]>=required.bbox[3])))return null;
    return {fragments,anchors};
}

const pdfTextGeometry=new WeakMap();
async function pdfPageTextGeometry(pdf,page){
    let pages=pdfTextGeometry.get(pdf);
    if(!pages)pdfTextGeometry.set(pdf,pages=new Map());
    if(pages.has(page))return pages.get(page);
    const sheet=await pdf.doc.getPage(page);
    try{
        const {OPS}=await import('pdfjs-dist/legacy/build/pdf.mjs');
        const {pdfGraphics,pdfTextItems,recoverPdfTables}=await import('../engine/pdfStructure.js');
        const [ops,text]=await Promise.all([sheet.getOperatorList(),sheet.getTextContent()]);
        const view=sheet.getViewport({scale:1}),graphics=pdfGraphics(ops,OPS,view);
        const items=pdfTextItems(text,view,graphics.textPaints);
        const tables=recoverPdfTables(items,graphics,page).tables;
        const strips=graphics.images.filter(item=>item.kind==='text-raster');
        const rows=[];
        for(const {bbox,text:word} of [...items,...strips].sort((a,b)=>a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0])){
            const height=bbox[3]-bbox[1];
            if(height<2||height>42)continue;
            const row=rows.find(line=>Math.min(line.bbox[3],bbox[3])-Math.max(line.bbox[1],bbox[1])>=height*.7);
            if(!row){rows.push({bbox:[...bbox],words:[{x:bbox[0],word}]});continue;}
            row.bbox=[Math.min(row.bbox[0],bbox[0]),Math.min(row.bbox[1],bbox[1]),Math.max(row.bbox[2],bbox[2]),Math.max(row.bbox[3],bbox[3])];
            row.words.push({x:bbox[0],word});
        }
        const result={rows:rows.map(row=>({bbox:row.bbox,text:row.words.sort((a,b)=>a.x-b.x).map(entry=>entry.word??'').join(' ')})),
            cells:tables.flatMap(table=>table.cells.map(cell=>cell.bbox))};
        pages.set(page,result);
        return result;
    }finally{sheet.cleanup();}
}

export function completeTextRows(rows,bbox){
    const [left,top,right,bottom]=bbox;
    const height=bottom-top;
    const touches=row=>row.bbox[0]<right&&row.bbox[2]>left&&row.bbox[1]<bottom&&row.bbox[3]>top;
    let first=rows.findIndex(touches),last=rows.findLastIndex(touches);
    if(first<0)return bbox;
    const rightEdge=Math.max(right,...rows.filter(row=>row.bbox[1]>top-160&&row.bbox[3]<bottom+160&&
        Math.abs(row.bbox[0]-left)<30).map(row=>row.bbox[2]));
    const follows=(a,b)=>a&&b&&a.bbox[2]>=rightEdge-24&&!/[.!?。！？]["'”’)]*\s*$/u.test(a.text)&&
        !/^\s*(?:[-–—•○◦※]|\d+[.)]\s)/u.test(b.text)&&
        b.bbox[1]-a.bbox[3]>=0&&b.bbox[1]-a.bbox[1]<=height*2.4&&
        b.bbox[0]-a.bbox[0]>=-5&&b.bbox[0]-a.bbox[0]<=25&&
        Math.abs((b.bbox[3]-b.bbox[1])-(a.bbox[3]-a.bbox[1]))<=height*.45;
    for(let step=0;step<6&&first>0&&follows(rows[first-1],rows[first]);step++)first--;
    for(let step=0;step<6&&last+1<rows.length&&follows(rows[last],rows[last+1]);step++)last++;
    const selected=rows.slice(first,last+1).map(row=>row.bbox);
    return [Math.min(left,...selected.map(box=>box[0])),Math.min(top,...selected.map(box=>box[1])),
        Math.max(right,...selected.map(box=>box[2])),Math.max(bottom,...selected.map(box=>box[3]))];
}

async function textContext(region, pdf, native, drawable, followPage=true) {
    const [left,top,right,bottom]=region.bbox;
    const width=drawable.width/2,height=drawable.height/2;
    const fontLine=bottom-top, document=native?.document;
    let cell, line=region.bbox,frame=[0,0,width,height], stop=bottom+Math.max(140,fontLine*9);
    if(document){
        frame=nativeFrame(document,region.page);
        const {controls}=JSON.parse(document.getPageControlLayout(region.page-1));
        cell=containingCell(controls.filter(item=>item.type==='table'&&!item.headerFooter)
            .flatMap(item=>(item.cells??[]).map(cell=>[cell.x,cell.y,cell.x+cell.w,cell.y+cell.h].map(pt))),region.bbox);
        const {runs}=JSON.parse(document.getPageTextLayout(region.page-1));
        const hit=runs.find(run=>pt(run.y)<bottom&&pt(run.y+run.h)>top&&pt(run.x)<right&&pt(run.x+run.w)>left);
        if(Number.isInteger(hit?.paraIdx)){
            const paragraph=runs.filter(run=>run.secIdx===hit.secIdx&&run.paraIdx===hit.paraIdx&&
                JSON.stringify(run.cellPath??[])===JSON.stringify(hit.cellPath??[]));
            stop=Math.max(stop,...paragraph.map(run=>pt(run.y+run.h)+3));
        }
    } else if(pdf){
        const geometry=await pdfPageTextGeometry(pdf,region.page);
        cell=containingCell(geometry.cells,region.bbox);
        if(!cell)line=completeTextRows(geometry.rows,region.bbox);
    }
    const clamp=([l,t,r,b])=>[Math.max(0,l),Math.max(0,t),Math.min(width,r),Math.min(height,b)];
    if(cell){
        const [l,t,r,b]=cell;
        return {fragments:[{page:region.page,bbox:clamp([0,t-14,width,b+14])}],
            anchors:[{page:region.page,bbox:clamp([Math.min(l,left)-3,Math.min(t,top)-3,Math.max(r,right)+3,Math.max(b,bottom)+3])}]};
    }
    const [,bodyTop,,bodyBottom]=frame;
    const reachesBodyEnd=followPage&&!!document&&region.page<document.pageCount()&&bottom>=bodyBottom-Math.max(58,fontLine*4);
    const first={page:region.page,bbox:clamp([0,Math.min(line[1]-12,Math.max(bodyTop-2,top-Math.max(42,fontLine*3))),
        width,Math.max(line[3]+14,Math.min(bodyBottom+3,stop))])};
    const anchors=[{page:region.page,bbox:clamp([line[0]-5,line[1]-3,line[2]+5,line[3]+3])}];
    if(!reachesBodyEnd)return {fragments:[first],anchors};
    const next=nativeFrame(document,region.page+1);
    return {fragments:[first,{page:region.page+1,bbox:[0,next[1]-6,width,Math.min(next[3],next[1]+138)]}],anchors};
}

// Move advisory panel edges into the nearby interline whitespace. The actual
// anchor remains byte-for-byte identical and the blue marker stays inside it.
export function encloseTextPanel(box,canvas){
    const [,top,,bottom]=box,width=canvas.width,height=canvas.height;
    const ctx=canvas.getContext('2d');
    const gutter=(edge,dir)=>{
        const at=Math.max(0,Math.min(height-1,Math.round(edge*2))),from=dir<0?Math.max(0,at-56):at;
        const to=dir>0?Math.min(height,at+57):at+1;
        const pixels=ctx.getImageData(0,from,width,to-from).data;
        const rows=[];
        for(let y=0;y<to-from;y++){
            let ink=0;
            for(let x=0;x<width;x++){
                const i=(y*width+x)*4;
                if(pixels[i+3]>64&&pixels[i]+pixels[i+1]+pixels[i+2]<555)ink++;
            }
            rows.push(ink);
        }
        const floor=Math.min(...rows);
        for(let y=at-from;y>=1&&y<rows.length-1;y+=dir){
            if(rows[y-1]<=floor+2&&rows[y]<=floor+2&&rows[y+1]<=floor+2)return (from+y)/2;
        }
        return (dir<0?from:to)/2;
    };
    return [0,gutter(top,-1),width/2,gutter(bottom,1)];
}

export async function textReviewContext(region,{pdf,native,renderPage}){
    let geometry=native&&paragraphContext(native.document,region);
    if(!geometry){
        geometry={fragments:[],anchors:[]};
        for(const part of region.fragments??[region]){
            const ctx=await textContext(part,pdf,native,await renderPage(part.page),!region.fragments);
            geometry.fragments.push(...ctx.fragments);geometry.anchors.push(...ctx.anchors);
        }
    }
    const fragments=[];
    for(const fragment of geometry.fragments){
        fragments.push({page:fragment.page,bbox:encloseTextPanel(fragment.bbox,await renderPage(fragment.page))});
    }
    return {fragments,anchors:geometry.anchors};
}

export async function captionReviewContext(region,renderPage){
    const fragments=[];
    for(const fragment of region.fragments??[region]){
        const [left,top,right,bottom]=fragment.bbox;
        fragments.push({page:fragment.page,bbox:encloseTextPanel(
            [left,top-28,right,bottom+100],await renderPage(fragment.page))});
    }
    return {fragments,anchors:[]};
}

function contextPng(canvas){
    let image=canvas;
    try{
        for(let scale=Math.min(1,1600/Math.max(canvas.width,canvas.height));scale>=.3;scale*=.8){
            if(scale<1){
                image=createCanvas(Math.max(1,Math.floor(canvas.width*scale)),Math.max(1,Math.floor(canvas.height*scale)));
                image.getContext('2d').drawImage(canvas,0,0,image.width,image.height);
            }
            const png=image.toBuffer('image/png');
            if(image!==canvas)image.width=image.height=1;
            if(png.length<=2*1024*1024)return png;
        }
        return null;
    }finally{if(image!==canvas)image.width=image.height=1;}
}

// Production worker reports carry byte hashes and crop coordinates only.
// Recreate a requested pair in memory when the host has no artifacts directory.
export async function materializeVisualPair(request,itemId,{source,draft,print,reviewContext,pageCache}){
    if(digest(source)!==request.sourceSha256||digest(draft)!==request.candidateSha256||
        digest(print??draft)!==request.renderedSha256)throw Error('Visual document binding differs');
    const pair=request.pairs.find(p=>p.itemId===itemId);
    const {openVisualPdf,cropRegion,canvasFromPagePng}=await import('./node-visual-regions.mjs');
    const contexts=[];
    const verified=await visualReviewInput(request,itemId,async region=>{
        let pdf,native,canvas,crop,render,renderFresh,canvasPage;
        try{
            if(region===pair.source||print){
                pdf=await openVisualPdf(region===pair.source?source:print);
                renderFresh=pdf.render;
                render=async page=>{
                    const cached=region===pair.source&&pageCache?.get('pdf:'+request.sourceSha256+':'+page);
                    return cached?canvasFromPagePng(cached):renderFresh(page);
                };
            }else{
                const {readHwpxPackage}=await import('../engine/hwpxPackage.js');
                const {openNativePreview}=await import('./node-native-preview.mjs');
                const {renderVisualPage}=await import('./node-visual-layout.mjs');
                native=await openNativePreview(draft);
                const entries=readHwpxPackage(draft);
                renderFresh=page=>renderVisualPage(native.document,entries,page);
                render=page=>renderVisualPage(native.document,entries,page,undefined,{pageCache});
            }
            const renderPage=async page=>{
                if(canvas&&page===canvasPage)return canvas;
                if(canvas)canvas.width=canvas.height=1;
                canvasPage=page;
                return canvas=await render(page);
            };
            crop=await cropRegion(renderPage,region);
            let anchor=crop.toBuffer('image/png');
            if(pageCache&&digest(anchor)!==region.pngSha256){
                crop.width=crop.height=1;canvas.width=canvas.height=1;canvas=null;
                render=renderFresh;
                crop=await cropRegion(renderPage,region);
                anchor=crop.toBuffer('image/png');
            }
            if(reviewContext&&digest(anchor)===region.pngSha256){
                const {fragments,anchors}=reviewContext==='text'
                    ?await textReviewContext(region,{pdf,native,renderPage}):await captionReviewContext(region,renderPage);
                const wider={page:region.page,bbox:fragments[0].bbox,...(fragments.length>1?{fragments}:{})};
                // Mark only advisory context. Anchor pixels and their verified SHA stay intact.
                const context=await cropRegion(renderPage,wider,anchors);
                try {
                    const png=context&&contextPng(context);
                    if(png)contexts.push({...wider,pngBytes:png,sha256:digest(png)});
                } finally { if(context)context.width=context.height=1; }
            }
            return anchor;
        }finally{if(crop)crop.width=crop.height=1;if(canvas)canvas.width=canvas.height=1;native?.dispose();await pdf?.close();}
    });
    return {...verified,contexts};
}
