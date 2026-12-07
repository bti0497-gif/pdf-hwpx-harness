// Render a side-by-side image: source PDF page (PDF.js) | reproduced HWPX page (RHWP).
// Usage: node tools/render-comparison.mjs --pdf examples/synthetic-basic.pdf --hwpx artifacts/example-basic/candidate.hwpx --page 1 --out docs/images/comparison-basic.png
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {createRequire} from 'node:module';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {Resvg} from '@resvg/resvg-js';
import {openNativePreview} from '../src/worker/node-native-preview.mjs';

const args=Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map(s=>{const [k,...v]=s.trim().split(' ');return [k,v.join(' ')];}));
const page=Number(args.page||1),width=Number(args.width||760);
if(!args.pdf||!args.hwpx||!args.out){console.error('need --pdf --hwpx --out');process.exit(2);}

async function pdfPng(){
    const root=dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
    const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc=await getDocument({data:new Uint8Array(await readFile(args.pdf)),isEvalSupported:false,
        cMapUrl:join(root,'cmaps')+'/',cMapPacked:true,standardFontDataUrl:join(root,'standard_fonts')+'/',wasmUrl:join(root,'wasm')+'/'}).promise;
    const p=await doc.getPage(page),base=p.getViewport({scale:1}),vp=p.getViewport({scale:width/base.width});
    const canvas=createCanvas(Math.ceil(vp.width),Math.ceil(vp.height)),ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    await p.render({canvasContext:ctx,canvas,viewport:vp}).promise;
    await doc.destroy();
    return loadImage(canvas.toBuffer('image/png'));
}
async function hwpxPng(){
    const preview=await openNativePreview(new Uint8Array(await readFile(args.hwpx)));
    try{
        const svg=preview.document.renderPageSvg(page-1);
        const png=new Resvg(svg,{fitTo:{mode:'width',value:width},background:'#ffffff',font:{loadSystemFonts:true}}).render().asPng();
        return loadImage(png);
    }finally{preview.dispose();}
}
const [a,b]=[await pdfPng(),await hwpxPng()];
const pad=24,label=40,h=Math.max(a.height,b.height);
const out=createCanvas(a.width+b.width+pad*3,h+label+pad*2),ctx=out.getContext('2d');
ctx.fillStyle='#eef1f5';ctx.fillRect(0,0,out.width,out.height);
ctx.fillStyle='#222';ctx.font='bold 22px sans-serif';
ctx.fillText(args.left||'Source PDF',pad,pad+22);ctx.fillText(args.right||'Reproduced HWPX (editable, RHWP render)',pad*2+a.width,pad+22);
for(const [img,x] of [[a,pad],[b,pad*2+a.width]]){ctx.fillStyle='#c9ced6';ctx.fillRect(x-1,pad+label-1,img.width+2,img.height+2);ctx.drawImage(img,x,pad+label);}
await mkdir(dirname(args.out),{recursive:true});
await writeFile(args.out,out.toBuffer('image/png'));
console.log(args.out,out.width+'x'+out.height);
