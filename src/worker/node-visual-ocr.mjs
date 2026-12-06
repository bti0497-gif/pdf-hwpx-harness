import {createScheduler,createWorker,PSM} from 'tesseract.js';
import versions from '../engine/reconstructionVersions.json' with {type:'json'};
import korean from '@tesseract.js-data/kor';
import english from '@tesseract.js-data/eng';

// The source was transcribed by Windows.Media.Ocr. Read the original pixels
// with a different, local recognizer. Agreement is evidence only; number
// confirmation and collision checks are independent and always take priority.
export function opticalWitness(signal, sharedCache, concurrency=1, singleLine=false, language='ko'){
    const scheduler=createScheduler(),workers=[],pending=new Map();
    let ready,reads=0,hits=0,failures=0,milliseconds=0,activeSince;
    const cache=sharedCache??new Map();
    const keyFor=sourceKey=>versions.ocr+(language==='en'?':eng:':':')+sourceKey;
    function remember(key,result){
        if(cache.size>=6000&&!cache.has(key))cache.delete(cache.keys().next().value);
        cache.set(key,result);
    }
    async function startWorker(){
        const model=language==='en'?english:korean;
        const worker=await createWorker(model.code,1,{langPath:model.langPath,cacheMethod:'none',errorHandler:()=>{}});
        workers.push(worker);
        await worker.setParameters({tessedit_pageseg_mode:singleLine?PSM.SINGLE_LINE:PSM.SINGLE_BLOCK});
        scheduler.addWorker(worker);
    }
    return {remember(sourceKey,result){remember(keyFor(sourceKey),result);},async read(canvas,sourceKey){
        signal?.throwIfAborted();
        sourceKey=keyFor(sourceKey);
        if(cache.has(sourceKey)){hits++;return cache.get(sourceKey);}
        if(pending.has(sourceKey)){hits++;return pending.get(sourceKey);}
        if(!pending.size)activeSince=performance.now();
        ready??=Promise.allSettled(Array.from({length:concurrency},()=>startWorker()));
        const job=ready.then(async()=>{
            signal?.throwIfAborted();
            if(!scheduler.getNumWorkers()){failures++;return null;}
            const {data}=await scheduler.addJob('recognize',canvas.toBuffer('image/png'));
            signal?.throwIfAborted();
            const result={text:data.text.trim(),confidence:data.confidence};
            remember(sourceKey,result);return result;
        }).catch(()=>{signal?.throwIfAborted();failures++;return null;}).finally(()=>{
            reads++;
            pending.delete(sourceKey);
            if(!pending.size)milliseconds+=performance.now()-activeSince;
        });
        pending.set(sourceKey,job);
        return job;
    },stats(){return {reads,hits,failures,milliseconds:Math.round(milliseconds)};},async close(){
        await Promise.allSettled(pending.values());
        await Promise.allSettled(workers.map(worker=>worker.terminate()));
        if(!sharedCache)cache.clear();
    }};
}
