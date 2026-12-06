import {sourceLineRanges} from '../pdfBodyFlow.js';

const listLead=/^(?:[①-⑳❶-❿㉑-㉟㊱-㊿]|[-–•●○▪]\s|\d{1,2}[.)]\s)/u;
const startsParagraph=/^(?:[•●○▪■□◆◇※*]|[-–]\s|\(?\d+(?:\.\d+)*[.)]\s|[가-힣A-Za-z][.)]\s|[<(〈]?(?:표|그림)\s*\d)/;
const endsSentence=/[.!?。！？]["'”’)]?$/;
const baseline=block=>block.source.baseline??block.source.bbox[1]+block.size;

function canMergeHangingList(lead,cont,rightEdge){
    if(lead?.kind!=='paragraph'||cont?.kind!=='paragraph'||lead.pairedParagraph||cont.pairedParagraph||
        lead.vertical||cont.vertical||cont.pageBreak||!lead.text||!cont.text||!lead.source?.bbox||!cont.source?.bbox)return false;
    if(lead.flowLines?.length>1||!listLead.test(lead.text)||listLead.test(cont.text)||startsParagraph.test(cont.text))return false;
    if(lead.runs?.some(run=>run.tabBeforePt)||cont.runs?.some(run=>run.tabBeforePt))return false;
    const contLines=cont.flowLines?.length?cont.flowLines:[cont];
    const firstCont=contLines[0];
    const a=lead.source.bbox,b=firstCont.source.bbox;
    const size=firstCont.size??cont.size,hang=b[0]-a[0],pitch=baseline(firstCont)-baseline(lead);
    if(!Number.isFinite(size)||Math.abs((lead.size??0)-size)>0.6||Boolean(lead.bold)!==Boolean(cont.bold))return false;
    if(hang<size*0.45||hang>size*2.1||pitch<size||pitch>size*2.75)return false;
    if(contLines.length>1&&Math.abs(pitch-(baseline(contLines[1])-baseline(firstCont)))>2)return false;
    const available=rightEdge-b[0],filled=a[2]-b[0];
    return filled>=Math.min(available*0.68,27*size)&&(!endsSentence.test(lead.text)||filled>=available*0.91);
}

/**
 * Merges a single-line list item lead with its hanging-indented continuation lines
 * into one multi-line paragraph so alignment and line wrapping treat it uniformly.
 */
export function mergeHangingListParagraphs(blocks,rightEdge){
    const result=[];
    for(let i=0;i<blocks.length;i++){
        const lead=blocks[i],next=blocks[i+1];
        if(!canMergeHangingList(lead,next,rightEdge)){
            result.push(lead);
            continue;
        }
        const flowLines=[lead,...(next.flowLines?.length?next.flowLines:[next])];
        const boxes=flowLines.map(line=>line.source.bbox);
        const flowText=flowLines.map((line,idx)=>{
            const prev=flowLines[idx-1]?.text;
            return (prev&&!/[-\u2010\u2011]$/.test(prev)&&!/^[,.;:!?、。)]/.test(line.text)?' ':'')+line.text;
        });
        const lines=flowLines.flatMap(line=>line.source.lines||[line.source.line]);
        const last=flowLines.at(-1);
        result.push({
            ...lead,
            text:flowText.join(''),
            flowLines,
            flowText,
            lineHeight:(baseline(last)-baseline(lead))/(flowLines.length-1),
            source:{
                ...lead.source,
                lines,
                fragments:sourceLineRanges(flowLines),
                bbox:[Math.min(...boxes.map(box=>box[0])),lead.source.bbox[1],Math.max(...boxes.map(box=>box[2])),last.source.bbox[3]],
            },
        });
        i++;
    }
    return result;
}
