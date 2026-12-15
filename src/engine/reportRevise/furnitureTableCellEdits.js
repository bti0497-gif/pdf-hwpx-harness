import { strFromU8, strToU8 } from 'fflate';
import {packOrderedHwpx} from '../hwpxPackage.js';
import { engineHash, requireEngine } from '../engineContract.js';
import { indexHwpxSection, readHwpxPackage } from '../hwpxPackage.js';

const MANIFEST = 'Contents/content.hpf';
const OPF = 'http://www.idpf.org/2007/opf/';
const supported = (condition, message) => requireEngine(condition, 'UNSUPPORTED_FURNITURE_TABLE', message);
const local = node => node.name.split(':').at(-1);
const xmlText = value => value.replace(/[&<>]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);

function splice(value, { start, end }, replacement) {
    return value.slice(0, start) + replacement + value.slice(end);
}

function writePackage(entries) {
    const ordered = Object.create(null);
    const mtime = new Date(2000, 0, 1);
    if (entries.mimetype) ordered.mimetype = [entries.mimetype, { level: 0, mtime }];
    for (const [name, bytes] of Object.entries(entries)) {
        if (name !== 'mimetype') ordered[name] = [bytes, { mtime, ...(/\.(?:png|jpe?g)$/i.test(name) ? { level: 0 } : {}) }];
    }
    return packOrderedHwpx(ordered);
}

function attributes(xml, node) {
    const raw = xml.slice(node.start, node.openEnd);
    return new Map([...raw.matchAll(/\s+([\w.:-]+)\s*=\s*(["'])(.*?)\2/gs)]
        .map(([, key, , value]) => [key, value]));
}

function namespaceAt(xml, node) {
    const colon = node.name.indexOf(':');
    const key = colon < 0 ? 'xmlns' : `xmlns:${node.name.slice(0, colon)}`;
    for (let scope = node; scope; scope = scope.parent) {
        const value = attributes(xml, scope).get(key);
        if (value !== undefined) return value;
    }
}

const packagePath = value => value?.replace(/^\.\//, '');

function manifestOf(entries) {
    supported(entries[MANIFEST], 'The picture does not have a package manifest.');
    const xml = strFromU8(entries[MANIFEST]);
    const { nodes } = indexHwpxSection(xml, MANIFEST);
    const inOpf = (node, name) => local(node) === name && [OPF, OPF.slice(0, -1)].includes(namespaceAt(xml, node));
    const packages = nodes.filter(node => !node.parent && inOpf(node, 'package'));
    const manifests = nodes.filter(node => node.parent === packages[0] && inOpf(node, 'manifest'));
    supported(packages.length === 1 && manifests.length === 1, 'The picture manifest is ambiguous.');
    const manifest = manifests[0];
    const items = nodes.filter(node => node.parent === manifest && inOpf(node, 'item'))
        .map(item => Object.fromEntries(attributes(xml, item)));
    return { xml, manifest, items };
}

export async function readFurnitureCellImage(entries, binaryId) {
    const { items } = manifestOf(entries);
    const matches = items.filter(item => item.id === binaryId);
    const item = matches[0];
    const path = packagePath(item?.href);
    const mime = item?.['media-type'];
    const bytes = path && entries[path];
    supported(matches.length === 1 && items.filter(entry => packagePath(entry.href) === path).length === 1 &&
        /^BinData\/[\w.-]+\.(?:png|jpe?g)$/i.test(path ?? '') &&
        ['image/png', 'image/jpeg'].includes(mime) && [item.isEmbeded, item.isEmbedded].every(value => value === undefined || value === '1') &&
        bytes?.length > 0,
    'The picture does not resolve to a unique embedded PNG or JPEG.');
    return { binaryId, mime, path, sha256: await engineHash(bytes), size: bytes.length };
}

export function changeFurnitureCellText(input, section, ownership, expected, value) {
    const { text, textSpan } = ownership.cell;
    supported(textSpan && text === expected && typeof value === 'string' && value !== expected && value.trim() === value &&
        value.length > 0 && value.length <= 240 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value),
    'Supply one exact, nonempty single-line cell text change.');
    const entries = readHwpxPackage(input);
    const xml = strFromU8(entries[section]);
    const native=indexHwpxSection(xml,section);
    const paragraph=native.paragraphs.find(p=>p.textSlots.some(s=>s.begin===textSpan.start&&s.end===textSpan.end));
    supported(paragraph,'The selected cell text has no unique paragraph.');
    const patches=[...paragraph.layoutCaches.map(c=>({start:c.begin,end:c.end,text:''})),{...textSpan,text:xmlText(value)}];
    entries[section]=strToU8(patches.sort((a,b)=>b.start-a.start).reduce((out,p)=>splice(out,p,p.text),xml));
    return writePackage(entries);
}

export async function changeFurnitureCellPicture(input, section, ownership, normalized) {
    const { pictureSpan, binaryItemIds } = ownership.cell;
    supported(pictureSpan && binaryItemIds?.length === 1, 'The cell does not contain one addressable picture.');
    const entries = readHwpxPackage(input);
    const previous = await readFurnitureCellImage(entries, binaryItemIds[0]);
    supported(normalized?.bytes instanceof Uint8Array && normalized.mime === previous.mime &&
        normalized.bytes.length > 0 && normalized.bytes.length <= 16 * 1024 * 1024,
    'The normalized replacement must match the existing picture format.');
    const sha = await engineHash(normalized.bytes);
    supported(sha !== previous.sha256, 'The replacement picture is identical to the existing picture.');
    const { xml: manifestXml, manifest, items } = manifestOf(entries);
    const id = `harnessFurniture${sha.slice(0, 32)}`;
    const path = `BinData/${id}.${previous.mime === 'image/png' ? 'png' : 'jpg'}`;
    if (items.some(item => item.id === id || packagePath(item.href) === path) || Object.hasOwn(entries, path)) {
        const existing = await readFurnitureCellImage(entries, id);
        supported(existing.path === path && existing.sha256 === sha && existing.mime === previous.mime,
            'The replacement picture package address is already in use.');
    } else {
        const colon = manifest.name.indexOf(':');
        const itemName = colon === -1 ? 'item' : `${manifest.name.slice(0, colon)}:item`;
        const item = `<${itemName} id="${id}" href="${path}" media-type="${previous.mime}" isEmbeded="1"/>`;
        entries[MANIFEST] = strToU8(splice(manifestXml, { start: manifest.closeStart, end: manifest.closeStart }, item));
        entries[path] = normalized.bytes;
    }
    const xml = strFromU8(entries[section]);
    const picture = xml.slice(pictureSpan.start, pictureSpan.end);
    const refs = [...picture.matchAll(/\sbinaryItemIDRef\s*=\s*(["'])([^"']+)\1/g)];
    supported(refs.length === 1 && refs[0][2] === previous.binaryId, 'The native picture reference is ambiguous.');
    const reference = refs[0];
    const start = reference.index + reference[0].indexOf(reference[1]) + 1;
    const nextPicture = splice(picture, { start, end: start + previous.binaryId.length }, id);
    entries[section] = strToU8(splice(xml, pictureSpan, nextPicture));
    return writePackage(entries);
}
