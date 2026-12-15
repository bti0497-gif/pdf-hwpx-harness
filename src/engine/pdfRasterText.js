const width = box => box[2] - box[0];
const height = box => box[3] - box[1];
const center = (box, axis) => (box[axis] + box[axis + 2]) / 2;
const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const horizontalOverlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
const overlaps = (a, b) => horizontalOverlap(a, b) > 1 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 1;

// Hancom PDF exports can break lines into adjacent 600-dpi bitmap strips.
export function isHancomTextStrip(image, pixelWidth, pixelHeight) {
    const w = width(image.bbox), h = height(image.bbox);
    const [a, b, c, d] = image.transform;
    const rates = [pixelWidth / w, pixelHeight / h];
    return image.kind === 'text-raster' && w >= 2 && h >= 8 && h <= 25 &&
        Math.abs(b) + Math.abs(c) < 0.1 && Math.abs(Math.abs(a) - w) < .12 &&
        Math.abs(Math.abs(d) - h) < .12 && rates.every(rate => rate >= 7.5 && rate <= 9.1);
}

export function rasterStripGroups(strips) {
    const rows = [];
    for (const image of [...strips].sort((a, b) => a.bbox[1] - b.bbox[1])) {
        const first = rows.at(-1)?.[0];
        if (first && Math.abs(first.bbox[1] - image.bbox[1]) < 1.15 &&
            Math.abs(height(first.bbox) - height(image.bbox)) < 1.75) rows.at(-1).push(image);
        else rows.push([image]);
    }
    return rows.flatMap(row => {
        const result = [];
        for (const image of row.sort((a, b) => a.bbox[0] - b.bbox[0])) {
            const group = result.at(-1);
            if (group && image.bbox[0] - group.box[2] < 5) {
                group.images.push(image);
                group.box = union(group.box, image.bbox);
            } else result.push({box: image.bbox, images: [image]});
        }
        return result;
    });
}

// Windows OCR can read a small round list marker as a zero. Measure the actual
// ink (not the padded OCR box). Full-size zeros and unit-leading runs stay text.
export function markerInk(rgba, width, height) {
    let left=width, top=height, right=-1, bottom=-1, ink=0;
    const dark=(x,y)=>rgba[(y*width+x)*4]<130 && rgba[(y*width+x)*4+3]>180;
    for (let y=0;y<height;y++) for (let x=0;x<width;x++) if (dark(x,y)) {
        left=Math.min(left,x); right=Math.max(right,x);
        top=Math.min(top,y); bottom=Math.max(bottom,y); ink++;
    }
    const w=right-left+1, h=bottom-top+1;
    if (w<5 || h<5) return null;
    const centerInk=dark(Math.round((left+right)/2),Math.round((top+bottom)/2));
    const corners=[[0,0],[1,0],[0,1],[1,1]].filter(([x,y])=>dark(x?right:left,y?bottom:top)).length;
    return {w,h,fill:ink/(w*h),centerInk,corners};
}

export function leadingMarker(hits, atLineStart) {
    const [first,next]=hits;
    if (!atLineStart || !next || !/^[0Oo]$/.test(first.text) ||
        !/^[가-힣]/u.test(next.text) || /^(?:이상|이하|부터|미만|초과|이거나|또는|개월|원|점|개|건|명|톤|회|시|도)(?:[은는이가을를과와의에만당]|으로|부터|까지|에서|\s|$)/u.test(next.text) ||
        next.bbox[0]-first.bbox[2]<1) return null;
    const ink=first.ink;
    if (!ink) return {before:first.text,reason:'shape-unconfirmed'};
    const ratio=ink.w/ink.h, relative=ink.h/height(next.bbox);
    if (ratio<.89 || ratio>1.12 || ink.corners>0 || relative<.27 || relative>.87)
        return {before:first.text,reason:'shape-unconfirmed'};
    const symbol=ink.centerInk && ink.fill>=.67 && ink.fill<=.86 ? '●' :
        !ink.centerInk && ink.fill>.14 && ink.fill<.49 ? (relative<.52?'◦':'○') : null;
    return {before:first.text,after:symbol,ink,relative,reason:symbol?'round-ink-before-prose':'shape-unconfirmed'};
}

function inlineRasterSymbol(line, box, hits) {
    if (!/^[·•⦁∙]$/u.test(line.text) || width(line.bbox) > 16 ||
        line.bbox[0] < box[0] || line.bbox[2] > box[2] || Math.abs(center(line.bbox,1)-center(box,1)) > 3) return -1;
    return hits.findIndex((hit,index) => index > 0 && hits[index-1].bbox[2] <= line.bbox[0] + 1 &&
        hit.bbox[0] >= line.bbox[2] - 1 && hit.bbox[0] - hits[index-1].bbox[2] <= 24);
}

export function rasterAngleMarkLine(page,box){
    const lines=page.lines.filter(line=>overlaps(box,line.bbox));
    const line=lines[0];
    if(lines.length!==1||!/^[\s°˚]+$/u.test(line.text)||!/[°˚]/u.test(line.text)||
        line.bbox[0]<box[0]||line.bbox[2]>box[2])return null;
    return line;
}

export function corroborateRasterAngles(words,witness,marks){
    if(!marks.length||!(witness?.confidence>=85))return words;
    const confirmed=witness.text.match(/\d+(?:\.\d+)?/gu)??[];
    const token=/(\d+(?:\.\d+)?)[°˚]?([,;)]*)$/u;
    const changes=new Map(),read=[];
    for(const mark of marks){
        const candidates=words.filter(word=>mark.x>=word.bbox[0]&&word.bbox[2]-mark.x>=-1&&word.bbox[2]-mark.x<=10&&token.test(word.text));
        if(candidates.length!==1||changes.has(candidates[0]))return words;
        const word=candidates[0],match=token.exec(word.text);
        read.push(match[1]);
        changes.set(word,{...word,priorText:word.text,text:word.text.replace(token,(_,number,suffix)=>number+mark.text+suffix),angleMark:true});
    }
    if(!confirmed.some((_,index)=>read.every((number,offset)=>confirmed[index+offset]===number)))return words;
    return words.map(word=>changes.get(word)??word);
}

// Plan against the complete text layer before rendering any OCR input.
// Keep every strip in recoverRasterPage so skipped images remain in the inventory.
export function planRasterReads(page, strips) {
    const batch = [], isolated = [];
    const figures = page.images.filter(image => image.kind === 'figure');
    for (const group of rasterStripGroups(strips)) {
        const {box, images} = group;
        if (figures.some(figure => overlaps(box, figure.bbox))) continue;
        const tables = page.tables.filter(table => overlaps(box, table.bbox));
        const collisions = page.lines.filter(line => overlaps(box, line.bbox));
        if (tables.length) {
            // A cell can contain both copied text and a missing bitmap suffix.
            // Only an isolated reading is accepted for a single bound cell.
            if (collisions.length) continue;
            const cells = tables.flatMap(table => table.cells ?? []).filter(cell => containsStrip(cell, box));
            if (cells.length === 1 && cells[0].geometrySource) isolated.push(group);
        } else if (collisions.length) {
            // A symbol alone does not account for the surrounding raster words.
            if (collisions.length === 1 && (/^[·•⦁∙]$/u.test(collisions[0].text) || rasterAngleMarkLine(page, box)))
                isolated.push(group);
        } else {
            batch.push(...images);
        }
    }
    return {batch, isolated};
}

function containsStrip(cell, box) {
    return box[0] >= cell.bbox[0] - 1 && box[1] >= cell.bbox[1] - 1 &&
        box[2] <= cell.bbox[2] + 1 && box[3] <= cell.bbox[3] + 1;
}

export function recoverRasterPage(page, strips, words, typography, isolatedWords = new Map()) {
    const groups=rasterStripGroups(strips);
    const selected = new Set(), lines = [], bodyLines = [], reviewItems = [], cellUpdates = new Map();
    const includedSymbols = new Set();
    const figures = page.images.filter(image => image.kind === 'figure');
    for (const {box, images} of groups) {
        if (figures.some(figure => overlaps(box, figure.bbox))) continue;
        const tables = page.tables.filter(table => overlaps(box, table.bbox));
        const localWords = isolatedWords.get(images[0].id);
        const cells = tables.flatMap(table => table.cells ?? []).filter(cell => containsStrip(cell, box));
        if (tables.length && (!localWords?.length || cells.length !== 1)) continue;
        const hits = (localWords?.length ? localWords : words).filter(({bbox}) => center(bbox, 0) >= box[0] - 3 && center(bbox, 0) <= box[2] + 3 &&
            center(bbox, 1) >= box[1] - 1 && center(bbox, 1) <= box[3] + 1 && height(bbox) < height(box) + 4)
            .sort((a, b) => a.bbox[0] - b.bbox[0]);
        if (!hits.length || hits.some(hit => selected.has(hit))) continue;
        const collisions = page.lines.filter(line => overlaps(box, line.bbox));
        const angleLine=localWords?.length&&!tables.length?rasterAngleMarkLine(page,box):null;
        const sourceAngleMarks=angleLine?.text.match(/[°˚]/gu)??[];
        const preserveAngles=sourceAngleMarks.length>0&&!includedSymbols.has(angleLine)&&
            hits.filter(hit=>hit.angleMark).length===sourceAngleMarks.length;
        const inlineIndex = localWords?.length && !tables.length && collisions.length === 1 && !includedSymbols.has(collisions[0])
            ? inlineRasterSymbol(collisions[0],box,hits) : -1;
        if (collisions.length && inlineIndex < 0&&!preserveAngles) continue;
        const inline = inlineIndex < 0 ? (preserveAngles?angleLine:null) : collisions[0];
        const startsLine=!page.lines.some(line=>line.bbox[2]<=box[0] && Math.abs(center(line.bbox,1)-center(box,1))<height(box)/2) &&
            !groups.some(group=>group.box[2]<box[0] && Math.abs(center(group.box,1)-center(box,1))<height(box)/2);
        const marker=leadingMarker(hits,startsLine);
        const tokens=hits.map((word,i) => i===0 && marker?.after ? marker.after : word.text);
        if(inlineIndex>=0)tokens.splice(inlineIndex,0,inline.text);
        let text = tokens.join(' ').replace(/\s+/g, ' ').trim();
        if (localWords?.length) text = text.replace(/(?<=[가-힣])(\s*)•(\s*)(?=[가-힣])/gu,'$1·$2');
        const ink = hits.map(word => word.bbox).reduce(union);
        const shortIsolatedWord = localWords?.length === 1 && width(box) <= 36 && /^[가-힣]{2,6}[.!?]?$/u.test(text);
        if ((text.match(/[가-힣0-9A-Za-z]/g) || []).length < (width(box) > 26 ? 2 : 1) ||
            /[\uFFFD\p{Cc}]/u.test(text) ||
            width(box) > 30 && (width(ink) / width(box) < (shortIsolatedWord ? .52 : .66) || ink[0] - box[0] > 13 || box[2] - ink[2] > 18) ||
            images.some(image => width(image.bbox) > 24 &&
                horizontalOverlap(image.bbox, [ink[0] - 12, ink[1], ink[2] + 15, ink[3]]) < .57 * width(image.bbox))) continue;

        const bbox = [Math.max(box[0], ink[0]), box[1], Math.max(ink[2], box[2] - 1), box[3]];
        // Hancom export strips include white padding around the glyphs. Invert
        // the installed typeface's ink height before using the strip fallback.
        const measuredSize = typography.glyphSize?.(hits);
        const layoutSize = Math.max(8.5, Math.min(17, Math.round(height(box) * .87 * 10) / 10));
        const size = measuredSize==null?layoutSize:Math.max(8.5,Math.min(17,Math.round(measuredSize*10)/10));
        const {font, widthPercent} = typography(text, size, bbox[2] - bbox[0]);
        const color = '#000000', rasterSourceIds = images.map(image => image.id);
        const line = {text, bbox, size:layoutSize, baseline: box[1] + height(box) * .78, fonts: [font], color, align: 'LEFT',
            ocr: true, ...(measuredSize==null?{}:{sizeBasis:'measured-ink'}),
            ...(inline?{rasterInlineSymbol:{text:inline.text,bbox:inline.bbox}}:{}),
            ...(marker?{listMarker:marker}:{}), rasterSourceIds, bold: false, runs: [{text, bbox, style: {font, size, color, widthPercent}}]};
        if (cells.length) {
            const [cell] = cells, replacement = appendRasterCellLine(cellUpdates.get(cell) ?? cell, line);
            if (!replacement) continue;
            cellUpdates.set(cell, replacement);
        } else bodyLines.push(line);
        if(inline)includedSymbols.add(inline);
        lines.push(line);
        if (localWords?.length) reviewItems.push({text, bbox, reasons:['isolated-raster-transcription'], sourceImageIds:rasterSourceIds});
        for (const word of hits) {
            const reasons = [];
            if (word===hits[0] && marker?.after) continue;
            if (word===hits[0] && marker) reasons.push('uncertain-list-marker');
            if (word.priorText || word.alternativeText) reasons.push('independent-ocr-variant');
            if (/\d/u.test(word.text)) reasons.push('number');
            if (/[%‰℃㎥㎎㎏㎾㎡㎞㎜㎛°μµ³²]|(?:mg|kg|mL|m3|kWh|kW|kVA|kV|Hz|ppm|NTU|mA|MPa|Pa)(?![a-z])|\/(?:L|일|분|초|h)|^(?:m|mm|cm|V|A|W|L|톤|도|일)$/iu.test(word.text))
                reasons.push('unit');
            // Windows.Media.Ocr provides bounding boxes but no confidence score.
            if ((Number.isFinite(word.confidence) && word.confidence >= 0 && word.confidence < .75) ||
                /[\uFFFD\p{Cc}]|[A-Za-z][가-힣][A-Za-z]|\d[가-힣][A-Za-z]/u.test(word.text)) reasons.push('uncertain');
            if (reasons.length) reviewItems.push({text:word.text, bbox:word.bbox, reasons,...(word.alternativeText?{alternativeText:word.alternativeText}:{}),...(word.priorText?{priorText:word.priorText}:{})});
        }
        for (const hit of hits) selected.add(hit);
    }
    const convertedIds = lines.flatMap(line => line.rasterSourceIds);
    const converted = new Set(convertedIds);
    for (const {box, images} of groups) {
        if (images.every(image => !converted.has(image.id))) {
            reviewItems.push({text:'', bbox:box, reasons:['unread'], sourceImageIds:images.map(image=>image.id)});
        }
    }
    return {
        page: lines.length ? {...page, lines: [...page.lines.filter(line=>!includedSymbols.has(line)), ...bodyLines]
                .sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]),
            tables: cellUpdates.size ? page.tables.map(table => ({...table, cells: table.cells.map(cell => cellUpdates.get(cell) ?? cell)})) : page.tables,
            images: page.images.filter(image => !converted.has(image.id))} : page,
        convertedIds,
        evidence: {page: page.number, converted: convertedIds.length, retained: strips.length - convertedIds.length, reviewItems,
            rows: lines.map(({text, bbox, rasterSourceIds, runs,listMarker,sizeBasis}) => ({text, bbox,
                ...(sizeBasis?{size:runs[0].style.size,sizeBasis}:{}),...(listMarker?{listMarker}:{}), sourceImageIds: rasterSourceIds,
                widthPercent: runs[0].style.widthPercent, containsDigits: /\d/.test(text)}))}
    };
}

export function corroborateRasterWords(words, witness) {
    if (!witness?.text) return words;
    const independent = witness.text.normalize('NFC').replace(/\s+/gu, '');
    if (words.length === 1 && witness.confidence >= 75 && /^[가-힣]{2,6}$/u.test(words[0].text) &&
        independent === `${words[0].text}.`) return [{...words[0], text:independent, priorText:words[0].text}];
    if (!(witness.confidence >= 85)) return words;
    return words.map((word,i) => {
        const left = words[i-1]?.text?.match(/[가-힣]{2}$/u)?.[0];
        const right = words[i+1]?.text?.match(/^[가-힣]{2}/u)?.[0];
        if (!left || !right || !/^[가-힣]{3,12}$/u.test(word.text)) return word;
        const matches = [...independent.matchAll(new RegExp(`${left}([가-힣]{${word.text.length}})${right}`,'gu'))];
        if (matches.length !== 1) return word;
        const [,candidate] = matches[0];
        if ([...candidate].filter((character,j) => character !== word.text[j]).length !== 1) return word;
        // A one-letter difference may reverse a valid technical statement.
        // Only correct a known spelling error. Keep the alternative for review.
        if (!/^(?:바당으로|개선방한)$/u.test(word.text) ||
            !/^(?:바탕으로|개선방안)$/u.test(candidate))
            return {...word, alternativeText:candidate};
        return {...word, text:candidate, priorText:word.text};
    });
}

function appendRasterCellLine(cell, raster) {
    const rows = cell.lines ?? [];
    if (!cell.geometrySource || rows.map(line => line.text).join('\n') !== cell.text) return null;
    const peers = rows.filter(line => Math.abs(line.baseline - raster.baseline) <= 3);
    if (peers.length > 1) return null;
    const [peer] = peers;
    if (peer && (!peer.runs?.length || peer.bbox[2] > raster.bbox[0] + .25)) return null;
    const line = peer ? {...raster, text:`${peer.text} ${raster.text}`, bbox:union(peer.bbox,raster.bbox), baseline:peer.baseline,
        runs:[...peer.runs, {...raster.runs[0],text:` ${raster.text}`}]} : raster;
    const lines = [...rows.filter(row => row !== peer), line].sort((a, b) => a.baseline - b.baseline);
    const text = lines.map(row => row.text).join('\n');
    return {...cell, text, lines, geometrySource:{...cell.geometrySource, expectedText:text, lineSignature:JSON.stringify(lines)}};
}
