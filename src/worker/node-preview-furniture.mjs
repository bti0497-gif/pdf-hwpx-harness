import {strFromU8} from 'fflate';
import {indexHwpxSection} from '../engine/hwpxPackage.js';

const method = 'generated-pdf-header-top-footer-body-end/1';
const svgUnits = value => Number(value) / 75;
const signature = values => values.every(Number.isFinite) ? values.map(value => Math.round(value * 1000)).join(':') : null;

// RHWP 0.8.7 draws generated PAPER text boxes in furniture using the local offsets
// as paper coordinates. Translate only SVG frames that match the archived geometry.
export function alignPreviewFurniture(svg, entries, info) {
    const unchanged = {svg, count: 0};
    const metadata = entries['Contents/harness-source.json'];
    if (!metadata || metadata.length > 8 * 1024 * 1024 || !Number.isInteger(info.sectionIndex)) return unchanged;
    let provenance;
    try { provenance = JSON.parse(strFromU8(metadata)); } catch { return unchanged; }
    if (provenance?.schema !== 'hwpx-harness-pdf-provenance/1' || provenance.mode !== 'reference' ||
        !Array.isArray(provenance.sections) || !Array.isArray(provenance.furnitureCoordinates)) return unchanged;
    const section = `Contents/section${info.sectionIndex}.xml`;
    const sourcePage = provenance.sections.find(item => item?.section === section)?.sourcePage;
    const evidence = provenance.furnitureCoordinates.find(item => item?.sourcePage === sourcePage && item?.method === method);
    if (!Number.isInteger(sourcePage) || !entries[section] || !Array.isArray(evidence?.changes)) return unchanged;

    const native = indexHwpxSection(strFromU8(entries[section]), section).nodes;
    const boxes = new Map();
    for (const shape of native.filter(node => node.name === 'hp:rect')) {
        let area = shape.parent;
        while (area && area.name !== 'hp:header' && area.name !== 'hp:footer') area = area.parent;
        if (!area) continue;
        const change = evidence.changes.find(item => item?.objectId === shape.attrs.id && `hp:${item.area}` === area.name);
        if (!change || !native.some(node => node.parent === shape && node.name === 'hp:drawText')) continue;
        const position = native.find(node => node.parent === shape && node.name === 'hp:pos')?.attrs;
        const size = native.find(node => node.parent === shape && node.name === 'hp:sz')?.attrs;
        if (!size || position?.horzRelTo !== 'PAPER' || position.vertRelTo !== 'PAPER' ||
            Number(position.horzOffset) !== change.localOffset?.x || Number(position.vertOffset) !== change.localOffset?.y) continue;
        const {x, y} = change.containerOrigin ?? {};
        if (![x,y].every(Number.isSafeInteger) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6 ||
            x + change.localOffset.x !== change.sourcePaperOffset?.x || y + change.localOffset.y !== change.sourcePaperOffset?.y) continue;
        const key = signature([position.horzOffset, position.vertOffset, size.width, size.height].map(svgUnits));
        if (key) boxes.set(key, boxes.has(key) ? null : {x: svgUnits(x), y: svgUnits(y)});
    }
    if (!boxes.size) return unchanged;

    const matches = new Map(), nodes = indexHwpxSection(svg, 'preview').nodes;
    for (const [i, rect] of nodes.entries()) {
        const group = nodes[i+1];
        if (rect.name !== 'rect' || rect.attrs.fill !== 'none' || group?.name !== 'g' || group.parent !== rect.parent ||
            !/^url\(#textbox-clip-\d+\)$/.test(group.attrs['clip-path'] ?? '')) continue;
        const key = signature(['x', 'y', 'width', 'height'].map(name => Number(rect.attrs[name])));
        if (boxes.get(key)) matches.set(key, matches.has(key) ? null : {start: rect.start, end: group.end, offset: boxes.get(key)});
    }
    const patches = [...matches.values()].filter(Boolean).sort((a,b) => b.start-a.start);
    if (patches.some((patch,i) => i > 0 && patch.end > patches[i-1].start)) return unchanged;
    for (const {start, end, offset} of patches)
        svg = `${svg.slice(0,start)}<g transform="translate(${offset.x} ${offset.y})">${svg.slice(start,end)}</g>${svg.slice(end)}`;
    return {svg, count: patches.length};
}
