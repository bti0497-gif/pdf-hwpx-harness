import {pdfRunTypography} from './pdfCellLayout.js';

const startsParagraph = /^(?:[•●○▪■□◆◇※*]|[-–]\s|\(?\d+(?:\.\d+)*[.)]\s|[가-힣A-Za-z][.)]\s|[<(〈]?(?:표|그림)\s*\d)/;
const endsSentence = /[.!?。！？]["'”’)]?$/;
const baseline = block => block.source.baseline ?? block.source.bbox[1] + block.size;
const isText = block => ['paragraph','heading'].includes(block.kind) && block.text && block.source?.bbox;
const listLead = /^(?:[①-⑳❶-❿㉑-㉟㊱-㊿]|[-–•●○▪]\s|\d{1,2}[.)]\s)/u;

export function hasHangingListContinuation(first,next) {
    if (first?.kind!=='paragraph'||next?.kind!=='paragraph'||!listLead.test(first.text)||
        listLead.test(next.text)||startsParagraph.test(next.text)||first.pairedParagraph||next.pairedParagraph||
        first.flowLines?.length>1||next.flowLines?.length>1) return false;
    const a=first.source.bbox,b=next.source.bbox,indent=b[0]-a[0],pitch=baseline(next)-baseline(first);
    return Math.abs(first.size-next.size)<=.6&&indent>=first.size*.45&&indent<=first.size*2&&
        pitch>=first.size&&pitch<=first.size*2.75&&a[2]>=b[2]-first.size;
}

// Aligned labels and tabular text can share a native paragraph with real tabs.
// Keep them out of the soft-wrap inference used for prose.
function inlineRows(blocks) {
    const rows = [];
    for (const block of blocks) {
        const prior = rows.at(-1);
        if (!isText(prior || {}) || !isText(block) || prior.pairedParagraph || block.pairedParagraph ||
            prior.vertical || block.vertical || Math.abs(prior.size - block.size) > .6 || Math.abs(baseline(prior)-baseline(block)) > .75) {
            rows.push(block);
            continue;
        }
        const [left,right] = [prior,block].sort((a,b) => a.source.bbox[0]-b.source.bbox[0]);
        const a=left.source.bbox,b=right.source.bbox,gap=b[0]-a[2];
        if(gap<Math.max(10,block.size)){rows.push(block);continue;}
        const runs = row => row.runs?.length ? row.runs : [{text:row.text,bbox:row.source.bbox,style:{font:row.fontFamily,size:row.size,color:row.color}}];
        const [first,...rest]=runs(right);
        rows[rows.length-1]={...left,text:`${left.text} ${right.text}`,runs:[...runs(left),{...first,text:' '+first.text.trimStart(),tabBeforePt:gap},...rest],
            source:{...left.source,bbox:[a[0],Math.min(a[1],b[1]),b[2],Math.max(a[3],b[3])],
                fragments:sourceLineRanges([left,right]),lines:[...(left.source.lines||[left.source.line]),...(right.source.lines||[right.source.line])]}};
    }
    return rows;
}

function canContinue(group, next, rightEdge) {
    const first = group[0], previous = group.at(-1);
    if (first.kind !== 'paragraph' || next.kind !== 'paragraph' || first.pairedParagraph || next.pairedParagraph ||
        first.vertical || next.vertical || first.runs?.some(run => run.tabBeforePt) || previous.runs?.some(run => run.tabBeforePt) ||
        next.runs?.some(run => run.tabBeforePt) || startsParagraph.test(next.text)) return false;
    const [, , right] = previous.source.bbox;
    const left = next.source.bbox[0], gap = baseline(next) - baseline(previous);
    if (Math.abs(next.size - previous.size) > 0.6 || first.bold !== next.bold || gap < next.size || gap > next.size * 2.45) return false;
    if (group.length > 1 && Math.abs(gap - (baseline(previous) - baseline(group.at(-2)))) > 2) return false;
    // A continuation can align with the previous line or return from a first-line indent.
    const indent = first.source.bbox[0] - left;
    if (Math.abs(left - previous.source.bbox[0]) > 2 && (group.length > 1 || indent < 0 || indent > 2.1 * next.size)) return false;
    const available = rightEdge - left;
    const filled = right - left;
    return filled >= Math.min(available * .68, 27 * next.size) &&
        (!endsSentence.test(previous.text) || filled >= available * .91);
}

export function sourceLineRanges(blocks){
    let end=0;
    return blocks.flatMap(block=>{
        if(block.source.fragments)return block.source.fragments.map(fragment=>{
            const start=end;end+=fragment.range[1]-fragment.range[0];return {...fragment,range:[start,end]};
        });
        const start=end;end+=Array.from(block.text.normalize('NFC').replace(/\s/gu,'')).length;
        return [{line:block.source.line,bbox:block.source.bbox,range:[start,end]}];
    });
}

export function pdfBodyParagraphs(blocks, rightEdge) {
    const result = [];
    let group = [];
    function flush() {
        if (!group.length) return;
        const first = group[0], last = group.at(-1), boxes = group.map(block => block.source.bbox);
        const text = group.map((block, i) => {
            const previous = group[i - 1]?.text;
            return (previous && !/[-\u2010\u2011]$/.test(previous) && !/^[,.;:!?、。)]/.test(block.text) ? ' ' : '') + block.text;
        });
        const lines = group.flatMap(block => block.source.lines || [block.source.line]);
        result.push({...first,text:text.join(''),flowLines:group,flowText:text,
            lineHeight:group.length > 1 ? (baseline(last) - baseline(first)) / (group.length - 1) : undefined,
            source:{...first.source,lines,fragments:sourceLineRanges(group),bbox:[Math.min(...boxes.map(b => b[0])),first.source.bbox[1],Math.max(...boxes.map(b => b[2])),last.source.bbox[3]]}});
        group = [];
    }
    for (const block of inlineRows(blocks)) {
        if (!isText(block) || block.pairedParagraph) {
            flush();
            result.push(block);
        } else {
            if (group.length && !canContinue(group, block, rightEdge)) flush();
            group.push(block);
        }
    }
    flush();
    return result;
}

export function pdfBodyRuns(line, fallbackFont, sizeOverride) {
    const fallback = line.pairedTypography || {font:line.fontFamily || fallbackFont,sizePt:line.size,bold:line.bold,color:line.color};
    const runs = line.runs?.map(run => run.text).join('').trim() === line.text && !line.pairedTypography
        ? line.runs.map(run => pdfRunTypography(run,fallback))
        : [{text:line.text,typography:{...fallback}}];
    runs[0].text = runs[0].text.trimStart();
    runs.at(-1).text = runs.at(-1).text.trimEnd();
    if (sizeOverride != null) return runs.map(run => ({...run,typography:{...run.typography,sizePt:sizeOverride}}));
    return runs;
}
