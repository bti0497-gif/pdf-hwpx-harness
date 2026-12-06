import {zlibSync} from 'fflate';

function chunk(type, bytes) {
    const out=new Uint8Array(12+bytes.length),view=new DataView(out.buffer);
    view.setUint32(0,bytes.length);
    out.set(new TextEncoder().encode(type),4);
    out.set(bytes,8);
    let crc=0xffffffff;
    for(const byte of out.subarray(4,-4)){
        crc^=byte;
        for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
    }
    view.setUint32(out.length-4,(~crc)>>>0);
    return out;
}

function stripPng(segments,width) {
    const row=new Uint8Array(1+width*3);
    let offset=1;
    for(const [count,color] of segments){
        const rgb=[1,3,5].map(start=>parseInt(color.slice(start,start+2),16));
        for(let x=0;x<count;x++,offset+=3)row.set(rgb,offset);
    }
    const ihdr=new Uint8Array(13),view=new DataView(ihdr.buffer);
    view.setUint32(0,width);view.setUint32(4,1);ihdr[8]=8;ihdr[9]=2;
    const pieces=[Uint8Array.of(137,80,78,71,13,10,26,10),chunk('IHDR',ihdr),chunk('IDAT',zlibSync(row)),chunk('IEND',new Uint8Array())];
    const png=new Uint8Array(pieces.reduce((size,p)=>size+p.length,0));
    offset=0;
    for(const piece of pieces){png.set(piece,offset);offset+=piece.length;}
    return png;
}

// Only coalesce one uninterrupted horizontal band. Quantize at the same
// HWPUNIT precision as the shape writer. Each source colour owns exact pixels.
export function headerTileBand(area){
    if(area.fills?.length<2 || !area.fills?.length || area.paths?.length || area.rules?.length) return null;
    const tiles=area.fills.map(f=>({box:f.bbox.map(n=>Math.round(n*100)),color:f.color})).sort((a,b)=>a.box[0]-b.box[0]);
    const [x,y,,b]=tiles[0].box;
    let right=x,unit=0;
    const gcd=(a,b)=>b?gcd(b,a%b):a;
    for(const {box,color} of tiles){
        const w=box[2]-box[0];
        if(!box.every(Number.isSafeInteger)||box[0]!==right||box[1]!==y||box[3]!==b||b<=y||w<=0||!/^#[0-9a-f]{6}$/i.test(color))return null;
        unit=gcd(unit,w);right=box[2];
    }
    const width=(right-x)/unit;
    if(width>65535)return null;
    const segments=tiles.map(({box,color})=>[(box[2]-box[0])/unit,color]);
    return {key:JSON.stringify(segments),bbox:[x,y,right,b].map(v=>v/100),png:()=>stripPng(segments,width)};
}
