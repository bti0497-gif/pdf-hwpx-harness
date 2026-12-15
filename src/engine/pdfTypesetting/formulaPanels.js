import {pdfColor} from '../pdfAppearance.js';

const inside = (a,b) => a && b && a[0]>=b[0]-1 && a[1]>=b[1]-1 && a[2]<=b[2]+1 && a[3]<=b[3]+1;
const intersects = (a,b) => a && Math.min(a[2],b[2])-Math.max(a[0],b[0])>1 &&
    Math.min(a[3],b[3])-Math.max(a[1],b[1])>1;
const compact = text => text.replace(/\s/gu,'');
const span = boxes => [Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
    Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];

// The frame and the interior rules must come from paint operations. A slash,
// a number or an underlined word alone cannot establish a fraction.
export function fractionFrames(fills=[],rules=[],tables=[]) {
    const horizontal=rules.filter(r=>r.axis==='h'&&!r.dash?.length);
    return fills.flatMap(fill=>{
        const {bbox}=fill, [left,top,right,bottom]=bbox;
        const shade=/^#([A-F0-9]{2})\1\1$/u.exec(pdfColor(fill.color));
        if(!shade || parseInt(shade[1],16)<128 || parseInt(shade[1],16)>249 ||
            bottom-top<16 || right-left<36 || tables.some(table=>intersects(table.bbox,bbox)))return [];
        const bars=horizontal.filter(r=>r.at>top+4&&r.at<bottom-4&&r.start>left+2&&r.end<right-2&&
            r.end-r.start>=Math.max(12,(right-left)*.12)).sort((a,b)=>a.at-b.at);
        // A filled stroke can leave two parallel edges in the operator list.
        const rows=bars.filter((bar,i)=>!i || bar.at-bars[i-1].at>1.8 ||
            Math.abs(bar.start-bars[i-1].start)>1 || Math.abs(bar.end-bars[i-1].end)>1);
        if(!rows.length||rows.length>32||rows.some((bar,i)=>i&&bar.at-rows[i-1].at<10))return [];
        return [{fill,bbox,rows}];
    });
}

// Don't soft-wrap across a separator or merge a left label into a numerator
// on a nearby baseline. Keep source ordinals intact for the inventory.
export function markFractionLines(blocks,frames) {
    for(const block of blocks)if(block.text&&frames.some(frame=>inside(block.source?.bbox,frame.bbox)))
        block.fractionLine=true;
}

function splitLanes(block,bar) {
    const {bbox}=block.source, {start,end}=bar;
    const side=box=>box[2]<=start+1?'left':box[0]>=end-1?'right':
        box[0]>=start-2&&box[2]<=end+2?'middle':null;
    const one=side(bbox);
    if(one)return [{block,side:one}];

    // PDF.js often puts both sides of the bar in one baseline. Only divide
    // the original runs at measured boundaries. A tab before the first glyph
    // of the new lane is already represented by its x origin.
    const runs=block.runs;
    const groups=[];
    if(runs?.length&&compact(runs.map(r=>r.text).join(''))===compact(block.text)){
        for(const run of runs){
            if(!run.text.trim()) {
                if(groups.length)groups.at(-1).runs.push(run);
                continue;
            }
            const key=run.bbox&&side(run.bbox);
            if(!key){groups.length=0;break;}
            if(groups.at(-1)?.side!==key)groups.push({side:key,runs:[]});
            const group=groups.at(-1);
            group.runs.push(group.runs.length?run:{...run,tabBeforePt:undefined});
        }
    }
    // A single paint spanning both ends can lose the internal tab. The
    // multiplication sign and its operand must be present in the source.
    // Use the observed outer edges with the bar endpoints as inner limits.
    if(!groups.length&&bbox[0]<start-2&&bbox[2]>end+2&&(!runs||runs.length<=1)){
        const at=block.text.search(/[×∙·⋅]\s*[\d(]/u);
        if(at>0)for(const [side,text,x,r] of [
            ['left',block.text.slice(0,at),bbox[0],start],
            ['right',block.text.slice(at),end,bbox[2]]
        ])groups.push({side,runs:[{...runs?.[0],text,bbox:[x,bbox[1],r,bbox[3]],tabBeforePt:undefined}],align:side==='right'?'RIGHT':'LEFT'});
    }
    if(groups.length<2||new Set(groups.map(g=>g.side)).size!==groups.length)return [];
    return groups.map(({side,runs,align},part)=>{
        const text=runs.map(r=>r.text).join('').trim();
        const bbox=span(runs.filter(r=>r.text.trim()).map(r=>r.bbox));
        const size=Math.max(...runs.map(r=>r.style?.size||block.size));
        const source={...block.source,bbox,formulaPart:{bbox:block.source.bbox,part,count:groups.length}};
        return {side,align,block:{...block,source,text,size,runs}};
    });
}

function positionLane(piece,band,bar) {
    const {block,side}=piece;
    const {bbox,baseline}=block.source;
    const size=block.size, top=baseline-.85*size;
    const [left,y,right,bottom]=band;
    const lane=side==='middle'?(baseline-.35*size<bar.at?'numerator':'denominator'):side;
    const edge=side==='left'?bar.start:side==='right'?right:bar.end;
    const floor=lane==='numerator'?bar.at-(bar.widthPt||.34)/2:bottom;
    const ceiling=lane==='denominator'?bar.at+(bar.widthPt||.34)/2:y;
    const x=bbox[0], maxX=piece.align==='RIGHT'?bbox[2]:edge;
    // Leave an entire em clear of the rule. A PDF glyph box includes
    // ascender/descender padding, so position by the ink baseline, not yMin.
    const start=Math.max(ceiling,Math.min(top,floor-size));
    if(Math.abs(start-top)>size*.4 || floor-start<size-.01 || maxX<=x || x<left-1)return null;
    const frame=[x,start,maxX,Math.min(floor,start+Math.max(size,bbox[3]-bbox[1],size*1.2))];
    return {...piece,lane,frame};
}

export function recoverFractionPanels(flow,frames) {
    const panels=[],claimed=new Set(),unresolved=[];
    for(const {fill,bbox,rows} of frames){
        const members=flow.filter(b=>intersects(b.source.bbox,bbox));
        if(members.length<3||members.some(b=>claimed.has(b)||!inside(b.source.bbox,bbox)||
            !b.text||b.vertical||b.pairedParagraph||b.source.titleOwner||!Number.isFinite(b.source.baseline)||
            !(b.size>0)||(b.flowLines?.length??1)>1||
            Number.isFinite(b.paintOrder)&&Number.isFinite(fill.operator)&&b.paintOrder<fill.operator))continue;
        const bands=rows.map((bar,i)=>({
            bar,parts:[],box:[bbox[0],i?(rows[i-1].at+bar.at)/2:bbox[1],bbox[2],
                i+1<rows.length?(bar.at+rows[i+1].at)/2:bbox[3]]
        }));
        let valid=true;
        for(const member of members){
            const center=member.source.baseline-.35*member.size;
            const row=bands.find(b=>center>=b.box[1]&&center<b.box[3]);
            if(!row){valid=false;break;}
            const pieces=splitLanes(member,row.bar);
            if(!pieces.length){valid=false;break;}
            for(const piece of pieces){
                const positioned=positionLane(piece,row.box,row.bar);
                if(!positioned){valid=false;break;}
                row.parts.push(positioned);
            }
            if(!valid)break;
        }
        for(const row of bands){
            if(!['numerator','denominator'].every(lane=>row.parts.some(p=>p.lane===lane))||
                !row.parts.some(p=>p.side!=='middle'))valid=false;
            for(const part of row.parts){
                // Independent fragments within one lane have separate x origins.
                const next=row.parts.filter(p=>p!==part&&p.lane===part.lane&&p.frame[0]>=part.frame[0])
                    .sort((a,b)=>a.frame[0]-b.frame[0])[0];
                if(next)part.frame[2]=Math.min(part.frame[2],next.frame[0]);
                if(part.frame[2]<part.block.source.bbox[2]-1||part.frame[2]<=part.frame[0])valid=false;
            }
        }
        if(!valid){unresolved.push(bbox);continue;}
        for(const block of members)claimed.add(block);
        panels.push({fill,bbox,bands});
    }
    return {panels,claimed,unresolved};
}
