import {strFromU8, strToU8} from 'fflate';
import {indexHwpxSection, packHwpxPackage, readHwpxPackage} from './hwpxPackage.js';
import {compact, indexCandidate} from './harnessNative.js';

const local = node => node?.name.split(':').at(-1);
const horizontalOverlap = (a, b) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]);

// Restrict automatic moves to a single nearby source table. Similar captions
// on other pages and candidates with two plausible owners remain review items.
export function bindSourceCaptionOwners(items) {
    const tables = Map.groupBy(items.filter(item => item.kind === 'table'), item => item.source.page);
    for (const caption of items.filter(item => item.kind === 'caption' && item.role === 'tableCaption')) {
        const box = caption.source.bbox;
        const owners = (tables.get(caption.source.page) ?? []).filter(table => {
            const grid = table.source.bbox;
            const gap = grid[1] - box[3];
            return gap >= -3 && gap < 28 && horizontalOverlap(box, grid) >= Math.min(15, (box[2] - box[0]) * .5);
        });
        if (owners.length === 1) caption.expectedOwnerId = owners[0].id;
    }
}

export async function repairCaptionOwner(bytes, inventory, captionId) {
    const caption = inventory.items.find(item => item.id === captionId && item.kind === 'caption');
    const table = inventory.items.find(item => item.id === caption?.expectedOwnerId && item.kind === 'table');
    if (!caption || !table) throw Error('Caption lacks unique source owner evidence');
    const before = await indexCandidate(bytes);
    const targets = before.items.filter(item => item.kind === 'table' && item.sourceTable === table.sourceTable && item.page === caption.source.page);
    const matches = before.items.filter(item => item.kind === 'caption' && item.page === caption.source.page && compact(item.text) === compact(caption.text));
    if (targets.length !== 1 || matches.length !== 1) throw Error('Caption and destination must have unique native bindings');
    const [target] = targets, [markup] = matches;
    if (markup.parent === target.key) return bytes;
    const section = target.address.section;
    if (markup.address.section !== section || before.items.some(item => item.kind === 'caption' && item.parent === target.key))
        throw Error('Caption move crosses a section or would replace an existing caption');
    const entries = readHwpxPackage(bytes);
    const xml = strFromU8(entries[section]);
    const {nodes} = indexHwpxSection(xml, section);
    const old = nodes.find(node => node.start === markup.address.offset && local(node) === 'caption');
    const destination = nodes.find(node => node.start === target.address.offset && local(node) === 'tbl');
    if (!old?.end || local(old.parent) !== 'tbl' || !destination?.closeStart ||
        (old.start >= destination.start && old.start < destination.end))
        throw Error('Caption move requires two distinct mounted tables');
    const firstRow = nodes.find(node => node.parent === destination && local(node) === 'tr');
    if (!firstRow) throw Error('Destination does not contain rows');
    const insertion = nodes.find(node => node.parent === destination && local(node) === 'inMargin' && node.start < firstRow.start) ?? firstRow;
    const edits = [
        {start: old.start, end: old.end, value: ''},
        {start: insertion.start, end: insertion.start, value: xml.slice(old.start, old.end)}
    ].sort((a, b) => b.start - a.start);
    let updated = xml;
    for (const edit of edits) updated = updated.slice(0, edit.start) + edit.value + updated.slice(edit.end);
    entries[section] = strToU8(updated);
    const candidate = packHwpxPackage(entries);
    const after = await indexCandidate(candidate);
    const repaired = after.items.filter(item => item.kind === 'caption' && item.page === caption.source.page && compact(item.text) === compact(caption.text));
    const destinationAfter = after.items.find(item => item.kind === 'table' && item.sourceTable === table.sourceTable && item.page === caption.source.page);
    const content = items => items.map(item => JSON.stringify([item.kind, item.text, item.rows, item.columns, item.row, item.column,
        item.rowSpan, item.colSpan, item.fileHash, item.number, item.field])).sort().join('\n');
    if (repaired.length !== 1 || repaired[0].parent !== destinationAfter?.key || content(before.items) !== content(after.items))
        throw Error('Save preservation failed after caption move');
    return candidate;
}
