const midpoint = box => (box[0]+box[2])/2;
export const overlapBodyBoxes = (a,b) => Math.min(a[2],b[2])-Math.max(a[0],b[0])>1 &&
    Math.min(a[3],b[3])-Math.max(a[1],b[1])>1;
const bounds = boxes => [Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
    Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
const isCaption=b=>b.text && /^\s*[<〈\[(]?\s*그림\s*\d/u.test(b.text) && b.source?.bbox;
const captionOf=b=>({caption:b.text,captionSource:{...b,...b.source}});
const inside=(a,b)=>a[0]>=b[0]-1 && a[1]>=b[1]-1 && a[2]<=b[2]+1 && a[3]<=b[3]+1;

export function bindCellPictures(blocks,pictures) {
    const tables=blocks.filter(b=>b.kind==='table'&&!b.table.figureGrid);
    const owners=new Map(),rasterOwners=new Map(),consumed=new Set();
    for(const b of blocks){
        if(b.kind!=='picture'||b.images?.length!==1||b.caption||b.labels)continue;
        const image=b.images[0];
        if(!pictures[image.id]?.bytes)continue;
        if(image.kind==='figure'){
            const matches=tables.filter(t=>inside(image.bbox,t.table.bbox)).flatMap(t=>t.table.cells
                .filter(c=>c.bbox && !c.text.trim() && inside(image.bbox,c.bbox)).map(c=>({t,c})));
            if(matches.length!==1)continue;
            const {c}=matches[0];
            if(!owners.has(c))owners.set(c,[]);
            owners.get(c).push({block:b,image});
        }else if(image.kind==='text-raster'){
            const matches=tables.filter(t=>inside(image.bbox,t.table.bbox)).flatMap(t=>t.table.cells
                .filter(c=>c.bbox && inside(image.bbox,c.bbox)).map(c=>({t,c})));
            if(matches.length!==1)continue;
            const {c}=matches[0];
            if(!rasterOwners.has(c))rasterOwners.set(c,[]);
            rasterOwners.get(c).push({block:b,image});
        }
    }
    const replacements=new Map();
    for(const t of tables){
        let bound=false;
        const cells=t.table.cells.map(c=>{
            const row=owners.get(c),rasters=rasterOwners.get(c);
            let next=c;
            if(row?.length===1){
                bound=true;consumed.add(row[0].block);
                next={...next,bodyPicture:row[0].image};
            }
            if(rasters?.length){
                bound=true;
                for(const r of rasters)consumed.add(r.block);
                next={...next,cellRasters:rasters.map(r=>r.image)};
            }
            return next;
        });
        if(!bound)continue;
        const box=t.table.bbox;
        const hasBodyPic=cells.some(c=>c.bodyPicture);
        const caps=hasBodyPic?blocks.filter(b=>isCaption(b)&&!consumed.has(b)&&b.source.bbox[1]>=box[3]-1 &&
            b.source.bbox[1]-box[3]<45 && Math.abs(midpoint(box)-midpoint(b.source.bbox))<(box[2]-box[0])*.1 &&
            !blocks.some(o=>o!==b && o!==t && o.source?.bbox && overlapBodyBoxes(o.source.bbox,[box[0],box[3],box[2],b.source.bbox[1]]))):[];
        const cap=!t.caption && caps.length===1?caps[0]:null;
        if(cap)consumed.add(cap);
        replacements.set(t,{...t,table:{...t.table,cells},figureCaption:cap?captionOf(cap):null});
    }
    return blocks.filter(b=>!consumed.has(b)).map(b=>replacements.get(b)??b);
}

// Build a native row for side-by-side pictures. Join consecutive rows only
// under a common caption, with aligned columns and no intervening body text.
export function bodyFigureBands(pictures,blocks) {
    const rows=[];
    for(const item of [...pictures].sort((a,b)=>a.box[1]-b.box[1]||a.box[0]-b.box[0])){
        const previous=rows.at(-1);
        if(previous && Math.abs(previous.box[1]-item.box[1])<=4 &&
            !previous.items.some(p=>overlapBodyBoxes(p.box,item.box))){
            previous.items.push(item);
            previous.box=bounds([previous.box,item.box]);
        }else rows.push({items:[item],box:item.box});
    }
    for(const row of rows)row.items.sort((a,b)=>a.box[0]-b.box[0]);
    const claimed=new Set(), result=[];
    const captions=blocks.filter(isCaption);
    for(const row of rows){
        const box=row.box;
        // A short centred line immediately under a photo row is editable
        // panel text. Consume it only if the numbered caption confirms the group.
        const labels=blocks.filter(b=>b.kind==='paragraph' && b.text && !isCaption(b) && !b.pairedParagraph &&
            (b.flowLines?.length??1)===1 && b.source?.bbox && b.source.bbox[1]>=box[3]-1 &&
            b.source.bbox[1]-box[3]<=1.6*(b.size||10) && b.source.bbox[0]>=box[0]-1 &&
            b.source.bbox[2]<=box[2]+1 && Math.abs(midpoint(b.source.bbox)-midpoint(box))<(box[2]-box[0])*.14);
        row.label=labels.length===1?labels[0]:null;
        const matches=captions.filter(b=>{
            const c=b.source.bbox,gap=c[1]-box[3];
            return gap>=-1 && gap<=Math.max(45,Math.min(90,(box[3]-box[1])*.25)) &&
                Math.abs(midpoint(c)-midpoint(box))<=Math.max(8,(box[2]-box[0])*.09) &&
                !rows.some(other=>other!==row && overlapBodyBoxes(other.box,[box[0],box[3],box[2],c[1]])) &&
                !claimed.has(b) && !blocks.some(other=>other!==b && other!==row.label && other.kind!=='picture' &&
                    other.source?.bbox && overlapBodyBoxes(other.source.bbox,[box[0],box[3]+1,box[2],c[1]-1]));
        });
        let caption=row.items.length===1?row.items[0].caption:null;
        if(!caption && matches.length===1 && !row.items.some(p=>p.caption)){
            const block=matches[0];
            caption=captionOf(block);
            claimed.add(block);
        }
        const band={rows:[row],box,caption};
        if(caption && row.items.length>1){
            while(result.length){
                const prev=result.at(-1),last=prev.rows.at(-1),gap=band.box[1]-prev.box[3];
                if(prev.caption || prev.rows.length!==1 || last.items.length!==row.items.length ||
                    gap< -1 || gap>Math.min(45,(row.box[3]-row.box[1])*.33) ||
                    last.items.some((p,i)=>p.caption || Math.abs(p.box[0]-row.items[i].box[0])>3 || Math.abs(p.box[2]-row.items[i].box[2])>3) ||
                    blocks.some(b=>b!==last.label && b.kind!=='picture' && b.source?.bbox && overlapBodyBoxes(b.source.bbox,[box[0],prev.box[3],box[2],band.box[1]])))break;
                result.pop();band.rows.unshift(last);band.box=bounds([prev.box,band.box]);
            }
        }
        result.push(band);
    }
    for(const band of result)for(const row of band.rows){
        if(band.caption && row.label && row.label.source.bbox[3]<=band.caption.captionSource.bbox[1]+1)claimed.add(row.label);
        else row.label=null;
    }
    return {bands:result,claimed};
}

// Change only the outer positioning record. A table or a text box can itself
// contain positioned objects whose coordinate system must remain untouched.
export function anchorToParagraph(xml,topPt,leftPt) {
    return xml.replace(/<hp:pos\b[^>]*\/>/,pos=>pos.replace('flowWithText="0"','flowWithText="1"')
        .replace('vertRelTo="PAPER"','vertRelTo="PARA"').replace('horzRelTo="PAPER"','horzRelTo="COLUMN"')
        .replace(/vertOffset="(-?\d+)" horzOffset="(-?\d+)"/,(_,y,x)=>
            `vertOffset="${Number(y)-Math.round(topPt*100)}" horzOffset="${Number(x)-Math.round(leftPt*100)}"`));
}
