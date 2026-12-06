import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {renderedPageDiskCache} from './node-rendered-page-cache.mjs';
import {visualObservationRun} from './node-visual-observation-cache.mjs';
import {readHwpxPackage} from '../engine/hwpxPackage.js';

const digest=()=>createHash('sha256');
const implementation=[
    'node-visual-review.mjs','node-visual-layout.mjs','node-visual-decision.mjs','node-visual-regions.mjs',
    'node-visual-ocr.mjs','node-native-preview.mjs','node-preview-fonts.mjs','node-line-layout.mjs','node-visual-audit-cache.mjs',
    'node-visual-observation-cache.mjs',
    '../engine/reconstructionVersions.json','package-lock.json'
];
const publicationDate=/(<opf:meta name="(?:CreatedDate|ModifiedDate)" content="text">)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z(<\/opf:meta>)/gu;

export function visualPackageDigest(bytes){
    const entries=readHwpxPackage(bytes),content=digest();
    // Writer dates and ZIP container timestamps do not enter RHWP layout.
    // Every other package entry, including fonts, assets and provenance, is bound.
    for(const name of Object.keys(entries).sort()){
        const bytes=name==='Contents/content.hpf'
            ?Buffer.from(Buffer.from(entries[name]).toString('utf8').replace(publicationDate,'$1$2'))
            :entries[name];
        content.update(name+'\0'+bytes.length+'\0').update(bytes);
    }
    return content.digest('hex');
}

export function visualAuditDiskCache(root){
    if(!root||!isAbsolute(root))return undefined;
    try{
        const revision=digest().update('rhwp-visual-audit/1');
        for(const path of implementation){
            const file=new URL(path==='package-lock.json'?'../../'+path:'./'+path,import.meta.url);
            revision.update(path+'\0').update(readFileSync(file));
        }
        const version=revision.digest('hex');
        const cache=renderedPageDiskCache(join(root,'audit'),{revision:version,byteLimit:64*1024*1024});
        if(!cache)return undefined;
        let observations;
        return {...cache,openObservations(){
            observations??=renderedPageDiskCache(join(root,'observations'),{revision:version,byteLimit:64*1024*1024});
            return observations&&visualObservationRun(observations);
        }};
    }catch{return undefined;}
}

export async function reuseVisualAudit(input,check){
    const {visualAuditCache:cache,inventory,index,links,issues,lineLayout,signal,onProgress}=input;
    if(!cache||input.printedPdfBytes||input.saveCrop||input.preliminaryBaseline&&inventory.pages.length>=40)return check(input);
    signal?.throwIfAborted();
    const started=performance.now();
    const source=inventory.sourceSha256,draft=index.candidateSha256;
    let visualPackage=draft;
    if(input.bytes)try{visualPackage=visualPackageDigest(input.bytes);}catch{return check(input);}
    const key=digest().update(JSON.stringify([inventory,visualPackage,links,issues,lineLayout])).digest('hex');
    const stored=cache.get(key);
    if(stored)try{
        const receipt=JSON.parse(stored);
        const request=receipt.reviewRequest;
        if(receipt.renderer==='RHWP 0.8.7'&&!receipt.provisionalBaseline&&request.sourceSha256===source&&
            request.candidateSha256===request.renderedSha256){
            const observations=receipt.timing.observations;
            onProgress?.({stage:'visual-compare',current:observations,total:observations});
            return {...receipt,reviewRequest:{...request,candidateSha256:draft,renderedSha256:draft},
                timing:{observations,deferred:0,auditHits:1,totalMs:Math.round(performance.now()-started)}};
        }
    }catch{/* An unreadable receipt is regenerated. */}
    const receipt=await check({...input,observationRun:cache.openObservations?.()});
    signal?.throwIfAborted();
    if(!receipt.provisionalBaseline&&receipt.renderer==='RHWP 0.8.7'&&receipt.timing.witness?.failures===0&&
        !receipt.unverified.some(item=>item.reason==='regionRenderUnavailable'))
        cache.set(key,Buffer.from(JSON.stringify(receipt)));
    return receipt;
}
