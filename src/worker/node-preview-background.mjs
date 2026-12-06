import {indexHwpxSection} from '../engine/hwpxPackage.js';
import {backgroundLayerMoves,behindTextFills} from './rhwp-background-layer.mjs';

export function correctPreviewBackground(svg, doc, page) {
    const fills = behindTextFills(doc,page);
    if (!fills.length) return svg;
    const {nodes} = indexHwpxSection(svg, 'preview');
    const edits = backgroundLayerMoves(nodes,fills).flatMap(({rect,before}) => [
        {start: rect.start, end: rect.end, insert: ''},
        {start: before.start, end: before.start, insert: svg.slice(rect.start,rect.end)}
    ]).sort((a,b) => b.start-a.start);
    for (const {start,end,insert} of edits) svg = svg.slice(0,start)+insert+svg.slice(end);
    return svg;
}
