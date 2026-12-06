import {zlibSync,unzlibSync} from 'fflate';

const PNG_SIG=Uint8Array.of(137,80,78,71,13,10,26,10);
const crcTable=Uint32Array.from({length:256},(_,n)=>{
    let c=n;
    for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;
    return c>>>0;
});

function crc32(bytes) {
    let c=0xffffffff;
    for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);
    return (c^0xffffffff)>>>0;
}

function pngChunk(type,data) {
    const out=new Uint8Array(12+data.length),view=new DataView(out.buffer);
    view.setUint32(0,data.length);
    for(let i=0;i<4;i++)out[4+i]=type.charCodeAt(i);
    out.set(data,8);
    view.setUint32(8+data.length,crc32(out.subarray(4,8+data.length)));
    return out;
}

const paeth=(a,b,c)=>{
    const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
    return pa<=pb&&pa<=pc?a:pb<=pc?b:c;
};

export function decodePngRgba(bytes) {
    if(!(bytes instanceof Uint8Array)||bytes.length<33)return null;
    for(let i=0;i<8;i++)if(bytes[i]!==PNG_SIG[i])return null;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    let pos=8,width=0,height=0,bitDepth=0,colorType=-1,interlace=-1;
    const idatParts=[];
    while(pos+12<=bytes.length){
        const len=view.getUint32(pos);
        const type=String.fromCharCode(bytes[pos+4],bytes[pos+5],bytes[pos+6],bytes[pos+7]);
        const start=pos+8,end=start+len;
        if(end+4>bytes.length)return null;
        const payload=bytes.subarray(start,end);
        if(type==='IHDR'){
            if(len!==13)return null;
            width=view.getUint32(start);height=view.getUint32(start+4);
            bitDepth=payload[8];colorType=payload[9];interlace=payload[12];
            if(!width||!height||bitDepth!==8||![0,2,4,6].includes(colorType)||payload[10]!==0||payload[11]!==0||interlace!==0)return null;
        }else if(type==='IDAT'){
            idatParts.push(payload);
        }else if(type==='IEND'){
            break;
        }
        pos=end+4;
    }
    if(!width||!height||!idatParts.length)return null;
    const bpp=colorType===0?1:colorType===2?3:colorType===4?2:4;
    const stride=width*bpp;
    const totalIdat=idatParts.reduce((s,p)=>s+p.length,0);
    const compressed=new Uint8Array(totalIdat);
    let offset=0;
    for(const p of idatParts){compressed.set(p,offset);offset+=p.length;}
    let raw;
    try{raw=unzlibSync(compressed);}catch{return null;}
    if(raw.length<height*(stride+1))return null;
    const scanlines=new Uint8Array(height*stride);
    for(let y=0;y<height;y++){
        const f=raw[y*(stride+1)],src=y*(stride+1)+1,dst=y*stride,prev=(y-1)*stride;
        for(let x=0;x<stride;x++){
            const val=raw[src+x];
            const a=x>=bpp?scanlines[dst+x-bpp]:0;
            const b=y>0?scanlines[prev+x]:0;
            const c=y>0&&x>=bpp?scanlines[prev+x-bpp]:0;
            let decoded=val;
            if(f===1)decoded=(val+a)&255;
            else if(f===2)decoded=(val+b)&255;
            else if(f===3)decoded=(val+((a+b)>>1))&255;
            else if(f===4)decoded=(val+paeth(a,b,c))&255;
            else if(f!==0)return null;
            scanlines[dst+x]=decoded;
        }
    }
    if(colorType===6)return {width,height,rgba:scanlines};
    const rgba=new Uint8Array(width*height*4);
    for(let i=0,n=width*height;i<n;i++){
        const o=i*4;
        if(colorType===0){const g=scanlines[i];rgba[o]=g;rgba[o+1]=g;rgba[o+2]=g;rgba[o+3]=255;}
        else if(colorType===2){const s=i*3;rgba[o]=scanlines[s];rgba[o+1]=scanlines[s+1];rgba[o+2]=scanlines[s+2];rgba[o+3]=255;}
        else{const s=i*2;rgba[o]=scanlines[s];rgba[o+1]=scanlines[s];rgba[o+2]=scanlines[s];rgba[o+3]=scanlines[s+1];}
    }
    return {width,height,rgba};
}

export function encodePngRgba(rgba,width,height) {
    const stride=width*4,raw=new Uint8Array(height*(stride+1));
    for(let y=0;y<height;y++){
        raw[y*(stride+1)]=0;
        raw.set(rgba.subarray(y*stride,(y+1)*stride),y*(stride+1)+1);
    }
    const ihdr=new Uint8Array(13),view=new DataView(ihdr.buffer);
    view.setUint32(0,width);view.setUint32(4,height);ihdr[8]=8;ihdr[9]=6;
    const pieces=[PNG_SIG,pngChunk('IHDR',ihdr),pngChunk('IDAT',zlibSync(raw)),pngChunk('IEND',new Uint8Array(0))];
    const out=new Uint8Array(pieces.reduce((s,p)=>s+p.length,0));
    let at=0;
    for(const p of pieces){out.set(p,at);at+=p.length;}
    return out;
}

/**
 * Composites overlapping or wide raster text strips on the same row into a
 * single RGBA PNG image sized to the row's bounding box.
 */
export function compositeRasterRow(images,pictures,rowBox,{maxHeight=512}={}) {
    if(!Array.isArray(images)||!images.length||!Array.isArray(rowBox)||rowBox.length!==4)return null;
    const ordered=[...images].sort((a,b)=>(a.operator??0)-(b.operator??0));
    const decoded=[];
    let scaleX=1,scaleY=1;
    for(const im of ordered){
        const pic=pictures?.[im.id];
        if(!pic?.bytes)return null;
        const img=decodePngRgba(pic.bytes instanceof Uint8Array?pic.bytes:new Uint8Array(pic.bytes));
        if(!img)return null;
        const wPt=im.bbox[2]-im.bbox[0],hPt=im.bbox[3]-im.bbox[1];
        if(wPt>0&&hPt>0){
            scaleX=Math.max(scaleX,img.width/wPt);
            scaleY=Math.max(scaleY,img.height/hPt);
        }
        decoded.push({im,img});
    }
    const rowW=Math.max(1,rowBox[2]-rowBox[0]),rowH=Math.max(1,rowBox[3]-rowBox[1]);
    let outW=Math.max(1,Math.round(rowW*scaleX)),outH=Math.max(1,Math.round(rowH*scaleY));
    const cap=Math.min(1,4096/outW,maxHeight/outH);
    if(cap<1){outW=Math.max(1,Math.round(outW*cap));outH=Math.max(1,Math.round(outH*cap));}
    const buf=new Uint8Array(outW*outH*4);
    for(const {im,img} of decoded){
        const dx0=Math.max(0,Math.floor((im.bbox[0]-rowBox[0])/rowW*outW));
        const dy0=Math.max(0,Math.floor((im.bbox[1]-rowBox[1])/rowH*outH));
        const dx1=Math.min(outW,Math.ceil((im.bbox[2]-rowBox[0])/rowW*outW));
        const dy1=Math.min(outH,Math.ceil((im.bbox[3]-rowBox[1])/rowH*outH));
        const spanX=Math.max(1e-6,(im.bbox[2]-im.bbox[0])/rowW*outW);
        const spanY=Math.max(1e-6,(im.bbox[3]-im.bbox[1])/rowH*outH);
        const originX=(im.bbox[0]-rowBox[0])/rowW*outW;
        const originY=(im.bbox[1]-rowBox[1])/rowH*outH;
        for(let dy=dy0;dy<dy1;dy++){
            const sy=Math.min(img.height-1,Math.max(0,Math.floor((dy+0.5-originY)/spanY*img.height)));
            for(let dx=dx0;dx<dx1;dx++){
                const sx=Math.min(img.width-1,Math.max(0,Math.floor((dx+0.5-originX)/spanX*img.width)));
                const sIdx=(sy*img.width+sx)*4,dIdx=(dy*outW+dx)*4;
                const sa=img.rgba[sIdx+3]/255;
                if(sa<=0)continue;
                if(sa>=1||buf[dIdx+3]===0){
                    buf[dIdx]=img.rgba[sIdx];buf[dIdx+1]=img.rgba[sIdx+1];buf[dIdx+2]=img.rgba[sIdx+2];buf[dIdx+3]=img.rgba[sIdx+3];
                    continue;
                }
                const da=buf[dIdx+3]/255,outA=sa+da*(1-sa);
                buf[dIdx]=Math.round((img.rgba[sIdx]*sa+buf[dIdx]*da*(1-sa))/outA);
                buf[dIdx+1]=Math.round((img.rgba[sIdx+1]*sa+buf[dIdx+1]*da*(1-sa))/outA);
                buf[dIdx+2]=Math.round((img.rgba[sIdx+2]*sa+buf[dIdx+2]*da*(1-sa))/outA);
                buf[dIdx+3]=Math.round(outA*255);
            }
        }
    }
    return {bytes:encodePngRgba(buf,outW,outH),width:outW,height:outH,method:'source-pixels'};
}
