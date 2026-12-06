import {strFromU8} from 'fflate';
import {indexHwpxSection,readHwpxPackage} from '../engine/hwpxPackage.js';

const provenance='Contents/harness-source.json';
const section=/^Contents\/section(\d+)\.xml$/u;
const compact=text=>text.normalize('NFC').replace(/\s/gu,'');

function nativeText(bytes){
    const entries=readHwpxPackage(bytes,name=>section.test(name));
    return Object.keys(entries)
        .sort((a,b)=>Number(section.exec(a)[1])-Number(section.exec(b)[1])).map(name=>
            compact(indexHwpxSection(strFromU8(entries[name]),name).nodes
                .flatMap(node=>node.paragraph?.textSlots.map(slot=>slot.text)??[]).join(''))).join('');
}
const readProvenance=bytes=>{
    const data=readHwpxPackage(bytes,name=>name===provenance)[provenance];
    return data?JSON.parse(strFromU8(data)):null;
};

// A tie can replace a saved draft only if the saved native text contains the
// literal OCR mistakes and the new native text differs solely by proven units.
export function countEquivalentRasterUnitRepairs(before,after){
    const evidence=readProvenance(after), repairs=evidence?.rasterOcr?.unitRepairs;
    if(!Array.isArray(repairs)||!repairs.length||repairs.length>100||!evidence.source?.sha256||
        readProvenance(before)?.source?.sha256!==evidence.source.sha256)return 0;
    let corrected=nativeText(before), applied=0;
    const groups=Map.groupBy(repairs,repair=>repair.before??repair.priorText);
    for(const [prior,group] of groups){
        const [first]=group,next=first.after??first.text;
        if(typeof prior!=='string'||typeof next!=='string'||!prior||!next||prior===next||
            group.some(row=>(row.after??row.text)!==next||row.reason!==first.reason||!row.sourceImageIds?.length))return 0;
        const legacy=!first.reason;
        if(legacy&&(/[\[\]]/u.test(prior+next)||group.some(row=>!row.tableId)))return 0;
        if(!legacy&&!['ocr-unit-brackets','independent-terminal-period'].includes(first.reason))return 0;
        const oldText=legacy?`[${compact(prior)}]`:compact(prior),newText=legacy?`[${compact(next)}]`:compact(next);
        const escaped=oldText.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
        const match=new RegExp(escaped+(first.reason==='independent-terminal-period'?'(?!\\.)':''),'gu');
        let count=0;
        corrected=corrected.replace(match,value=>{count++;return newText;});
        if(count>group.length||!count&&!corrected.includes(newText))return 0;
        applied+=count;
    }
    return corrected===nativeText(after)?applied:0;
}
