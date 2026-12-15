import {requireEngine} from './engineContract.js';
import {extractValueTokenDetails,lookupUnit} from './reportRevise/valueTokens.js';

export const isParagraphStyleMode=mode=>mode==='preserve-runs'||mode==='simplify-runs';

// Change the smallest source text interval. Never guess a new distribution across different native styles.
export function planStyledTextReplacement(slots,value,{slotValues,inheritStartStyle=false}={}){
    if(!Array.isArray(slots)||!slots.length||slots.some(s=>!s.plain&&!s.textOnly)||typeof value!=='string'||value.length>50000)throw new Error('교체할 원본 글자 구간과 새 문안을 확인하세요.');
    const make=(slot,text)=>({section:slot.section,slotId:slot.id,expectedText:slot.text,wholeText:true,value:text});
    if(slotValues){if(typeof slotValues!=='object'||Array.isArray(slotValues)||Object.keys(slotValues).length!==slots.length||slots.some(s=>typeof slotValues[s.id]!=='string'||slotValues[s.id].length>50000)||Object.keys(slotValues).some(id=>!slots.some(s=>s.id===id)))throw new Error('원본 서식 구간마다 반영할 문안을 지정하세요.');return slots.map(s=>make(s,slotValues[s.id]));}
    if(value==='')return slots.map(s=>make(s,''));
    const groups=[];for(const slot of slots){const key=`${slot.section}:${slot.paragraphIndex??0}`,last=groups.at(-1);if(last?.key===key)last.slots.push(slot);else groups.push({key,slots:[slot]});}
    if(groups.length>1){const lines=value.replace(/\r\n?/g,'\n').split('\n');if(lines.length!==groups.length)throw new Error('여러 문단의 서식을 보존하려면 문단 수에 맞춰 줄을 나누거나 구간별 문안을 지정하세요.');return groups.flatMap((g,i)=>planStyledTextReplacement(g.slots,lines[i]));}
    const old=slots.map(s=>s.text).join('');if(old===value)return [];
    let first=0,last=0;while(first<Math.min(old.length,value.length)&&old[first]===value[first])first++;while(last<old.length-first&&last<value.length-first&&old[old.length-1-last]===value[value.length-1-last])last++;
    const oldEnd=old.length-last,newMiddle=value.slice(first,value.length-last),ranges=[];let offset=0;
    for(const slot of slots){ranges.push({slot,start:offset,end:offset+slot.text.length});offset+=slot.text.length;}
    let affected=ranges.filter(r=>r.end>first&&r.start<oldEnd);if(first===oldEnd)affected=[ranges.find(r=>r.start<=first&&r.end>=first)||ranges.at(-1)];
    if(!affected.length)affected=[ranges[0]];
    if(!inheritStartStyle&&new Set(affected.map(r=>r.slot.charShapeId)).size>1)throw new Error('서로 다른 글자 서식에 걸친 변경입니다. 구간별 문안을 지정하거나 변경할 글자 구간을 좁혀 주세요.');
    return affected.map((r,i)=>make(r.slot,r.slot.text.slice(0,Math.max(0,first-r.start))+(i===0?newMiddle:'')+r.slot.text.slice(Math.max(0,Math.min(r.slot.text.length,oldEnd-r.start))))).filter(e=>e.value!==e.expectedText);
}

function numericAnchors(text){
    const measurements=extractValueTokenDetails(text).filter(token=>!/[\t\n]/.test(token.raw));
    const anchors=[];
    let cursor=0;
    const bare=(start,end)=>{
        for(const match of text.slice(start,end).matchAll(/[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/gu)){
            const offset=start+match.index;
            anchors.push({start:offset,end:offset+match[0].length,number:match[0]});
        }
    };
    for(const {index,end,raw,unit} of measurements){
        bare(cursor,index);
        anchors.push({start:index,end,number:raw.slice(0,raw.length-unit.length).trimEnd()});
        cursor=end;
    }
    bare(cursor,text.length);
    // Report text can also name a unit without repeating the number, e.g. (kV).
    for(const match of text.matchAll(/[(（\[][ ]*([^()（）\[\]\s]+)[ ]*[)）\]]/gu)){
        if(!lookupUnit(match[1])||/\d/.test(match[1]))continue;
        const start=match.index+match[0].indexOf(match[1]);
        anchors.push({start,end:start+match[1].length});
    }
    return anchors.sort((a,b)=>a.start-b.start);
}

function textAnchors(text,numbers,preserve){
    const anchors=[...numbers];
    const protectedCharacters=preserve?/[\t\n()（）\[\]]/gu:/[\t\n]/gu;
    for(const match of text.matchAll(protectedCharacters))anchors.push({start:match.index,end:match.index+1});
    return anchors.sort((a,b)=>a.start-b.start);
}

const hasWords=text=>/[\p{L}\p{N}]/u.test(text);
function sharedEdges(before,after){
    const length=Math.min(before.length,after.length);
    let head=0,tail=0;
    while(head<length&&before[head]===after[head])head++;
    if(/[\uD800-\uDBFF]/.test(before[head-1]||''))head--;
    while(tail<length-head&&before.at(-1-tail)===after.at(-1-tail))tail++;
    if(tail&&/[\uDC00-\uDFFF]/.test(before.at(-tail)))tail--;
    return {head,tail};
}

function words(source,start,end){
    return [...source.slice(start,end).matchAll(/[\p{L}\p{M}\p{N}]+|[^\s]/gu)]
        .map(match=>({text:match[0],start:start+match.index,end:start+match.index+match[0].length}));
}

// Align words and punctuation in order. Whitespace does not supply a style anchor.
function orderedMatches(left,right,budget){
    let first=0,last=0;
    while(first<left.length&&first<right.length&&left[first].text===right[first].text)first++;
    while(last<left.length-first&&last<right.length-first&&left[left.length-1-last].text===right[right.length-1-last].text)last++;
    const matches=left.slice(0,first).map((word,index)=>[word,right[index]]);
    const rows=left.length-first-last,columns=right.length-first-last;
    if(rows&&columns){
        const cost=rows*columns;
        if(cost>budget.remaining)return null;
        budget.remaining-=cost;
        const stride=columns+1,scores=new Uint32Array((rows+1)*stride);
        const weight=word=>hasWords(word.text)?word.text.length+1:1;
        for(let row=rows-1;row>=0;row--){
            const word=left[first+row],score=weight(word);
            for(let col=columns-1;col>=0;col--){
                const i=row*stride+col;
                scores[i]=word.text===right[first+col].text?scores[i+stride+1]+score:Math.max(scores[i+stride],scores[i+1]);
            }
        }
        let row=0,col=0;
        while(row<rows&&col<columns){
            const word=left[first+row],candidate=right[first+col];
            if(word.text===candidate.text){matches.push([word,candidate]);row++;col++;}
            else if(scores[(row+1)*stride+col]>scores[row*stride+col+1])row++;
            else col++;
        }
    }
    for(let n=last;n>0;n--)matches.push([left[left.length-n],right[right.length-n]]);
    return matches;
}

export function planParagraphRunReplacement(parts,value,mode){
    const preserve=mode==='preserve-runs';
    const source=parts.map(part=>part.text).join('');
    const ranges=[];
    let offset=0;
    for(const part of parts){
        ranges.push({part,start:offset,end:offset+part.text.length});
        offset+=part.text.length;
    }
    function overlapping(start,end){
        let left=0,right=ranges.length;
        while(left<right){
            const mid=(left+right)>>>1;
            if(ranges[mid].end<start)left=mid+1;
            else right=mid;
        }
        const result=[];
        for(let i=left;i<ranges.length&&ranges[i].start<=end;i++){
            const range=ranges[i];
            if(start===end||range.end>start&&range.start<end&&range.start<range.end)result.push(range);
        }
        return result;
    }
    const sectionText=(range,start,end)=>source.slice(Math.max(start,range.start),Math.min(end,range.end));
    const numeric=numericAnchors(source),candidateNumeric=numericAnchors(value);
    const textOf=(text,anchor)=>text.slice(anchor.start,anchor.end);
    const changed=numeric.flatMap((anchor,i)=>candidateNumeric[i]&&textOf(source,anchor)!==textOf(value,candidateNumeric[i])?[i]:[]);
    requireEngine(numeric.length===candidateNumeric.length,'PROTECTED_TEXT_CHANGED','The edit changes protected numbers or units.');
    let numberChange;
    if(changed.length){
        const old=numeric[changed[0]],next=candidateNumeric[changed[0]];
        requireEngine(preserve&&changed.length===1&&old.number&&next.number&&
            source.slice(0,old.start)===value.slice(0,next.start)&&
            source.slice(old.start+old.number.length)===value.slice(next.start+next.number.length),
        'PROTECTED_TEXT_CHANGED','Only an isolated number replacement can change protected numeric text.');
        numberChange={old,next};
    }
    const oldAnchors=textAnchors(source,numeric,preserve),newAnchors=textAnchors(value,candidateNumeric,preserve);
    const aligned=oldAnchors.length===newAnchors.length&&oldAnchors.every((anchor,i)=>
        anchor===numberChange?.old&&newAnchors[i]===numberChange.next||textOf(source,anchor)===textOf(value,newAnchors[i]));
    if(!aligned)return null;

    // Use the dominant original prose style. A split measurement cannot elect its own style.
    const styleWeights=new Map();
    let at=0;
    for(const range of ranges){
        if(range.part.locked||range.start===range.end)continue;
        while(at<numeric.length&&numeric[at].end<=range.start)at++;
        let count=0,start=range.start;
        for(let i=at;i<numeric.length&&numeric[i].start<range.end;i++){
            const anchor=numeric[i];
            if(anchor.start>start)count+=source.slice(start,anchor.start).replace(/\s/gu,'').length;
            start=Math.max(start,anchor.end);
        }
        if(start<range.end)count+=source.slice(start,range.end).replace(/\s/gu,'').length;
        if(count)styleWeights.set(range.part.style,(styleWeights.get(range.part.style)||0)+count);
    }
    const mainStyle=[...styleWeights].reduce((best,next)=>next[1]>best[1]?next:best,[parts.find(p=>!p.locked)?.style,0])[0];
    const result=new Map();
    function append(part,text,style=part.style){
        if(!text)return;
        if(!result.has(part))result.set(part,[]);
        const fragments=result.get(part),last=fragments.at(-1);
        if(last?.style===style)last.text+=text;
        else fragments.push({text,style});
    }
    function keep(start,end,style){
        if(start===end)return;
        for(const range of overlapping(start,end))append(range.part,sectionText(range,start,end),style);
    }
    function replace(start,end,text,style,proseStart=start,proseEnd=end){
        if(!text)return;
        const available=overlapping(start,end).filter(range=>!range.part.locked);
        const withinProse=available.filter(range=>Math.max(range.start,proseStart)<Math.min(range.end,proseEnd));
        const range=withinProse.find(r=>r.end>start)||withinProse[0]||available.find(r=>r.end>start)||available[0];
        requireEngine(range,'UNSUPPORTED_STRUCTURE','There is no editable text beside the protected inline control.');
        append(range.part,text,style??(withinProse.length?range.part.style:mainStyle));
    }

    const removedStyledWords=new Set(),insertedWords=new Set();
    const budget={remaining:1_000_000};
    function prose(oldStart,oldEnd,newStart,newEnd){
        const previous=source.slice(oldStart,oldEnd);
        const next=value.slice(newStart,newEnd);
        if(previous===next){keep(oldStart,oldEnd,preserve?undefined:mainStyle);return true;}
        if(!preserve){replace(oldStart,oldEnd,next,mainStyle);return true;}
        const left=words(source,oldStart,oldEnd),right=words(value,newStart,newEnd);
        const matches=orderedMatches(left,right,budget);
        if(!matches)return false;
        const proseStart=oldStart;
        const hasAnchor=matches.some(([word])=>hasWords(word.text));
        function gap(oldLimit,newLimit){
            const before=source.slice(oldStart,oldLimit),after=value.slice(newStart,newLimit);
            if(before===after){keep(oldStart,oldLimit);return true;}
            const {head,tail}=sharedEdges(before,after);
            const start=oldStart+head,end=oldLimit-tail,newText=after.slice(head,after.length-tail);
            if(!hasAnchor&&hasWords(newText)){
                const affectedStyles=new Set(overlapping(start,end).filter(range=>hasWords(sectionText(range,start,end))).map(range=>range.part.style));
                if(affectedStyles.size>1)return false;
            }
            for(const word of words(source,oldStart,oldLimit)){
                if(hasWords(word.text)&&overlapping(word.start,word.end).some(range=>range.part.style!==mainStyle))removedStyledWords.add(word.text);
            }
            for(const word of words(value,newStart,newLimit))if(hasWords(word.text))insertedWords.add(word.text);
            keep(oldStart,start);
            replace(start,end,newText,undefined,proseStart,oldEnd);
            keep(end,oldLimit);
            return true;
        }
        for(const [word,candidate] of matches){
            if(!gap(word.start,candidate.start))return false;
            keep(word.start,word.end);
            oldStart=word.end;newStart=candidate.end;
        }
        return gap(oldEnd,newEnd);
    }

    let oldStart=0,newStart=0;
    for(let i=0;i<oldAnchors.length;i++){
        const old=oldAnchors[i],next=newAnchors[i];
        if(!prose(oldStart,old.start,newStart,next.start))return null;
        if(old===numberChange?.old){
            const before=old.number,after=next.number;
            const {head,tail}=sharedEdges(before,after);
            const start=old.start+head,end=old.start+before.length-tail;
            const digits=after.slice(head,after.length-tail),affected=overlapping(start,end);
            keep(old.start,start);
            if(start===end){
                const digit=start===old.start?start:start-1;
                append(overlapping(digit,digit+1)[0].part,digits);
            }else if(end-start===digits.length){
                for(const range of affected)append(range.part,digits.slice(Math.max(start,range.start)-start,Math.min(end,range.end)-start));
            }else{
                requireEngine(new Set(affected.map(range=>range.part.style)).size<=1,'PROTECTED_TEXT_CHANGED','The new number does not fit the original numeric styles.');
                replace(start,end,digits,affected[0]?.part.style);
            }
            keep(end,old.end);
        }else keep(old.start,old.end);
        oldStart=old.end;newStart=next.end;
    }
    if(!prose(oldStart,source.length,newStart,value.length)||[...removedStyledWords].some(word=>insertedWords.has(word)))return null;
    return result;
}
