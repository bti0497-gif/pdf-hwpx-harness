import {Worker} from 'node:worker_threads';
import {pixelsPerPoint} from './node-visual-regions.mjs';

// Warm this run's source evidence during the independent role/style trials.
// Use the same PDF renderer and transfer only pixel buffers, within the cache budget.
export function prefetchVisualSource(bytes,bundle,score,cache,signal){
    const key=page=>`pdf:${score.sourceSha256}:${page}`;
    const byPage=new Map(bundle?.pdf?.pages?.map(page=>[page.number,page]));
    const pages=score.pages.filter(page=>!cache.has(key(page)));
    const size=pages.reduce((total,page)=>{
        const geometry=byPage.get(page);
        return total+Math.ceil(geometry?.widthPt*pixelsPerPoint)*Math.ceil(geometry?.heightPt*pixelsPerPoint)*4;
    },0);
    if(!pages.length||!Number.isFinite(size)||size>cache.remaining()||signal?.aborted)return undefined;
    const copy=new Uint8Array(bytes);
    let worker;
    try{
        worker=new Worker(new URL('./node-source-visual-thread.mjs',import.meta.url),{
            workerData:{bytes:copy,pages},transferList:[copy.buffer]
        });
    }catch{return undefined;}
    worker.on('message',({page,width,height,pixels})=>cache.rememberPixels(key(page),width,height,pixels));
    worker.on('error',()=>{}); // A missing prefetched page renders on demand.
    const stop=()=>void worker.terminate().catch(()=>{});
    signal?.addEventListener('abort',stop,{once:true});
    return async()=>{
        signal?.removeEventListener('abort',stop);
        await worker.terminate().catch(()=>{});
    };
}
