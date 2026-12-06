import {isPdfPageNumber,pdfPrintedPageNumber} from '../pdfRestoration.js';

// A shadow may contain a second copy of the entire label. Collapse only a
// measured pair. Multiple fields, logos, artwork and vertical text retain their layout.
export function simpleFurnitureLine(area) {
    if (!area?.lines?.length || ['images','tables','paths'].some(k=>area[k]?.length) ||
        area.rules?.some(r=>r.axis!=='h') || area.fills?.some(f=>f.bbox[3]-f.bbox[1]>5)) return null;
    const [line,shadow]=area.lines;
    if (line.vertical || !line.bbox) return null;
    if (area.lines.length===1) return line;
    if (area.lines.length!==2 || line.text!==shadow.text) return null;
    const effect=area.textEffects?.find(e=>e.kind==='offset-text-layers' && e.text===line.text);
    return effect ? area.lines.find(l=>l.color===effect.foregroundColor) : null;
}

// One occurrence on an odd PDF page is not evidence of an odd-page header.
// Require two complete alternating pairs of consecutive body pages in the same chapter.
export function classifyFurnitureScope(areas, pages) {
    const byPage = new Map(pages.map(p => [p.number,p]));
    const byKind = new Map(areas.map(a => [a.kind + ':' + a.sourcePage,a]));
    for (const area of areas) {
        area.applyPageType = 'BOTH';
        area.scopeEvidence = null;
    }
    function signature(area) {
        if (!area?.lines?.length) return null;
        return area.lines.map(line => {
            const text = area.kind === 'footer' && isPdfPageNumber(line.text) ? line.text.replace(/\d+/,'#') : line.text;
            return {text, x:line.bbox[0], y:line.bbox[1]};
        });
    }
    function matches(a,b) {
        return a && b && a.length===b.length && a.every((v,i) => v.text===b[i].text &&
            Math.abs(v.x-b[i].x)<=3 && Math.abs(v.y-b[i].y)<=3);
    }
    for (const page of pages) {
        const group = Array.from({length:4},(_,i)=>byPage.get(page.number+i));
        if (!group.every(p=>p?.kind==='body' && p.chapter===page.chapter && p.widthPt===page.widthPt && p.heightPt===page.heightPt)) continue;
        for (const kind of ['header','footer']) {
            const rows=group.map(p=>byKind.get(kind+':'+p.number));
            const [a,b,c,d]=rows.map(signature);
            if (!matches(a,c) || !matches(b,d) || matches(a,b)) continue;
            for (const row of rows) {
                row.scopeEvidence = {origin:'inferred', method:'alternating-text-and-position', pages:group.map(p=>p.number)};
                const sourcePage=byPage.get(row.sourcePage);
                const printed=sourcePage.printedPageNumber ?? pdfPrintedPageNumber(sourcePage);
                row.applyPageType = (printed ?? row.sourcePage)%2 ? 'ODD' : 'EVEN';
            }
        }
    }
    // Learn a numbered chapter title on one side and the same running label
    // on the other. Require independent chapters and retain the observed side,
    // page dimensions, baseline and alignment before extending the rule.
    const chapterTitle=t=>t?.replace(/\s/g,'').replace(/^(?:제(\d+)장|(\d+)[.장])/,(_,a,b)=>(a||b)+'.');
    const observations=[];
    for (const page of pages) {
        const area=byKind.get('header:'+page.number), line=simpleFurnitureLine(area);
        if (!line || page.kind==='blank') continue;
        const chapter=chapterTitle(page.chapter), title=chapterTitle(line.text);
        const role=/^\d+\./.test(title) && title===chapter?'chapter': 'label';
        const parity=((page.printedPageNumber??pdfPrintedPageNumber(page)??page.number)%2)?'ODD':'EVEN';
        const edge=(line.bbox[0]+line.bbox[2])/2<page.widthPt/2?line.bbox[0]:line.bbox[2]-page.widthPt;
        observations.push({page,area,line,chapter,role,parity,edge});
    }
    // Independent short chapters can establish the same template even when
    // the document has no four-page chapter. Each witness chapter must show
    // both its own title and the common label on opposite printed sides.
    const paired=observations.filter(o=>observations.some(p=>p.chapter===o.chapter &&
        p.role!==o.role && p.parity!==o.parity && p.page.widthPt===o.page.widthPt &&
        p.page.heightPt===o.page.heightPt && Math.abs(p.page.number-o.page.number)===1));
    const known=observations.filter(o=>o.area.scopeEvidence || paired.includes(o));
    for (const o of observations.filter(o=>!o.area.scopeEvidence)) {
        const matching=known.filter(k=>k.role===o.role &&
            (o.role==='chapter'||k.line.text===o.line.text) && k.page.widthPt===o.page.widthPt &&
            k.page.heightPt===o.page.heightPt && Math.abs(k.edge-o.edge)<=3 &&
            Math.abs(k.line.bbox[1]-o.line.bbox[1])<=3);
        if(matching.some(k=>k.parity!==o.parity))continue;
        const witnesses=matching.filter(k=>k.parity===o.parity);
        if(new Set(witnesses.map(k=>k.chapter)).size<2)continue;
        o.area.applyPageType=o.parity;
        o.area.scopeEvidence={origin:'inferred',method:'document-running-header',pages:[...new Map(witnesses.map(k=>[k.chapter,k.page.number])).values()]};
    }
}

export function printedSideCharacter(text) {
    const match=text?.trim().match(/^([-–—−])\s*\d+\s*([-–—−])$/);
    return match && match[1]===match[2] ? match[1] : '';
}
