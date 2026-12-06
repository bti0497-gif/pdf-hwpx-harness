import {pdfFurnitureRegion} from './pdfRestoration.js';
import {isHancomTextStrip,rasterStripGroups} from './pdfRasterText.js';

const union=boxes=>[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
    Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
function abuts(a,b){
    if(a.kind!==b.kind || ![a,b].every(i=>Array.isArray(i.transform)&&Math.abs(i.transform[1])+Math.abs(i.transform[2])<.01))return false;
    if([0,3].some(k=>Math.sign(a.transform[k])!==Math.sign(b.transform[k])))return false;
    return [0,1].some(axis=>{
        const other=1-axis,x=a.bbox,y=b.bbox;
        return Math.abs(x[other]-y[other])<=.35 && Math.abs(x[other+2]-y[other+2])<=.35 &&
            Math.min(Math.abs(x[axis]-y[axis+2]),Math.abs(x[axis+2]-y[axis]))<=.35;
    });
}

export function tiledFigureBands(images){
    const strips=images.filter(im=>im.kind==='text-raster'&&im.bbox[2]-im.bbox[0]>=72&&im.bbox[3]-im.bbox[1]<=3.5);
    const bands=[];
    for(const strip of strips.sort((a,b)=>a.bbox[1]-b.bbox[1])){
        const band=bands.find(group=>{
            const previous=group.at(-1);
            return Math.abs(previous.bbox[3]-strip.bbox[1])<=.35&&abuts(previous,strip);
        });
        if(band)band.push(strip);else bands.push([strip]);
    }
    const joined=bands.filter(parts=>parts.length>=8&&parts.at(-1).bbox[3]-parts[0].bbox[1]>=48);
    const consumed=new Set(joined.flat());
    for(const photo of images.filter(im=>im.kind==='figure'&&im.pixelWidth)){
        const candidates=strips.filter(strip=>!consumed.has(strip)&&strip.pixelWidth===photo.pixelWidth&&
            Math.abs(strip.bbox[1]-photo.bbox[3])<=.35&&abuts({ ...photo,kind:strip.kind },strip)&&
            Math.abs(strip.transform?.[3])-(strip.bbox[3]-strip.bbox[1])>.35);
        if(candidates.length===1){
            joined.push([photo,candidates[0]]);
            consumed.add(candidates[0]);
        }
    }
    return joined
        .map(parts=>({...parts[0],bbox:union(parts.map(im=>im.bbox)),kind:'figure',tileParts:parts}));
}

export function pdfPictureInventory(page,evidence={}){
    const available=new Map((page.images||[]).map(im=>[im.id,im])),result=[];
    function take(kind,images,basis,props={}){
        if(!images.length)return;
        for(const im of images)available.delete(im.id);
        const parts=images.map(im=>({id:im.id,bbox:im.bbox,operator:im.operator}));
        result.push({kind,key:images[0].id,bbox:union(parts.map(p=>p.bbox)),data:{
            sourceImage:images[0].id,parts,basis,...props}});
    }
    for(const row of [...(evidence.rows||[]),...(evidence.reviewItems||[]).filter(r=>r.reasons.includes('unread'))]){
        const images=(row.sourceImageIds||[]).map(id=>available.get(id)).filter(Boolean);
        take('textRegion',images,'raster OCR strip group',{text:row.text||'',ocrBox:row.bbox});
    }
    for(const band of tiledFigureBands([...available.values()].filter(im=>!pdfFurnitureRegion(im.bbox,page))))
        take('picture',band.tileParts,'vertically tiled figure',{imageKind:'figure',area:null});
    if(!evidence.rows&&!evidence.reviewItems){
        // The first analysis tab has geometry before OCR. Old saved analyses
        // can lack pixel dimensions, so require an aligned group in that case.
        const candidates=[...available.values()].filter(im=>{
            if(im.kind!=='text-raster'||!im.transform||pdfFurnitureRegion(im.bbox,page))return false;
            if(im.pixelWidth&&im.pixelHeight)return isHancomTextStrip(im,im.pixelWidth,im.pixelHeight);
            const h=im.bbox[3]-im.bbox[1];
            return h>=8&&h<=25&&Math.abs(im.transform[1])+Math.abs(im.transform[2])<.1;
        });
        for(const {images,box} of rasterStripGroups(candidates)){
            const density=images.every(im=>isHancomTextStrip(im,im.pixelWidth,im.pixelHeight));
            const aligned=images.length>1&&box[2]-box[0]>=4*(box[3]-box[1])&&
                images.every((im,i)=>i===0||im.bbox[0]>=images[i-1].bbox[2]-.35);
            if(density||aligned)take('textRegion',images,density?'source pixel density and strip height':'aligned raster strip candidates',
                {ocrBox:box,text:'',recognition:'pending'});
        }
    }
    for(const im of page.images||[]){
        if(!available.has(im.id))continue;
        const area=pdfFurnitureRegion(im.bbox,page);
        const group=[im];available.delete(im.id);
        for(const member of group)for(const next of available.values()){
            if(pdfFurnitureRegion(next.bbox,page)===area&&abuts(member,next)){
                group.push(next);available.delete(next.id);
            }
        }
        const kind=area?'decoration':'picture';
        take(kind,group,area?area+' image decoration':group.length>1?'contiguous aligned tile edges':'individual placement',{
            imageKind:im.kind,area});
    }
    return result;
}
