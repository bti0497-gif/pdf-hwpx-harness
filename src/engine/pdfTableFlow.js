const tolerance=1.5;
const listMarker=/^\s*[·⋅ㆍ•◦]/u;
const overlaps=(a,b)=>Math.min(a[2],b[2])-Math.max(a[0],b[0])>1 && Math.min(a[3],b[3])-Math.max(a[1],b[1])>1;
const contains=(a,b)=>b[0]>=a[0]-1 && b[1]>=a[1]-1 && b[2]<=a[2]+1 && b[3]<=a[3]+1;
export const rulingBox=r=>r.axis==='h'?[r.start,r.at,r.end,r.at]:[r.at,r.start,r.at,r.end];

function covered(from,to,intervals){
    let end=from;
    for(const [a,b] of intervals.sort((p,q)=>p[0]-q[0])){
        if(a>end+tolerance)break;
        end=Math.max(end,b);
    }
    return end>=to-tolerance;
}

// PDF grid extraction normally requires internal dividers. A caption and four
// enclosing sides can also prove a one-cell text table. Reject nested grids,
// illustrations, ambiguous text and frames shared with neighbouring boxes.
function captionedFrames(page,tables,rules){
    const frames=[];
    const horizontals=rules.filter(r=>r.axis==='h'),verticals=rules.filter(r=>r.axis==='v');
    for(const caption of page.lines.filter(l=>/^\s*[<〈[(]?\s*표\s*\d/u.test(l.text))){
        const top=horizontals.filter(r=>r.at>=caption.bbox[3]-1 && r.at-caption.bbox[3]<30 &&
            Math.abs(r.start-caption.bbox[0])<6 && r.end>=caption.bbox[2]-1).sort((a,b)=>a.at-b.at)[0];
        if(!top)continue;
        const side=x=>verticals.find(r=>Math.abs(r.at-x)<=tolerance && Math.abs(r.start-top.at)<=tolerance);
        const left=side(top.start),right=side(top.end);
        if(!left||!right||Math.abs(left.end-right.end)>tolerance)continue;
        const bottom=horizontals.find(r=>Math.abs(r.at-left.end)<=tolerance &&
            Math.abs(r.start-left.at)<=tolerance && Math.abs(r.end-right.at)<=tolerance);
        if(!bottom)continue;
        const bbox=[left.at,top.at,right.at,bottom.at];
        if([...tables,...frames,...(page.charts||[]),...page.images].some(v=>overlaps(v.bbox,bbox)))continue;
        if(verticals.some(r=>r.at>left.at+tolerance&&r.at<right.at-tolerance && r.end>top.at && r.start<bottom.at) ||
            horizontals.some(r=>r.at>top.at+tolerance&&r.at<bottom.at-tolerance && r.start<=left.at+tolerance && r.end>=right.at-tolerance))continue;
        const lines=(page.ocr?.mergedLines||page.lines).filter(l=>overlaps(bbox,l.bbox));
        if(!lines.length||lines.some(l=>!contains(bbox,l.bbox)||l.vertical))continue;
        const id='pdf:p'+page.number+':frame'+frames.length;
        frames.push({id,bbox,rows:1,columns:1,headerRows:[],columnWidths:[right.at-left.at],rowHeights:[bottom.at-top.at],
            cells:[{id:id+':0',bbox,row:0,column:0,rowSpan:1,colSpan:1,text:lines.map(l=>l.text).join('\n'),
                size:lines[0].size,fonts:lines[0].fonts,align:'LEFT',lines,borders:{}}]});
    }
    return frames;
}

export function restoreTableRulings(page){
    const rules=page.decorationLines||[],claimed=new Map(),residual=[],decisions=[];
    const frames=captionedFrames(page,page.tables,rules);
    const tables=[...page.tables,...frames].map(table=>{
        const cells=table.cells.map(cell=>{
            if(!cell.bbox)return cell;
            const [l,t,r,b]=cell.bbox,borders={...cell.borders};
            for(const [side,axis,at,from,to] of [['left','v',l,t,b],['right','v',r,t,b],['top','h',t,l,r],['bottom','h',b,l,r]]){
                const strokes=rules.filter(s=>s.axis===axis&&Math.abs(s.at-at)<=tolerance && s.start<to && s.end>from);
                const full=covered(from,to,strokes.map(s=>[s.start,s.end]));
                // A filled grid can leave just a short stroke at each corner.
                // Its existing inferred border supplies the rest of that side.
                const parts=full?strokes:strokes.filter(s=>borders[side]?.type && borders[side].type!=='NONE' &&
                    (Math.abs(s.start-from)<=tolerance || Math.abs(s.end-to)<=tolerance ||
                     (s.start<=from+2 && s.end>=to-2)));
                if(!parts.length)continue;
                const strongest=parts.reduce((a,b)=>(a.widthPt||0)>=(b.widthPt||0)?a:b);
                if(!borders[side]||borders[side].type==='NONE')borders[side]={type:strongest.dash?.length?'DASH':'SOLID',color:strongest.color,widthPt:strongest.widthPt};
                for(const s of parts){
                    if(!claimed.has(s))claimed.set(s,[]);
                    claimed.get(s).push([Math.max(from,s.start),Math.min(to,s.end)]);
                }
            }
            return Object.keys(borders).length?{...cell,borders}:{...cell};
        });
        return {...table,cells};
    });
    for(const [i,s] of rules.entries()){
        const spans=claimed.get(s)||[];
        let end=s.start;
        const remaining=[];
        for(const [a,b] of spans.sort((p,q)=>p[0]-q[0])){
            if(a>end+tolerance)remaining.push({...s,start:end,end:a});
            end=Math.max(end,b);
        }
        if(!spans.length)remaining.push(s);
        else if(end<s.end-tolerance)remaining.push({...s,start:end});
        for(const part of remaining){
            const box=rulingBox(part);
            const touching=tables.find(t=>box[2]>=t.bbox[0]-1&&box[0]<=t.bbox[2]+1&&box[3]>=t.bbox[1]-1&&box[1]<=t.bbox[3]+1);
            const cell=touching?.cells.find(c=>c.bbox&&contains(c.bbox,box));
            const line=part.axis==='h'&&cell?.lines?.find(l=>Math.abs(l.baseline-part.at)<3 &&
                l.runs?.some(r=>r.bbox && (r.bbox[0]+r.bbox[2])/2>=part.start-1 && (r.bbox[0]+r.bbox[2])/2<=part.end+1));
            if(line){
                (cell.underlines??=[]).push({line:cell.lines.indexOf(line),start:part.start,end:part.end,color:part.color});
                decisions.push({i,reason:'cell-text-underline',table:touching.id});continue;
            }
            residual.push(part);
            decisions.push({i,reason:touching?'no-complete-cell-edge':'outside-grid',table:touching?.id});
        }
        if(spans.length)decisions.push({i,reason:'cell-border'});
    }
    return {tables,rules:residual,decisions};
}

// Preserve verified per-run typography while converting physical PDF lines to
// soft wrapping. Explicit paragraphs from a paired native source take priority.
export function flowingCellParagraphs(cell,rows,natural=false){
    const lines=cell.text.split(/\r\n?|\n/u);
    if(lines.length===1 && !cell.underlines?.length)return rows;
    const out=[];
    for(let i=0;i<lines.length;i++){
        const text=lines[i].trim();
        if(!text)continue;
        const row=rows?.[i];
        const prior=out.at(-1);
        const separate=natural&&/^(?:[-–—▪●○]\s+|\d+[.)]\s+|[가-힣]\)\s+|[A-Z]상\s*[:：])/u.test(text);
        const join=prior && !listMarker.test(text) && !separate;
        const space=join && !/[-‐‑(（/]$/u.test(prior.text) && !/^[,.;:!?、。)）]/u.test(text)?' ':'';
        if(!join)out.push({text:'',...(row?{runs:[],layout:{...row.layout,height:natural?180:120,spacing:'PERCENT'}}:{})});
        const p=out.at(-1);
        if(row){const runs=row.runs.map(r=>({...r}));if(runs.length)runs[0].text=space+runs[0].text;p.runs.push(...runs);}
        p.text+=space+text;
    }
    return out.length?out:[{text:''}];
}

// A column of independently aligned magnitudes is a scale, with one value at
// each observed position. Joining it as prose lets a narrower renderer wrap a
// magnitude in the middle and makes the merged cell increase the table height.
export function cellHasNumericScale(cell){
    return cell.rowSpan>1&&cell.bbox?.length===4&&cell.lines?.length>=4&&cell.lines.map(line=>line.text).join('\n')===cell.text&&
        cell.lines.every((line,index)=>/^[+−-]?\d+(?:[.,]\d+)*$/u.test(line.text.trim())&&
            Number.isFinite(line.size)&&line.size>=5&&line.size<=24&&line.baseline>cell.bbox[1]&&line.baseline<=cell.bbox[3]&&
            (!index||line.baseline-cell.lines[index-1].baseline>=line.size));
}
