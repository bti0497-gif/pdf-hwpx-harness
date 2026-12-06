import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {renderedPageDiskCache} from './node-rendered-page-cache.mjs';
import {scanPdfDirect} from './node-harness-pdf.mjs';

const dependencies=[
    'node-harness-pdf.mjs','node-harness-picture-pixels.mjs','node-pdf-source-audit-cache.mjs',
    '../engine/pdfStructure.js','../engine/pdfImagePixels.js',
    '../engine/pdfImageLimits.js','package.json'
];
const hash=value=>createHash('sha256').update(value).digest('hex');
const reasonTypes=new Set(['stencil-mask','grouped atlas subregion','solid stencil']);
let version;

export async function scanPdfSourceCached(bytes,pages,options={},root){
    if(!root||!isAbsolute(root)||options.printed||options.figuresOnly||options.textOnly||options.textGeometry===false)
        return scanPdfDirect(bytes,pages,options);
    if(!version){
        const hash=createHash('sha256').update('pdf-source-audit/1');
        try{
            for(const name of dependencies){
                const path=new URL(name==='package.json'?'../../'+name:'./'+name,import.meta.url);
                hash.update(name+'\0').update(readFileSync(path));
            }
        }catch{return scanPdfDirect(bytes,pages,options);}
        version=hash.digest('hex');
    }
    const cache=renderedPageDiskCache(join(root,'source-audit'),{revision:version,byteLimit:96*1024*1024});
    if(!cache)return scanPdfDirect(bytes,pages,options);
    const original=hash(bytes),results=new Map(),missing=[];
    const key=page=>JSON.stringify([original,page,[...(options.figureOperators?.get(page)??[])].sort((a,b)=>a-b)]);
    for(const page of pages){
        options.signal?.throwIfAborted();
        let result;
        try{result=JSON.parse(cache.get(key(page)));}catch{/* No valid source scan for this page. */}
        if(result?.page===page&&Array.isArray(result.images)&&Array.isArray(result.glyphs)&&Array.isArray(result.texts))
            results.set(page,result);
        else missing.push(page);
    }
    if(missing.length){
        for(const result of await scanPdfDirect(bytes,missing,options)){
            results.set(result.page,result);
            // A failed PDF decode or placement can succeed when the worker is retried.
            if(!result.warnings.length&&!result.images.some(image=>image.reason&&!reasonTypes.has(image.reason)))
                cache.set(key(result.page),Buffer.from(JSON.stringify(result)));
        }
    }
    options.signal?.throwIfAborted();
    return pages.map(page=>results.get(page));
}
