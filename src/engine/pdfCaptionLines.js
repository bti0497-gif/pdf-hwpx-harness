import {paragraphRole} from './paragraphRole.js';

// PDF text extraction can put two neighbouring table titles on one baseline.
// Split only when every source run can be assigned to one title without slicing a glyph.
export function splitCaptionLine(line) {
    const starts=[...line.text.matchAll(/[<〈\[]\s*표\s*\d+(?:\s*[-.]\s*\d+)*\s*[>〉\]]/gu)];
    if(starts.length<2 || line.text.slice(0,starts[0].index).trim() || !line.runs?.length)return [line];
    const dense=s=>s.replace(/\s+/gu,'');
    if(dense(line.runs.map(r=>r.text).join(''))!==dense(line.text))return [line];
    let runIndex=0;
    const parts=[];
    for(const [i,start] of starts.entries()){
        const text=line.text.slice(start.index,starts[i+1]?.index).trim();
        const runs=[];
        let length=0;
        while(length<dense(text).length && runIndex<line.runs.length){
            const run=line.runs[runIndex++];runs.push(run);length+=dense(run.text).length;
        }
        if(!runs.length||dense(runs.map(r=>r.text).join(''))!==dense(text)||runs.some(r=>!r.bbox))return [line];
        const bbox=[Math.min(...runs.map(r=>r.bbox[0])),Math.min(...runs.map(r=>r.bbox[1])),
            Math.max(...runs.map(r=>r.bbox[2])),Math.max(...runs.map(r=>r.bbox[3]))];
        parts.push({...line,text,runs,bbox});
    }
    return parts;
}

export function assignTableCaptions(lines,tables){
    const options=[];
    for(const line of lines.filter(l=>paragraphRole(l.text)==='tableCaption'||/^\s*[<〈[(]?\s*표\s*계속/u.test(l.text))){
        for(const table of tables){
            const a=line.bbox,b=table.bbox,gap=b[1]-a[3];
            const overlap=Math.min(a[2],b[2])-Math.max(a[0],b[0]);
            if(gap>=-3 && gap<45 && overlap>=Math.min(15,(a[2]-a[0])*.5))
                options.push({line,table,gap:Math.abs(gap),coverage:overlap/Math.max(1,a[2]-a[0]),left:Math.abs(a[0]-b[0])});
        }
    }
    const result=new Map(),used=new Set();
    for(const {line,table} of options.sort((a,b)=>a.gap-b.gap||b.coverage-a.coverage||a.left-b.left)){
        if(!used.has(line)&&!result.has(table.id)){result.set(table.id,line);used.add(line);}
    }
    return result;
}
