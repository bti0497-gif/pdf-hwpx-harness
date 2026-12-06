import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {packHwpxPackage} from '../engine/hwpxPackage.js';

const require=createRequire(import.meta.url);
export const nativeTableCaptionCell=65534;

export async function captionDisplayChecker(){
    let core;
    try{
        core=await import('@rhwp/core');
        await core.default({module_or_path:await readFile(require.resolve('@rhwp/core/rhwp_bg.wasm'))});
    }catch(error){return ()=>{throw error;};}
    return (entries,records)=>{
        const doc=new core.HwpDocument(packHwpxPackage(entries));
        try{
            const groups=new Map();
            for(let page=0;page<doc.pageCount();page++){
                const images=new Set(JSON.parse(doc.getPageControlLayout(page)).controls.filter(c=>c.type==='image')
                    .map(c=>JSON.stringify([c.secIdx,c.paraIdx,c.cellPath||[],c.controlIdx])));
                for(const run of JSON.parse(doc.getPageTextLayout(page)).runs){
                    const path=run.cellPath;
                    if(!path?.length)continue;
                    const owner=JSON.stringify([run.secIdx,run.parentParaIdx,path.slice(0,-1),path.at(-1).controlIndex]);
                    if(path.at(-1).cellIndex!==nativeTableCaptionCell&&!images.has(owner))continue;
                    const key=JSON.stringify([run.secIdx,run.parentParaIdx,path]);
                    const item=groups.get(key)||{section:'Contents/section'+run.secIdx+'.xml',text:''};
                    item.text+=run.text;groups.set(key,item);
                }
            }
            // A repeated title in this section cannot identify one caption.
            const result=new Set(),observations=[...groups.values()];
            for(const r of records){
                const same=t=>t.section===r.section&&t.text===r.text;
                const prefix=/^(\s*[<〈\[]?\s*(?:표|그림)\s*(?:\d+\s*[-.]\s*)*)\d+/u;
                const withoutField=r.text.replace(prefix,'$1');
                if(records.filter(same).length===1&&observations.filter(same).length===1&&
                    !observations.some(o=>o.section===r.section&&o.text===withoutField))result.add(r);
            }
            return result;
        }finally{doc.free();}
    };
}
