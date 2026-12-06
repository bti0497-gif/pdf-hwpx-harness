// Only a displayed decimal field at the observed running-text position may
// account for a PDF number. Equal digits in body paragraphs remain independent.
export function runningFieldComparison(raw,expected,native,written){
    const source=raw.map(t=>t.text),target=native.map(t=>t.displayText??t.text),replacements=[];
    for(const field of written.filter(t=>t.kind==='pageNumber'&&t.projectedNumber!=null)){
        if(field.format?.type&&field.format.type!=='DIGIT')continue;
        const row=native.findIndex(t=>t.key===field.parent&&t.area===field.area);
        if(row<0)continue;
        const digits=String(field.projectedNumber);
        const offset=field.textOffset+(field.format?.prefixChar||'').length;
        if(target[row].slice(offset,offset+digits.length)!==digits)continue;
        const matches=[];
        for(const item of expected.filter(i=>i.area===field.area&&i.source.bbox)){
            const b=item.source.bbox;
            for(const [index,t] of raw.entries()){
                if(!t.bbox||t.bbox.some((v,k)=>k<2?v<b[k]-2:v>b[k]+2))continue;
                for(const m of source[index].matchAll(/\d+/g))if(m[0]===digits&&
                    !matches.some(x=>x.index===index&&x.at===m.index))matches.push({index,at:m.index});
            }
        }
        if(matches.length!==1)continue;
        const {index,at}=matches[0];
        const erase=(s,start)=>s.slice(0,start)+' '.repeat(digits.length)+s.slice(start+digits.length);
        source[index]=erase(source[index],at);target[row]=erase(target[row],offset);
        replacements.push({code:'replacedByField',number:digits,area:field.area,bbox:raw[index].bbox,address:field.address});
    }
    return {source:source.join(' '),target:target.join('\n'),sourceRuns:source,targetRuns:target,replacements};
}
