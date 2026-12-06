import {strFromU8, strToU8} from 'fflate';
import {XMLValidator} from 'fast-xml-parser';
import {indexHwpxSection, packHwpxPackage, readHwpxPackage, removeStaleImagePreview, replaceHwpxSlots} from './hwpxPackage.js';
import {engineHash} from './engineContract.js';

const local = node => node.name.split(':').at(-1);
const ancestors = (node, names) => {
    for (let parent = node.parent; parent; parent = parent.parent) if (names.includes(local(parent))) return parent;
    return null;
};
const furnitureTags = ['header', 'footer'];
const typePage = node => local(node) === 'pageNum' || ['autoNum', 'newNum'].includes(local(node)) && node.attrs.numType === 'PAGE';
const location = section => Number(section.match(/section(\d+)\.xml$/)?.[1]) + 1;
const plainSlot = node => node.slot && (node.slot.plain || node.slot.textOnly);
const short = text => text.replace(/\s+/g, ' ').trim().slice(0, 100);
const range = n => Number.isInteger(n) && n >= 0 && n < 1000;
const label = {header: '머리말', footer: '꼬리말', running: '하시라 후보', pageNumber: '쪽 번호', table: '표'};
const scope = {ODD: '홀수 쪽', EVEN: '짝수 쪽', BOTH: '양쪽'};
const formats = {DIGIT: '숫자', ROMAN_CAPITAL: '로마 숫자 대문자', ROMAN_SMALL: '로마 숫자 소문자'};
const positions = {TOP_LEFT: '위 왼쪽', TOP_CENTER: '위 가운데', TOP_RIGHT: '위 오른쪽', BOTTOM_LEFT: '아래 왼쪽',
    BOTTOM_CENTER: '아래 가운데', BOTTOM_RIGHT: '아래 오른쪽', OUTSIDE_TOP: '위 바깥쪽',
    OUTSIDE_BOTTOM: '아래 바깥쪽', INSIDE_TOP: '위 안쪽', INSIDE_BOTTOM: '아래 안쪽'};

export function reportComponentPages(entries) {
    const value = entries['Contents/harness-source.json'];
    if (!value || value.length > 8 * 1024 * 1024) return new Map();
    try {
        const sections = JSON.parse(strFromU8(value)).sections;
        if (!Array.isArray(sections)) return new Map();
        return new Map(sections.map(item => [item.section, (Array.isArray(item.sourcePages) && item.sourcePages.length ?
            item.sourcePages : [item.sourcePage]).filter(page => Number.isInteger(page) && page > 0)]));
    } catch { return new Map(); }
}

function components(native, section, pages) {
    const byNode = new Map(), result = [], last = new Map(), counts = new Map();
    let lastParagraph;
    for (const node of native.nodes) {
        const type = local(node);
        const kind = furnitureTags.includes(type) ? type : type === 'tbl' ? 'table' : typePage(node) ||
            type === 'startNum' && location(section) === 1 && node.attrs.page !== undefined ? 'pageNumber' :
            type === 'drawText' && ancestors(node, furnitureTags) ? 'running' : null;
        if (kind) {
            const item = {node, kind, slots: [], cells: new Map(), count: (counts.get(kind) || 0) + 1};
            counts.set(kind, item.count);
            byNode.set(node, item);
            result.push(item);
        }
        if (typePage(node)) {
            const frame = byNode.get(ancestors(node, ['drawText']));
            if (frame) frame.pageField = true;
        }
        if (type === 'tc') byNode.get(ancestors(node, ['tbl']))?.cells.set(node, {slots: []});
        const cell = byNode.get(ancestors(node, ['tbl']))?.cells.get(ancestors(node, ['tc']));
        if (type === 'cellAddr' && cell) Object.assign(cell, {row: Number(node.attrs.rowAddr), column: Number(node.attrs.colAddr)});
        if (type === 'cellSpan' && cell) Object.assign(cell, {rowSpan: Number(node.attrs.rowSpan), columnSpan: Number(node.attrs.colSpan)});
        if (plainSlot(node)) {
            const slot = {...node.slot, nodeStart: node.start, nodeEnd: node.end};
            const table = byNode.get(ancestors(node, ['tbl']));
            const area = byNode.get(ancestors(node, furnitureTags));
            const frame = byNode.get(ancestors(node, ['drawText']));
            const paragraph = ancestors(node, ['p']);
            if (table) {
                if (cell) cell.slots.push(slot);
                else if (ancestors(node, ['caption'])) table.slots.push(slot);
            } else if (area) {
                area.slots.push(slot);
                frame?.slots.push(slot);
            } else if (node.slot.text.trim()) {
                last.set(paragraph, (last.get(paragraph) || '') + node.slot.text);
                lastParagraph = paragraph;
            }
        }
        if (type === 'tbl') {
            const p = ancestors(node, ['p']);
            const title = (p && last.get(p)) || (lastParagraph && last.get(lastParagraph));
            if (/^\s*[<〈\[]?\s*표\s*(?:[0-9]|계속)/.test(title || '')) byNode.get(node).nearCaption = title;
        }
    }
    return result.filter(item => item.kind !== 'running' || !item.pageField && item.slots.some(slot => slot.text.trim()))
        .map(item => {
            const {kind, node, count, slots} = item;
            let display = '', paragraph;
            for (const slot of slots) {
                if (slot.paragraphIndex !== paragraph) display += ' ';
                display += slot.text;
                paragraph = slot.paragraphIndex;
            }
            const text = short(display) || short(item.nearCaption || '');
            const role = kind === 'pageNumber' && ['newNum', 'startNum'].includes(local(node)) ? '시작 쪽 번호' : label[kind];
            const owner = furnitureTags.includes(kind) ? node : ancestors(node, furnitureTags);
            const pageRange = pages.length ? ' · 원본 PDF ' + (pages.length === 1 ? pages[0] : `${pages[0]}–${pages.at(-1)}`) + '쪽' : '';
            const where = `구역 ${location(section)}${pageRange}${owner ? ' · ' + (scope[owner.attrs.applyPageType] || scope.BOTH) : ''}`;
            const size = kind === 'table' ? `${node.attrs.rowCnt || '?'}행 × ${node.attrs.colCnt || '?'}열` : '';
            const summary = {id: String(node.start), section, kind, title: text || (kind === 'table' ? `표 ${count}` : role), scope: where, description: size,
                sourcePage: pages.length === 1 ? pages[0] : null};
            return {...item, summary};
        });
}

export function reportComponentSummaries(native, section, pages) {
    return components(native, section, pages).map(item => item.summary);
}

function open(input, section, id) {
    if (typeof section !== 'string' || typeof id !== 'string' || !/^Contents\/section\d+\.xml$/.test(section) || !/^\d+$/.test(id))
        throw new Error('선택한 구역과 편집 항목을 다시 확인하세요.');
    const entries = readHwpxPackage(input, name => name === section || name === 'Contents/harness-source.json');
    if (!entries[section]) throw new Error('선택한 구역을 다시 확인하세요.');
    const xml = strFromU8(entries[section]), native = indexHwpxSection(xml, section);
    const item = components(native, section, reportComponentPages(entries).get(section) || []).find(row => row.summary.id === id);
    if (!item) throw new Error('현재 작성본에 선택한 항목이 없습니다.');
    return {xml, native, item};
}

function textFields(slots, xml, label) {
    const groups = [];
    for (const slot of slots) {
        const group = groups.at(-1), previous = group?.at(-1);
        const gap = previous && previous.paragraphIndex === slot.paragraphIndex ? xml.slice(previous.nodeEnd, slot.nodeStart) : null;
        // A control between text runs (such as a PAGE number) is an edit boundary.
        if (gap !== null && /^\s*(?:<\/(?:[\w.-]+:)?run>\s*<(?:[\w.-]+:)?run\b[^>]*>\s*)?$/.test(gap))
            group.push(slot);
        else groups.push([slot]);
    }
    return groups.map((group, index) => ({id: group[0].id, kind: 'text',
        title: groups.length === 1 ? label : `${label} ${index + 1}`,
        value: group.map(slot => slot.text).join(''), group}));
}

function fieldList(item, native, xml) {
    if (item.kind !== 'pageNumber') return textFields(item.slots, xml, item.kind === 'table' ? '캡션' : '문구');
    const node = item.node;
    function attribute(tag, attr, title, kind, values) {
        const value = tag.attrs[attr] ?? '';
        const options = values ? Object.entries(values).map(([key, label]) => ({key, label})) : null;
        if (options && !Object.hasOwn(values, value)) options.unshift({key: value, label: '기존 형식 ' + value});
        return {id: attr, title, kind, value, options, tag, attr};
    }
    if (local(node) === 'pageNum') return [attribute(node, 'formatType', '번호 형식', 'choice', formats),
        attribute(node, 'pos', '위치', 'choice', positions), attribute(node, 'sideChar', '양쪽 장식 문자', 'short')];
    if (local(node) === 'newNum') return [attribute(node, 'num', '시작 번호', 'number')];
    if (local(node) === 'startNum') return [attribute(node, 'page', '시작 번호', 'number')];
    const form = native.nodes.find(n => n.parent === node && local(n) === 'autoNumFormat');
    return form ? [attribute(form, 'type', '번호 형식', 'choice', formats),
        attribute(form, 'prefixChar', '앞 장식 문자', 'short'), attribute(form, 'suffixChar', '뒤 장식 문자', 'short')] : [];
}

function cellFields(item, xml) {
    const rows = Number(item.node.attrs.rowCnt), columns = Number(item.node.attrs.colCnt);
    if (!range(rows) || !range(columns) || item.cells.size > 500) return [];
    return [...item.cells.values()].filter(cell => range(cell.row) && range(cell.column) && range(cell.rowSpan) && range(cell.columnSpan) &&
        cell.rowSpan > 0 && cell.columnSpan > 0 && cell.row + cell.rowSpan <= rows && cell.column + cell.columnSpan <= columns)
        .map(({slots, ...cell}) => ({...cell, fields: textFields(slots, xml, '셀 문구')}));
}

const publicField = ({group, tag, attr, ...field}) => field;

// Bind nearby body text by native position. A repeated caption in another section never grants edit access.
function tableContext(item, native, xml) {
    if (item.kind !== 'table') return {caption: [], related: []};
    const owner = ancestors(item.node, ['p']);
    if (!owner?.parent || local(owner.parent) !== 'sec') return {caption: [], related: []};
    const siblings = native.nodes.filter(n => n.parent === owner.parent && n.paragraph);
    const position = siblings.indexOf(owner);
    const tableOwners = new Set(native.nodes.filter(n => local(n) === 'tbl').map(n => ancestors(n, ['p'])));
    const nodes = new Map(native.nodes.filter(plainSlot).map(n => [n.slot.id, n]));
    const captionPattern = /^\s*[<〈\[]?\s*표\s*\d+(?:\s*[-.–]\s*\d+)*(?=[\s>〉\]:：]|$)/u;
    const paragraphText = p => p.paragraph.textSlots.map(slot => slot.text).join('').trim();
    function fields(p, label) {
        if (p.paragraph.textSlots.some(slot => !nodes.has(slot.id))) return [];
        return textFields(p.paragraph.textSlots.map(slot => {
            const n = nodes.get(slot.id);
            return {...slot, nodeStart: n.start, nodeEnd: n.end};
        }), xml, label);
    }
    const caption = [], related = [];
    if (!item.slots.length) {
        for (let i = position - 1; i >= 0; i--) {
            const p = siblings[i];
            if (tableOwners.has(p)) break;
            const value = paragraphText(p);
            if (!value) continue;
            if (captionPattern.test(value)) caption.push(...fields(p, '본문 캡션'));
            break;
        }
    }
    for (const p of siblings.slice(position + 1)) {
        if (tableOwners.has(p)) break;
        const value = paragraphText(p);
        if (!value) continue;
        if (captionPattern.test(value) || /^\s*(?:제?\s*\d+\s*장|\d+(?:\.\d+)+\s+|[<〈\[]?\s*그림\s*\d)/u.test(value)) break;
        related.push(...fields(p, '관련 설명문 후보'));
        if (related.length >= 3) break;
    }
    return {caption, related};
}

export function openReportComponent(input, sha, section, id) {
    const {item, native, xml} = open(input, section, id);
    const cells = item.kind === 'table' ? cellFields(item, xml) : [];
    const context = tableContext(item, native, xml);
    return {summary: item.summary, sourceSha256: sha, fields: [...fieldList(item, native, xml), ...context.caption].map(publicField),
        related: context.related.map(publicField),
        cells: cells.map(({fields, ...cell}) => ({...cell, fields: fields.map(publicField)})),
        rows: cells.length ? Number(item.node.attrs.rowCnt) : 0, columns: cells.length ? Number(item.node.attrs.colCnt) : 0};
}

const escapeAttr = value => value.replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;'}[c]));

function textEdits(section, field, value) {
    const before = [...field.value], after = [...value], minimum = Math.min(before.length, after.length);
    let start = 0, suffix = 0, offset = 0, inserted = false;
    while (start < minimum && before[start] === after[start]) start++;
    while (start + suffix < minimum && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
    const end = before.length - suffix, middle = after.slice(start, after.length - suffix).join('');
    return field.group.flatMap((slot, index) => {
        const slotText = [...slot.text], right = offset + slotText.length;
        // New text takes the first edited run's style. Untouched spans keep their original run.
        const insert = !inserted && (right > start || index === field.group.length - 1);
        const text = slotText.slice(0, Math.max(0, start - offset)).join('') + (insert ? middle : '') +
            slotText.slice(Math.max(0, end - offset)).join('');
        offset = right;
        inserted ||= insert;
        return text === slot.text ? [] : [{section, slotId: slot.id, expectedText: slot.text, value: text, wholeText: true}];
    });
}

export async function editReportComponent(input, sha, {section, id, sourceSha256, fields}) {
    if (sha !== sourceSha256 || !Array.isArray(fields) || !fields.length || fields.length > 2000)
        throw new Error('편집 중인 작성본 버전과 변경 내용을 확인하세요.');
    const {xml, item, native} = open(input, section, id);
    const context = tableContext(item, native, xml);
    const cells = cellFields(item, xml);
    const known = new Map([...fieldList(item, native, xml), ...context.caption, ...context.related,
        ...cells.flatMap(cell => cell.fields)].map(field => [field.id, field]));
    const edits = [], attrs = new Map();
    for (const {id, expected, value} of fields) {
        const field = known.get(id);
        if (!field || expected !== field.value || typeof value !== 'string' || value.length > 4000 || value === expected)
            throw new Error('선택 항목의 글자 또는 설정이 변경됐습니다. 다시 열어 주세요.');
        known.delete(id);
        if (field.group) {
            const normalized = value.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
            if (/[\p{Cc}\uFFFE\uFFFF]/u.test(normalized.replaceAll('\n', '')))
                throw new Error('글자와 줄바꿈만 입력할 수 있습니다.');
            edits.push(...textEdits(section, field, normalized));
        } else {
            if (field.kind === 'choice' && !field.options.some(option => option.key === value) ||
                field.kind === 'number' && !/^[1-9]\d{0,4}$/.test(value) ||
                field.kind === 'short' && (value.length > 20 || /\p{Cc}/u.test(value)))
                throw new Error('쪽 번호의 형식이나 시작 값, 장식 문자를 확인하세요.');
            if (!attrs.has(field.tag)) attrs.set(field.tag, []);
            attrs.get(field.tag).push([field.attr, value]);
        }
    }
    if (edits.length) {
        const output = await replaceHwpxSlots(input, sha, edits);
        const measured = fields.filter(change => change.measurementApproval);
        if (measured.length) {
            const rank = components(native, section, []).filter(row => row.kind === 'table')
                .findIndex(row => row.node === item.node);
            const entries = readHwpxPackage(output.bytes, name => name === section);
            const indexed = indexHwpxSection(strFromU8(entries[section]), section);
            const reopened = components(indexed, section, []).filter(row => row.kind === 'table')[rank];
            if (!reopened || reopened.node.attrs.rowCnt !== item.node.attrs.rowCnt ||
                reopened.node.attrs.colCnt !== item.node.attrs.colCnt ||
                reopened.node.attrs.id !== item.node.attrs.id)
                throw new Error('저장본에서 같은 측정 표를 다시 열 수 없습니다.');
            const saved = openReportComponent(output.bytes, await engineHash(output.bytes), section, reopened.summary.id);
            for (const change of measured) {
                const cell = cells.find(row => row.fields.some(field => field.id === change.id));
                const actual = cell
                    ? saved.cells.find(row => row.row === cell.row && row.column === cell.column)?.fields[
                        cell.fields.findIndex(field => field.id === change.id)]?.value
                    : saved.related[context.related.findIndex(field => field.id === change.id)]?.value;
                if (actual !== change.value.replace(/\r\n?/g, '\n'))
                    throw new Error('저장된 측정값과 단위가 승인한 값과 다릅니다.');
            }
        }
        return output;
    }
    if (!attrs.size) throw new Error('적용할 변경 내용이 없습니다.');
    if (await engineHash(input) !== sha) throw new Error('작성본 버전이 변경됐습니다. 항목을 다시 열어 주세요.');
    const patches = [];
    for (const [node, values] of attrs) {
        let startTag = xml.slice(node.start, node.openEnd);
        for (const [attr, value] of values) {
            const pattern = new RegExp(`(\\s${attr}\\s*=\\s*)(["'])[^"']*\\2`);
            startTag = pattern.test(startTag) ? startTag.replace(pattern, (_, prefix) => `${prefix}"${escapeAttr(value)}"`) :
                startTag.replace(/\s*\/?>$/, end => ` ${attr}="${escapeAttr(value)}"${end}`);
        }
        patches.push({begin: node.start, end: node.openEnd, value: startTag});
    }
    const paragraph = ancestors(item.node, ['p'])?.paragraph;
    for (const cache of paragraph?.layoutCaches || []) patches.push({...cache, value: ''});
    let result = xml;
    for (const patch of patches.sort((a, b) => b.begin - a.begin))
        result = result.slice(0, patch.begin) + patch.value + result.slice(patch.end);
    if (XMLValidator.validate(result) !== true) throw new Error('쪽 번호를 적용한 한글 구조를 확인할 수 없습니다.');
    const entries = readHwpxPackage(input);
    entries[section] = strToU8(result);
    removeStaleImagePreview(entries);
    return {bytes: packHwpxPackage(entries), changedSections: [section], needsHancomLayoutReview: true};
}
