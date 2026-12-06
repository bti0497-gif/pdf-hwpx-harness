import {paragraphRole} from './paragraphRole.js';

export function median(values) {
    const ordered = values.filter(Number.isFinite).sort((a, b) => a - b);
    const middle = Math.floor(ordered.length / 2);
    return ordered.length ? (ordered[middle] + ordered[Math.floor((ordered.length - 1) / 2)]) / 2 : null;
}

const round = value => Number(value.toFixed(3));
const inside = ([left, top, right, bottom], x, y) => x >= left - 1 && x <= right + 1 && y >= top - 1 && y <= bottom + 1;
const fontWord = character => /^[\p{Letter}\p{Number}]$/u.test(character);

function makeLines(page, scope = false) {
    const rows = [];
    const glyphs = page.glyphs.filter(g => g.text?.trim() && [g.baseline, g.x, g.width, g.height].every(Number.isFinite) &&
        g.height >= 3 && g.height <= 144).sort((a, b) => a.baseline - b.baseline || a.x - b.x);
    const owners = new Map(), byTable = page.tables;
    if (scope) for (const glyph of glyphs) {
        const x = glyph.x + glyph.width / 2, y = glyph.baseline - glyph.height * .25;
        const table = byTable.find(candidate => inside(candidate.bbox, x, y));
        const cells = table?.cells?.filter(cell => cell.bbox && inside(cell.bbox, x, y));
        owners.set(glyph, cells?.length === 1 ? cells[0] : table);
    }
    for (const glyph of glyphs) {
        const prior = rows.at(-1);
        if (!prior || glyph.baseline - prior.baseline > .65) rows.push({baseline: glyph.baseline, glyphs: [glyph]});
        else prior.glyphs.push(glyph);
    }
    return rows.flatMap(row => {
        const spans = [];
        for (const [owner, glyphs] of Map.groupBy(row.glyphs, glyph => owners.get(glyph))) {
            const runs = [];
            for (const glyph of glyphs.sort((a, b) => a.x - b.x)) {
                const prior = runs.at(-1)?.at(-1);
                if (prior && Math.abs(glyph.x - prior.x) < .08 && glyph.text === prior.text) continue;
                if (!prior || glyph.x - prior.x - prior.width > Math.max(18, glyph.height * 1.8)) runs.push([]);
                runs.at(-1).push(glyph);
            }
            spans.push(...runs.map(run => ({run, owner})));
        }
        return spans.map(({run, owner}) => {
            const height = median(run.map(glyph => glyph.height));
            const text = run.map((glyph, index) => {
                const previous = run[index - 1];
                return (previous && glyph.x - previous.x - previous.width > height * .22 ? ' ' : '') + glyph.text;
            }).join('');
            return {text, height, baseline: median(run.map(glyph => glyph.baseline)), x: run[0].x,
                right: Math.max(...run.map(glyph => glyph.x + glyph.width)), glyphs: run, owner};
        });
    });
}

function boundaryRule(page, top, firstBaseline) {
    const strips=(page.rasterRows??[]).filter(([,top,,bottom])=>bottom-top<=9)
        .map(([start,y,end,bottom])=>({start,end,at:(y+bottom)/2}));
    const lines=[...page.rules,...strips].filter(rule=>rule.end-rule.start>=page.width*.55&&
        (top ? rule.at>=12&&rule.at<=page.height*.115&&
            (!Number.isFinite(firstBaseline)||rule.at>=firstBaseline-2&&rule.at<=firstBaseline+21)
            : rule.at>=page.height*.885&&rule.at<=page.height-12));
    return lines.length === 0 ? null : top ? Math.min(...lines.map(line => line.at)) : Math.max(...lines.map(line => line.at));
}

function headerBaseline(page,lines){
    return lines.find(line=>line.baseline>=page.height*.025&&line.baseline<=page.height*.07)?.baseline;
}

function headerRightEdges(page, lines, baseline) {
    if (!Number.isFinite(baseline)) return null;
    const marks = [...page.rules.filter(rule => !rule.sampled), ...(page.ribbonSegments ?? [])]
        .filter(({at,start,end}) => [at,start,end].every(Number.isFinite) && at >= baseline - 2 &&
            at <= Math.min(page.height * .115, baseline + 21) && end > start)
        .sort((a,b) => a.at - b.at);
    const rows = [];
    for (const mark of marks) {
        const previous = rows.at(-1);
        if (!previous || mark.at - previous.at > 1) rows.push({at:mark.at, marks:[mark]});
        else previous.marks.push(mark);
    }
    const stripes = rows.flatMap(({at,marks}) => {
        const joined = [];
        for (const {start,end} of marks.sort((a,b) => a.start - b.start)) {
            const last = joined.at(-1);
            if (!last || start > last.end + 1) joined.push({at,start,end});
            else last.end = Math.max(last.end,end);
        }
        return joined.filter(mark => mark.end - mark.start >= page.width * .55);
    });
    const band = stripes.sort((a,b) => (b.end - b.start) - (a.end - a.start) || a.at - b.at)[0];
    if (!band) return null;
    const text = lines.filter(line => line.baseline >= baseline - 2 && line.baseline <= Math.max(baseline + 2,band.at - 1));
    if (!text.length) return null;
    const textRight = Math.max(...text.map(line => line.right));
    return {textRight:round(textRight),bandRight:round(band.end),overflow:round(Math.max(0,textRight - band.end))};
}

function matchingHeader(page, prepared) {
    const matches=prepared.filter(other=>Number.isFinite(other.observed)&&Number.isFinite(other.baseline)&&
        Math.abs(other.page.width-page.page.width)<=1&&Math.abs(other.page.height-page.page.height)<=1&&
        Math.abs(other.baseline-page.baseline)<=1);
    if(matches.length<2)return null;
    const central=median(matches.map(row=>row.observed));
    return matches.filter(row=>Math.abs(row.observed-central)<=2).length>=2?central:null;
}

function pageLines(page,lines,header,footer,scoped=false) {
    const mainSize = median(lines.filter(line => line.text.length >= 10).map(line => line.height));
    return lines.map(line => {
        const role = paragraphRole(line.text);
        const top = line.baseline - line.height * .8, bottom = line.baseline + line.height * .2;
        const inTable = scoped ? !!line.owner : page.tables.some(table => inside(table.bbox, (line.x + line.right) / 2, line.baseline));
        const heading = /^\s*[<〈]\s*표\s*계속\s*[>〉]/u.test(line.text)?'tableCaption':
            role !== 'body' ? role : line.height > mainSize * 1.35 && line.text.length <= 65 &&
            line.glyphs.filter(glyph => glyph.bold).length > line.glyphs.length * .6 ? 'majorHeading' : 'body';
        const result = line.baseline > page.height * .87 && /^[-–\s]*\d{1,4}[-–\s]*$/.test(line.text) ? 'pageNumber' :
            inTable ? 'tableBody' : line.baseline <= (header === null ? page.height * .069 : header + 2) ?
                (/\d+\s*\.\s*[^\d]/.test(line.text) ? 'runningTitle' : 'header') :
            footer !== null && line.baseline >= footer - 3 ? 'footer' : heading;
        return {...line, top, bottom, role: result};
    });
}

function bodyFootprints(page, body, header, footer) {
    const rows = body.map(line => ({x: line.x, right: line.right, top:line.top,bottom:line.bottom,baseline: line.baseline,
        height: line.height, text: line.text, kind:'body'}));
    for (const [left,top,right,bottom] of page.rasterRows ?? []) {
        const height = bottom - top, baseline = bottom - height * .17;
        if (height < 5 || height > 27 || right - left < Math.max(24, height * 2) ||
            top < (header ?? page.height * .08) || bottom > (footer ?? page.height * .93) ||
            page.tables.some(table => inside(table.bbox, (left + right) / 2, baseline))) continue;
        if (!rows.some(row => Math.abs(row.baseline - baseline) < 3 && Math.min(row.right, right) > Math.max(row.x, left)))
            rows.push({x:left,right,top,bottom,baseline,height,kind:'rasterText'});
    }
    return rows.sort((a, b) => a.baseline - b.baseline || a.x - b.x);
}

const edgeText = new WeakMap();
const edgeBox = new WeakMap();

function pageBodyEdges(page,content,rows,floor,ceiling){
    const insideBody=({top,bottom})=>top>=floor&&top<ceiling&&bottom<=ceiling+2;
    const panels=page.formulaPanels??[];
    const inPanel=({x,right,top,bottom})=>panels.some(([left,y,end,base])=>
        top>=y-1&&bottom<=base+1&&x>=left-1&&right<=end+1);
    const headings=rows.filter(row=>shortNumberedHeading(row,page.width));
    const texts=rows.filter(row=>insideBody(row)&&!inPanel(row)&&!shortNumberedHeading(row,page.width)&&
        (row.kind==='rasterText'||/[\p{L}\p{N}]/u.test(row.text)));
    const labels=content.filter(line=>line.role!=='body'&&line.role!=='tableBody'&&!inPanel(line)).map(line=>({
        top:line.top,bottom:line.bottom,kind:head.has(line.role)?'heading':'caption',role:line.role,text:line.text
    }));
    const boxes=(values,kind)=>values.map(([,top,,bottom])=>({top,bottom,kind}));
    const blocks=[...texts,...labels,...headings.filter(row=>!inPanel(row)).map(row=>({...row,kind:'heading'})),
        ...boxes(page.tables.map(table=>table.bbox),'table'),...boxes(page.images,'picture'),...boxes(panels,'formula')]
        .filter(insideBody);
    const at=(items,side,order)=>items.length?items.reduce((a,b)=>order*(b[side]-a[side])>0?b:a):null;
    const edge=(row,side)=>{
        if(!row)return null;
        const measured={y:round(row[side]),kind:row.kind,height:round(row.bottom-row.top),...(row.role?{role:row.role}:{})};
        const text=row.text?.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'');
        // Keep identity in memory. Edge audit receipts only need the geometry.
        if(text?.length>=4)edgeText.set(measured,text);
        if(row.kind==='body'&&text?.length>=4&&[row.x,row.right,row.top,row.bottom].every(Number.isFinite))
            edgeBox.set(measured,{text:row.text.normalize('NFKC').replace(/\s/gu,''),box:[row.x,row.top,row.right,row.bottom]});
        return measured;
    };
    const status=['blank','divider','cover'].includes(page.kind)?page.kind:blocks.length?'body':'blank';
    return {status,
        firstBlock:edge(at(blocks,'top',-1),'top'),lastBlock:edge(at(blocks,'bottom',1),'bottom'),
        firstLine:edge(at(texts,'top',-1),'top'),lastLine:edge(at(texts,'bottom',1),'bottom')};
}

export function matchingFirstHeading(source,draft){
    const a=source?.bodyEdges?.firstBlock,b=draft?.bodyEdges?.firstBlock;
    if(a?.kind!=='heading'||b?.kind!=='heading'||a.role!==b.role)return false;
    const label=edgeText.get(a);
    return !!label&&label===edgeText.get(b);
}

export function matchingFirstBodyLineBoxes(source,draft){
    const a=source?.bodyEdges,b=draft?.bodyEdges;
    if(a?.firstBlock?.kind!=='body'||b?.firstBlock?.kind!=='body')return null;
    const original=edgeBox.get(a.firstLine),candidate=edgeBox.get(b.firstLine);
    if(!original||original.text!==candidate?.text)return null;
    return {sourceBox:original.box,draftBox:candidate.box};
}

function flowGaps(page,content,rows,floor,ceiling){
    const bounds=(bbox,role,key)=>({x:bbox[0],top:bbox[1],right:bbox[2],bottom:bbox[3],role,key});
    const text=content.filter(line=>line.role!=='tableBody'&&line.role!=='body')
        .map(line=>({...line,key:line.text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'')}));
    const tables=page.tables.map(({bbox},index)=>bounds(bbox,'tableBody',`table-${index}`));
    const figures=page.images.map(bbox=>bounds(bbox,'picture'));
    const blocks=[...text,...rows.map(row=>({...row,role:'body'})),...tables,...figures]
        .filter(row=>row.top>=floor&&row.bottom<=ceiling).sort((a,b)=>a.top-b.top);
    const overlap=(a,b)=>Math.min(a.right,b.right)-Math.max(a.x,b.x)>=Math.min(12,(a.right-a.x)/2);
    return [...text.filter(line=>['majorHeading','subheading'].includes(line.role)),...tables].flatMap(block=>{
        return ['before','after'].flatMap(side=>{
            const before=side==='before';
            const neighbors=blocks.filter(row=>row!==block&&overlap(row,block)&&
                (before?row.bottom<=block.top:row.top>=block.bottom));
            const other=neighbors.sort((a,b)=>before?b.bottom-a.bottom:a.top-b.top)[0];
            if(!other)return [];
            const gap=before?block.top-other.bottom:other.top-block.bottom;
            return gap<=50?[{role:block.role,key:block.key,side,neighbor:other.role,gap:round(gap)}]:[];
        });
    });
}

export function pairedFlowGaps(original,candidate){
    return (original?.flowGaps??[]).flatMap(gap=>{
        const matches=(candidate?.flowGaps??[]).filter(other=>other.key===gap.key&&other.role===gap.role&&
            other.side===gap.side&&other.neighbor===gap.neighbor);
        if(matches.length!==1)return [];
        const draft=matches[0].gap;
        return [{role:gap.role,side:gap.side,source:gap.gap,draft,delta:round(gap.gap-draft)}];
    });
}

export function compareBodyLineEdges(source,draft,aligned){
    const a=source?.bodyEdges,b=draft?.bodyEdges;
    if(!a)return null;
    if(a.status!=='body')return {status:'excluded',top:null,bottom:null};
    const isLine=kind=>kind==='body'||kind==='rasterText';
    function delta(line,block){
        const first=a[block]?.kind,second=b?.[block]?.kind;
        if(!a[line]||!b?.[line]||b.status!=='body')return null;
        const original=edgeText.get(a[line]);
        // Matching captions or titles only identify the outer block roles.
        // The adjacent body lines may still belong to different paragraphs.
        const comparable=isLine(first)&&isLine(second)||
            aligned&&first===second&&original&&original===edgeText.get(b[line]);
        return comparable?round(b[line].y-a[line].y):null;
    }
    const top=delta('firstLine','firstBlock');
    return {status:top===null?'unverified':'compared',top,bottom:aligned?delta('lastLine','lastBlock'):null};
}

function bodyLinePitch(rows) {
    return rows.flatMap((row,index) => {
        const previous = rows.slice(Math.max(0,index - 10), index).reverse().find(other => row.baseline - other.baseline > 4 &&
            Math.abs(row.x - other.x) < 32 && Math.min(row.right, other.right) - Math.max(row.x, other.x) > 12);
        const pitch = previous && row.baseline - previous.baseline;
        return pitch > Math.max(6, row.height * .8) && pitch <= Math.max(56, row.height * 4.5) ? [pitch] : [];
    });
}

const head = new Set(['chapterTitle', 'majorHeading', 'subheading']);
const edge = new Set(['header', 'runningTitle', 'footer', 'pageNumber']);
const glyphClass = character => /\p{Script=Hangul}/u.test(character) ? 'Hangul' : /[0-9]/.test(character) ? 'digit' : null;
const shortNumberedHeading=(line,width)=>line.text?.length<=45&&line.right-line.x<width*.45&&
    /^\d{1,2}\s*\)\s*\S/u.test(line.text);

function bodyEnvelope(rows, width) {
    const spanning = rows.filter(row => {
        const span = row.right - row.x;
        // A short printed list heading can cross the body-width threshold on
        // one renderer because it preserves wider spaces around the number.
        const listHeading = shortNumberedHeading(row,width);
        return span >= width * .26 && !listHeading;
    });
    if (spanning.length < 3) return null;
    const left = spanning.map(row=>row.x).sort((a,b)=>a-b);
    const right = spanning.map(row=>row.right).sort((a,b)=>b-a);
    const quantile = Math.floor(spanning.length * .1);
    return {left:left[quantile],right:right[quantile],top:Math.min(...spanning.map(row=>row.top)),
        bottom:Math.max(...spanning.map(row=>row.bottom)),count:spanning.length};
}

const lineKey = line => line.text.normalize('NFKC').replace(/\s/gu, '');
const matchingSize = line => line.role === 'tableBody' ? 2 : 4;
const uniqueLines = lines => {
    const eligible = lines.filter(line => lineKey(line).length >= matchingSize(line));
    return new Map([...Map.groupBy(eligible, line => line.role + ':' + lineKey(line))]
        .filter(([, rows]) => rows.length === 1).map(([key, [line]]) => [key, line]));
};

function typographyLines(page, header, footer, frameLeft, frameRight) {
    const lines = pageLines(page, makeLines(page, true), header, footer, true);
    const rowGeometry=new Map();
    for(const [tableIndex,table] of page.tables.entries()){
        const cells=(table.cells??[]).filter(cell=>Number.isInteger(cell.row)&&(cell.rowSpan??1)===1&&cell.bbox);
        for(const [row,members] of Map.groupBy(cells,cell=>cell.row)){
            const value=median(members.map(cell=>cell.bbox[3]-cell.bbox[1]));
            if(!(value>0))continue;
            for(const cell of members)rowGeometry.set(cell,{key:`${tableIndex}:${row}`,value});
        }
    }
    const cellLines = Map.groupBy(lines.filter(line => line.role === 'tableBody' && Number.isInteger(line.owner?.row)), line => line.owner);
    const cellPredecessors = new Map();
    for (const rows of cellLines.values()) {
        for (const [index, line] of rows.entries()) {
            const previous = rows.slice(0, index).findLast(other => line.baseline - other.baseline > 2 &&
                Math.min(line.right, other.right) > Math.max(line.x, other.x));
            if (previous && lineKey(previous).length >= matchingSize(previous)) cellPredecessors.set(line, previous);
        }
    }
    return [...uniqueLines(lines)].map(([key, line]) => {
        const features = {glyphHeight: [line.height]};
        function add(name, value) {
            if (Number.isFinite(value)) (features[name] ??= []).push(value);
        }
        const isCell = Number.isInteger(line.owner?.row);
        if (isCell || ['body', ...head, 'caption', 'tableCaption'].includes(line.role) && frameLeft !== null) {
            const left = isCell ? line.owner.bbox[0] : frameLeft;
            const right = isCell ? line.owner.bbox[2] : page.width - frameRight;
            // A paragraph indent is a distance from a frame or cell it actually belongs to.
            if (line.x >= left - 2 && line.right <= right + 2) {
                add('indent', line.x - left);
                // A ragged sentence end is not a measurement of the right margin.
                if (isCell || line.right - line.x >= (right - left) * .8)
                    add('rightInset', right - line.right);
            }
        }
        if (head.has(line.role)) add('top', line.top);
        if (line.role === 'body' && line.right - line.x >= page.width * .48)
            add('pageRight', page.width - line.right);
        if (line.role === 'chapterTitle' && header !== null) add('distanceFromHeader', line.top - header);
        const neighbors = line.owner || edge.has(line.role) ? [] : lines.filter(other => !edge.has(other.role) && !other.owner && other !== line &&
            Math.min(other.right, line.right) - Math.max(other.x, line.x) >= 8);
        const previous = neighbors.filter(other => other.bottom <= line.top).reduce((a,b) => !a || b.bottom > a.bottom ? b : a, null);
        const next = neighbors.filter(other => other.top >= line.bottom).reduce((a,b) => !a || b.top < a.top ? b : a, null);
        const gap = (other, amount) => other && lineKey(other).length >= matchingSize(other) && amount <= 50 ?
            {key:other.role + ':' + lineKey(other), value:amount} : null;
        const before = !line.owner && previous ? gap(previous,line.top - previous.bottom) : null;
        const after = !line.owner && next ? gap(next,next.top - line.bottom) : null;
        const previousCellLine = cellPredecessors.get(line);
        const cellPitch = previousCellLine && {key:lineKey(previousCellLine), value:line.baseline - previousCellLine.baseline};
        for (const [index, glyph] of line.glyphs.entries()) {
            const group = glyphClass(glyph.text);
            if (!group || glyph.width < .4 || glyph.width > line.height * 1.8) continue;
            add('width' + group, glyph.width);
            if (glyph.ink) for (const [name, value] of Object.entries({inkHeight:glyph.ink.height,inkWidth:glyph.ink.width,stroke:glyph.ink.stroke}))
                add(name + group, value);
            const next = line.glyphs[index + 1];
            if (!next || !fontWord(next.text)) continue;
            const advance = next.x - glyph.x;
            if (advance <= .4 || Math.abs(advance - glyph.width) >= glyph.height * .24) continue;
            add('advance' + group, advance);
            add('tracking' + group, (advance - glyph.width) / glyph.height * 100);
        }
        const tableRow=rowGeometry.get(line.owner);
        return {key, role:line.role, features, before, after, ...(cellPitch ? {cellPitch} : {}),...(tableRow?{tableRow}:{})};
    });
}

export function measureStyleFit(pages) {
    const all = new Map(), measuredPages = [];
    const prepared=pages.map(page=>{
        const lines=makeLines(page),baseline=headerBaseline(page,lines);
        return {page,lines,baseline,observed:boundaryRule(page,true,baseline)};
    });
    for (const item of prepared) {
        const {page}=item,header=item.observed??matchingHeader(item,prepared),footer=boundaryRule(page,false);
        const samples = new Map();
        function add(role, feature, value) {
            if (!Number.isFinite(value) && typeof value !== 'string') return;
            const key = `${role}.${feature}`;
            if (!samples.has(key)) samples.set(key, []);
            if (!all.has(key)) all.set(key, []);
            samples.get(key).push(value);
            all.get(key).push(value);
        }
        const lines = pageLines(page,item.lines,header,footer);
        const headerEdges = headerRightEdges(page,item.lines,item.baseline);
        const content = lines.filter(line => !edge.has(line.role));
        const body = content.filter(line => line.role === 'body');
        const rows = bodyFootprints(page, body, header, footer);
        const envelope = bodyEnvelope(rows, page.width);
        const contentFloor = (header ?? page.height * .069) + 2;
        const contentCeiling = (footer ?? page.height * .93) - 2;
        const bodyStarts = [...content.map(line=>line.top), ...rows.map(row=>row.top),
            ...page.tables.map(table=>table.bbox[1]), ...page.images.map(box=>box[1]), ...(page.formulaPanels??[]).map(box=>box[1])]
            .filter(top=>top>=contentFloor&&top<contentCeiling);
        const bodyMarginTop = bodyStarts.length ? Math.min(...bodyStarts) : null;
        const bodyEdges=pageBodyEdges(page,content,rows,contentFloor,contentCeiling);
        const frameBoxes=[...rows.map(row=>[row.x,row.top,row.right,row.bottom]),
            ...page.tables.map(table=>table.bbox),...page.images]
            .filter(([left,top,right,bottom])=>right-left>page.width*.48&&top>=contentFloor-1&&bottom<=contentCeiling+1);
        const frameLeft=frameBoxes.length?Math.min(...frameBoxes.map(box=>box[0])):null;
        const frameRight=frameBoxes.length?page.width-Math.max(...frameBoxes.map(box=>box[2])):null;
        const typography=typographyLines(page,header,footer,frameLeft,frameRight);
        const bodyLeft = median(body.map(line => line.x));
        const block = content[0];
        add('page', 'width', page.width);
        add('page', 'height', page.height);
        add('page', 'headerRule', item.observed);
        add('page', 'headerTextRight', headerEdges?.textRight);
        add('page', 'headerBandRight', headerEdges?.bandRight);
        add('page', 'headerBandOverflow', headerEdges?.overflow);
        add('page', 'footerRule', footer === null ? null : page.height - footer);
        add('page', 'firstBlock', block?.top);
        add('page', 'leftVisible', bodyLeft);
        add('page', 'rightVisible', median(body.filter(line => line.right - line.x > page.width * .55).map(line => page.width - line.right)));
        add('page', 'topVisible', block && block.role !== 'chapterTitle' ? block.top : null);
        add('page', 'bottomVisible', content.length ? page.height - Math.max(...content.map(line => line.bottom)) : null);
        add('page', 'bodyMarginTop', bodyMarginTop);
        add('page', 'firstBodyLine', bodyEdges.firstLine?.y);
        add('page', 'lastBodyLine', bodyEdges.lastLine?.y);
        add('page', 'bodyFrameLeft', frameLeft);
        add('page', 'bodyFrameRight', frameRight);
        if (envelope) {
            add('page', 'bodyTop', envelope.top);
            add('page', 'bodyBottom', page.height - envelope.bottom);
            if (header !== null) add('page', 'headerToBody', envelope.top - header);
            if (footer !== null) add('page', 'bodyToFooter', footer - envelope.bottom);
        }
        if (header !== null && block) add('page', 'headerToBlock', block.top - header);
        for (const pitch of bodyLinePitch(rows)) add('body', 'pitch', pitch);
        for (const line of typography) add('tableBody', 'pitch', line.cellPitch?.value);
        for (const [index, line] of lines.entries()) {
            add(line.role, 'glyphHeight', line.height);
            const previous = [...lines.slice(Math.max(0, index - 12), index)].reverse().find(other =>
                line.baseline - other.baseline > 2 && Math.min(line.right, other.right) > Math.max(line.x, other.x));
            if (line.role !== 'body' && line.role !== 'tableBody' && previous?.role === line.role && line.baseline - previous.baseline < Math.max(72, line.height * 4.5))
                add(line.role, 'pitch', line.baseline - previous.baseline);
            if (head.has(line.role)) {
                add(line.role, 'top', line.top);
                const before = previous?.bottom ?? header;
                if (before !== null) add(line.role, 'before', line.top - before);
                const next = lines.slice(index + 1, index + 13).find(other => other.top >= line.top + 2 && !edge.has(other.role));
                if (next && next.top - line.bottom < 135) add(line.role, 'after', next.top - line.bottom);
                if (line.role === 'chapterTitle' && header !== null) add(line.role, 'distanceFromHeader', line.top - header);
            }
            if (line.role === 'body' && previous?.role === 'body' && line.baseline - previous.baseline > line.height * 2.6)
                add('body', 'paragraphGap', line.top - previous.bottom);
            if (!edge.has(line.role)) {
                add(line.role, 'indent', bodyLeft === null ? null : line.x - bodyLeft);
                add(line.role, 'rightInset', page.width - line.right);
            }
            for (const [glyphIndex, glyph] of line.glyphs.entries()) {
                if (glyph.family) add(line.role, 'fontFamily', glyph.family);
                if (typeof glyph.bold === 'boolean') add(line.role, 'bold', Number(glyph.bold));
                const group = glyphClass(glyph.text);
                if (!group || glyph.width < .4 || glyph.width > line.height * 1.8) continue;
                add(line.role, `width${group}`, glyph.width);
                if (glyph.ink) {
                    add(line.role, `inkHeight${group}`, glyph.ink.height);
                    add(line.role, `inkWidth${group}`, glyph.ink.width);
                    add(line.role, `stroke${group}`, glyph.ink.stroke);
                }
                const next = line.glyphs[glyphIndex + 1];
                if (!next || !fontWord(next.text)) continue;
                const advance = next.x - glyph.x;
                if (advance > .4 && Math.abs(advance - glyph.width) < glyph.height * .24) {
                    add(line.role, `advance${group}`, advance);
                    add(line.role, `tracking${group}`, (advance - glyph.width) / glyph.height * 100);
                }
            }
        }
        for (const table of page.tables) for (const height of table.rowHeights ?? []) add('tableBody', 'rowHeight', height);
        for (const [left,top,right,bottom] of page.images) {
            add('picture', 'objectWidth', right-left);
            add('picture', 'objectHeight', bottom-top);
        }
        for (const line of lines.filter(line => ['caption', 'tableCaption'].includes(line.role))) {
            const boxes = line.role === 'caption' ? page.images : page.tables.map(table => table.bbox);
            const gaps = boxes.filter(([left,,right]) => Math.min(right, line.right) - Math.max(left, line.x) >= (line.right - line.x) * .5)
                .map(([,top,,bottom]) => line.baseline < top ? top - line.bottom : line.baseline > bottom ? line.top - bottom : Infinity)
                .filter(gap => gap > -2 && gap < 42);
            if (gaps.length) add(line.role, 'objectGap', Math.min(...gaps));
        }
        const footerNumbers=[...new Set(lines.filter(line=>line.role==='pageNumber').map(line=>Number(line.text.match(/\d+/)?.[0])))];
        measuredPages.push({page: page.page, width:page.width, height:page.height, features: summarize(samples),bodyEnvelope:envelope,bodyMarginTop,
            chapterOpening:content.some(line=>line.role==='chapterTitle'&&line.top<page.height*.22),
            bodyEdges,headerEdges,headerBoundary:{y:header,basis:item.observed!==null?'observed':header!==null?'repeated':'unknown'},
            flowGaps:flowGaps(page,content,rows,contentFloor,contentCeiling),
            footerBoundary:footer,typography,
            paperBodyFrame:page.paperStyle?{
                top:round(page.paperStyle.margins.top+page.paperStyle.headerOffset),
                bottom:round(page.height-page.paperStyle.margins.bottom-page.paperStyle.footerOffset)
            }:null,
            printedNumber:footerNumbers.length===1?footerNumbers[0]:page.printedNumber??null});
    }
    return {schema: 'style-fit-measurement/1', pageCount: pages.length, features: summarize(all), pages: measuredPages};
}

function summarize(samples) {
    return Object.fromEntries([...samples].map(([key, values]) => {
        if (typeof values[0] !== 'string') return [key, {value: round(median(values)), count: values.length}];
        const groups = Object.entries(Object.groupBy(values, item => item)).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
        return [key, {value: groups[0][0], count: values.length, share: groups[0][1].length / values.length}];
    }));
}

export function measuredPageStyle(pages) {
    const styles = pages.map(page => page.paperStyle).filter(Boolean);
    if (!styles.length) return undefined;
    const combine = (target, keys) => Object.fromEntries(keys.map(key => [key, median(styles.map(style => target(style)[key]))])
        .filter(([,value]) => value !== null));
    return {...combine(style => style, ['width', 'height', 'headerOffset', 'footerOffset']),
        margins: combine(style => style.margins, ['top', 'bottom', 'left', 'right'])};
}
