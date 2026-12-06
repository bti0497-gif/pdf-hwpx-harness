const overlap = (left, right) => Math.max(0, Math.min(left[2], right[2]) - Math.max(left[0], right[0]));

export function pdfContentRegions(page,resolvedCharts){
    const tables=page.tables||[], images=page.images||[];
    const charts=resolvedCharts??pdfChartRegions({...page,tables,lines:page.lines||[]});
    const gridIds=new Set(charts.map(chart=>chart.id));
    return {charts,tables:tables.filter(table=>!gridIds.has(table.id)),images};
}

// Plot axes, grid marks and filled data markers can make a large sparse
// apparent table. Require the document's own figure caption as corroboration.
export function pdfChartRegions(page) {
    const matchingCaption = (lines, bbox, below) => lines.find(line => {
        const gap = below ? line.bbox[1] - bbox[3] : bbox[1] - line.bbox[3];
        return gap >= -2 && gap <= (below ? 45 : 26) &&
            overlap(line.bbox, bbox) >= Math.min(20, (line.bbox[2] - line.bbox[0]) * .6);
    });
    const figures = page.lines.filter(line => /^\s*[<〈\[(]?\s*그림\s*\d/.test(line.text));
    if (!figures.length) return [];
    const captions = page.lines.filter(line => /^\s*[<〈\[(]?\s*표\s*(?:\d|계속)/.test(line.text));
    const regions=page.tables.flatMap(({id,rows,columns,cells,bbox,rowHeights}) => {
        if (rows < 8 || columns < 8 || cells.length < 64 ||
            (bbox[2]-bbox[0])*(bbox[3]-bbox[1])>=page.widthPt*page.heightPt*.85 ||
            rowHeights.filter(height => height <= 8).length < rows * .65 ||
            cells.filter(cell => cell.text.trim()).length > cells.length * .22 ||
            matchingCaption(captions,bbox,false)) return [];
        const caption = matchingCaption(figures,bbox,true);
        return caption ? [{id,imageId:`${id}:chart`,bbox,captionBox:caption.bbox}] : [];
    });
    // Some PDF plots have a painted frame and ticks but no apparent table.
    // Use only a bounded frame corroborated by a figure caption, numeric
    // ticks and plotted marks. Keep nearby prose and real tables editable.
    const contains=(a,b)=>b[0]>=a[0]-1 && b[1]>=a[1]-1 && b[2]<=a[2]+1 && b[3]<=a[3]+1;
    const frames=[...(page.decorationFills||[]),...(page.vectorPaths||[])];
    for(const {bbox} of frames){
        const [x,y,right,bottom]=bbox,w=right-x,h=bottom-y;
        if(w<40||h<32||x<0||y<0||right>page.widthPt||bottom>page.heightPt||
            w*h>=page.widthPt*page.heightPt*.65||regions.some(r=>contains(r.bbox,bbox)||contains(bbox,r.bbox))||
            page.tables.some(t=>overlap(t.bbox,bbox)>1 && Math.min(t.bbox[3],bottom)-Math.max(t.bbox[1],y)>1))continue;
        const caption=matchingCaption(figures,bbox,true);
        if(!caption||regions.some(r=>r.captionBox===caption.bbox))continue;
        const ticks=page.lines.filter(l=>contains(bbox,l.bbox)&&/^\s*[-+]?\d+(?:[.,]\d+)*\s*%?\s*$/.test(l.text));
        const dataPaths=(page.vectorPaths||[]).filter(p=>p.bbox!==bbox && contains(bbox,p.bbox));
        if(ticks.length<2||!dataPaths.length)continue;
        const labels=page.lines.filter(l=>overlap(l.bbox,bbox)>1 &&
            Math.min(l.bbox[3],bottom)-Math.max(l.bbox[1],y)>1);
        if(labels.some(l=>!contains(bbox,l.bbox)||l.text.length>60))continue;
        const id=`pdf:p${page.number}:vector-plot${regions.length}`;
        regions.push({id,imageId:id+':chart',bbox,captionBox:caption.bbox});
    }
    return regions;
}

export function pdfChartGridRule(rule,bbox) {
    const horizontal = rule.axis === 'h';
    const axis = horizontal ? 0 : 1;
    const perpendicular = 1 - axis;
    const span = Math.min(rule.end,bbox[axis+2])-Math.max(rule.start,bbox[axis]);
    return rule.at >= bbox[perpendicular] && rule.at <= bbox[perpendicular+2] &&
        span > (rule.end-rule.start)*.8;
}

export function adjacentPdfTableBands(blocks) {
    const candidates = blocks.filter(block => block.kind === 'table' && !block.table.figureGrid && block.source?.bbox);
    const used = new Set(), bands = [];
    for (const left of candidates) {
        if (used.has(left)) continue;
        const a = left.source.bbox;
        const right = candidates.find(block => {
            if (used.has(block) || block === left) return false;
            const b = block.source.bbox;
            return a[2] <= b[0] && Math.min(a[3],b[3])-Math.max(a[1],b[1]) >= 18;
        });
        if (!right) continue;
        const b = right.source.bbox;
        const top = Math.min(a[1],b[1],left.captionSource?.bbox[1] ?? a[1],right.captionSource?.bbox[1] ?? b[1]);
        const bottom = Math.max(a[3],b[3]);
        // Keep normal flow if an independent block shares the same vertical band.
        if (blocks.some(block => block !== left && block !== right && block.kind !== 'picture' &&
            block.kind !== 'chart-label' && block.source?.bbox &&
            Math.min(bottom,block.source.bbox[3])-Math.max(top,block.source.bbox[1]) > 2)) continue;
        used.add(left); used.add(right);
        bands.push({blocks:[left,right],bbox:[a[0],top,b[2],bottom]});
    }
    return bands;
}
