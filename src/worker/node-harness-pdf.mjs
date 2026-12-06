// Read PDF.js primitives in a separate document. No layout-analysis or writer data enters this pass.
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {PDFDocument,PDFRef,PDFRawStream} from 'pdf-lib';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {pdfImageRgba,loadPdfImageObject} from '../engine/pdfImagePixels.js';
import {MAX_PDF_IMAGE_PIXELS} from '../engine/pdfImageLimits.js';
import {placedImageHashes} from './node-harness-picture-pixels.mjs';
import {pdfGraphics} from '../engine/pdfStructure.js';

const root=dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const digest=(w,h,bytes)=>createHash('sha256').update(w+'x'+h+':').update(bytes).digest('hex');
export async function hwpxPixelHash(bytes){
    const image=await loadImage(bytes);
    if(image.width*image.height>MAX_PDF_IMAGE_PIXELS)throw Error('Image exceeds pixel budget');
    const ctx=createCanvas(image.width,image.height).getContext('2d');
    ctx.drawImage(image,0,0);
    return digest(image.width,image.height,ctx.getImageData(0,0,image.width,image.height).data);
}
function box(matrix,x0,y0,x1,y1){
    const [a,b,c,d,e,f]=matrix;
    const corners=[[x0,y0],[x1,y0],[x0,y1],[x1,y1]];
    const x=corners.map(([u,v])=>a*u+c*v+e),y=corners.map(([u,v])=>b*u+d*v+f);
    return [Math.min(...x),Math.min(...y),Math.max(...x),Math.max(...y)];
}
export async function scanPdfDirect(bytes,numbers,{signal,printed=false,figureOperators,figuresOnly=false,textOnly=false,textGeometry=!figuresOnly}={}){
    const url=import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
    const {getDocument,OPS,Util}=await import(printed?url+'?report-print':url);
    const task=getDocument({data:Uint8Array.from(bytes),isEvalSupported:false,disableFontFace:true,useSystemFonts:false,
        cMapUrl:join(root,'cmaps')+'/',cMapPacked:true,standardFontDataUrl:join(root,'standard_fonts')+'/',wasmUrl:join(root,'wasm')+'/'});
    const abort=()=>void task.destroy().catch(()=>{});
    signal?.addEventListener('abort',abort,{once:true});
    const result=[];
    try{
        const doc=await task.promise;
        // PDF.js exposes the indirect-object reference on decoded image objects. Hash its encoded
        // stream as provenance. Compare the RGBA hashes across formats since PNG may be re-encoded.
        const resources=await PDFDocument.load(bytes,{updateMetadata:false}),encoded=new Map();
        function streamHash(ref){
            const m=/^(\d+)R(\d*)$/.exec(ref||'');if(!m)return null;
            if(!encoded.has(ref)){
                const object=resources.context.lookup(PDFRef.of(+m[1],Number(m[2])));
                encoded.set(ref,object instanceof PDFRawStream?createHash('sha256').update(object.getContents()).digest('hex'):null);
            }
            return encoded.get(ref);
        }
        for(const number of numbers){
            signal?.throwIfAborted();const page=await doc.getPage(number);
            const view=page.getViewport({scale:1}),texts=[],images=[],warnings=[];
            const layer=figuresOnly?null:await page.getTextContent({disableNormalization:true});
            const figures=figureOperators?.get(number);
            for(const t of layer?.items??[]){
                if(!t.str?.trim())continue;
                const m=Util.transform(view.transform,t.transform),size=Math.hypot(m[0],m[1])||1;
                const style=layer.styles[t.fontName]||{};
                texts.push({text:t.str,bbox:box(m,0,style.descent??-.2,t.width/size,style.ascent??.8),baseline:m[5]});
            }
            const ops=!textOnly||textGeometry?await page.getOperatorList():null;
            const geometry=textGeometry||figures?.size?pdfGraphics(ops,OPS,view):null;
            const glyphs=textGeometry?geometry.textGlyphs.map(({text,bbox,baseline})=>({text,bbox,baseline})):undefined;
            if(textOnly){
                result.push({page:number,texts,glyphs,images,warnings});
                page.cleanup();
                continue;
            }
            const stack=[],cache=new Map();
            // Use the shared PDF geometry reader for rectangular clipping. The
            // operator and uncut transform are checked against this separate scan.
            const clipped=figures?.size ? new Map(geometry.images
                .filter(item=>figures.has(item.operator)).map(item=>[item.operator,item])) : null;
            let matrix=view.transform;
            async function image(ref,transform,i,mask=false,clip){
                if(figuresOnly&&!figures?.has(i))return;
                const bbox=box(transform,0,0,1,1);
                let value=cache.get(ref);
                if(!value){
                    try{
                        const data=typeof ref==='string'?await loadPdfImageObject(ref.startsWith('g_')?page.commonObjs:page.objs,ref,signal):ref;
                        if(mask){
                            if(!data?.data)throw Error('mask pixels unavailable');
                            value={resourceHash:digest(data.width,data.height,data.data),reason:'stencil-mask'};
                        }else{
                            const rgba=pdfImageRgba(data);
                            value={hash:digest(data.width,data.height,rgba),resourceHash:digest(data.width,data.height,data.data)};
                        }
                        value.pdfRef=data?.ref??null;
                        value.encodedStreamHash=streamHash(value.pdfRef);
                    }catch(error){signal?.throwIfAborted();value={reason:error.message};}
                    cache.set(ref,value);
                }
                const placement=clipped?.get(i);
                let placed, placedBbox;
                if(!mask&&!clip&&value.hash&&placement?.transform.every((value,k)=>Math.abs(value-transform[k])<1e-6)){
                    try {
                        const data=typeof ref==='string'?await loadPdfImageObject(ref.startsWith('g_')?page.commonObjs:page.objs,ref,signal):ref;
                        placed=await placedImageHashes(data,pdfImageRgba(data),transform,placement.bbox);
                        placedBbox=placement.bbox;
                    } catch(error){ signal?.throwIfAborted(); warnings.push({operator:i,code:'picturePlacementUnavailable'}); }
                }
                images.push({operator:i,bbox,...value,...(placed?.length?{placed,placedBbox}:{}),...(clip?{hash:null,reason:'grouped atlas subregion',clip}:{} )});
            }
            for(let i=0;i<ops.fnArray.length;i++){
                const op=ops.fnArray[i],a=ops.argsArray[i]||[];
                if(op===OPS.save||op===OPS.paintFormXObjectBegin||op===OPS.beginGroup){
                    stack.push(matrix);
                    const m=op===OPS.paintFormXObjectBegin?a[0]:op===OPS.beginGroup?a[0]?.matrix:null;
                    if(m)matrix=Util.transform(matrix,m);
                }else if(op===OPS.restore||op===OPS.paintFormXObjectEnd||op===OPS.endGroup)matrix=stack.pop()||view.transform;
                else if(op===OPS.transform)matrix=Util.transform(matrix,a);
                else if([OPS.paintImageXObject,OPS.paintInlineImageXObject,OPS.paintImageMaskXObject].includes(op))await image(a[0],matrix,i,op===OPS.paintImageMaskXObject);
                else if(op===OPS.paintImageXObjectRepeat||op===OPS.paintImageMaskXObjectRepeat){
                    const mask=op===OPS.paintImageMaskXObjectRepeat,positions=a.at(-1);
                    for(let j=0;j<positions.length;j+=2)await image(a[0],Util.transform(matrix,
                        [a[1],mask?a[2]:0,mask?a[3]:0,mask?a[4]:a[2],positions[j],positions[j+1]]),i,mask);
                }else if(op===OPS.paintImageMaskXObjectGroup){
                    for(const im of a[0])await image(im,Util.transform(matrix,im.transform),i,true);
                }else if(op===OPS.paintInlineImageXObjectGroup){
                    for(const entry of a[1])await image(a[0],Util.transform(matrix,entry.transform),i,false,[entry.x,entry.y,entry.w,entry.h]);
                }else if(op===OPS.paintSolidColorImageMask)images.push({operator:i,bbox:box(matrix,0,0,1,1),reason:'solid stencil'});
            }
            result.push({page:number,texts,glyphs,images,warnings});page.cleanup();
        }
        return result;
    }finally{signal?.removeEventListener('abort',abort);await task.destroy();}
}
