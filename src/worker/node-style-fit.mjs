import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {createHash} from 'node:crypto';
import {openNativePreview} from './node-native-preview.mjs';
import {pdfGraphics, pdfTextItems, recoverPdfTables} from '../engine/pdfStructure.js';
import {sourceWeight, pdfFontFamily} from '../engine/pdfFonts.js';
import {DOMMatrix, Path2D, ImageData} from '@napi-rs/canvas';
import {strFromU8} from 'fflate';
import {readHwpxPackage, indexHwpxSection} from '../engine/hwpxPackage.js';
import {nativeTypographyRole} from '../engine/paragraphRole.js';
import {pageStyleCatalog} from './node-page-edit-regions.mjs';
import {compareBodyLineEdges, median, measuredPageStyle, measureStyleFit, pairedFlowGaps} from '../engine/styleFitMeasurement.js';
import {STYLE_FIT_SCHEMA} from '../engine/styleFitProfile.js';
import {assessHeaderRight, calibrateStyleFit, runStyleFit, styleFitResiduals} from '../engine/styleFitLoop.js';
import {forEachVisualSample, visualLayout, union} from './node-visual-layout.mjs';
import {indexCandidate} from '../engine/harnessNative.js';
import {pixelsPerPoint,visualPageCache,visualSourcePixels} from './node-visual-regions.mjs';
import {renderedPageDiskCache} from './node-rendered-page-cache.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

const pdfRoot = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));

function sampleInk(canvas, page) {
    const context = canvas.getContext('2d'), selected = new Map();
    const bandHeight = Math.floor(canvas.height * .125);
    for (const firstRow of [0, canvas.height - bandHeight]) {
        const pixels = context.getImageData(0, firstRow, canvas.width, bandHeight).data;
        const broad = [];
        for (let y = 0; y < bandHeight; y++) {
            let start = -1, end = -1;
            for (let x = 0; x < canvas.width; x++) {
                const i = (y * canvas.width + x) * 4;
                if (pixels[i + 3] < 250 || .299 * pixels[i] + .587 * pixels[i + 1] + .114 * pixels[i + 2] > 213) continue;
                if (x - end > 8 || start < 0) start = x;
                end = x;
                if (end - start > canvas.width * .56) {
                    broad.push({at: (firstRow + y) / pixelsPerPoint, start: start / pixelsPerPoint, end: end / pixelsPerPoint});
                    break;
                }
            }
        }
        for (const band of Map.groupBy(broad, (line, index) => Math.round(line.at * pixelsPerPoint) - index).values()) {
            if (band.length <= 20) page.rules.push({...band[0], at: median(band.map(line => line.at)), sampled: true});
        }
    }
    for (const glyph of page.glyphs) {
        const band = Math.floor(glyph.baseline / 90);
        const character = /[0-9]/.test(glyph.text) ? glyph.text : /\p{Script=Hangul}/u.test(glyph.text) ? 'hangul' : null;
        if (!character || glyph.width < 3 || glyph.height < 5 || glyph.height > 32) continue;
        const key = `${band}/${character}`, count = selected.get(key) ?? 0;
        if (count >= 8) continue;
        const x = Math.ceil(glyph.x * pixelsPerPoint), y = Math.ceil((glyph.baseline - glyph.height * .93) * pixelsPerPoint);
        const w = Math.floor(glyph.width * pixelsPerPoint), h = Math.ceil(glyph.height * 1.1 * pixelsPerPoint);
        if (x < 0 || y < 0 || x + w > canvas.width || y + h > canvas.height) continue;
        const data = context.getImageData(x, y, w, h).data;
        let left=w, right=-1, top=h, bottom=-1;
        const runs = [];
        for (let dy = 0; dy < h; dy++) {
            let stroke = 0;
            for (let dx = 0; dx <= w; dx++) {
                const i = (dy * w + dx) * 4;
                const dark = dx < w && data[i + 3] >= 250 && .299 * data[i] + .587 * data[i + 1] + .114 * data[i + 2] <= 175;
                if (dark) {left=Math.min(left,dx);right=Math.max(right,dx);top=Math.min(top,dy);bottom=Math.max(bottom,dy);stroke++;}
                else if (stroke) {if (stroke <= w / 2) runs.push(stroke / pixelsPerPoint);stroke=0;}
            }
        }
        if (bottom-top < 3 || right-left < 2 || right-left >= w-1 || bottom-top >= h-1 || runs.length < 3) continue;
        selected.set(key,count+1);
        glyph.ink = {height: (bottom-top+1)/pixelsPerPoint, width: (right-left+1)/pixelsPerPoint, stroke: median(runs)};
    }
}

const samplePages = count => new Set([0, Math.floor(count / 2), count - 1]);
const provenancePath='Contents/harness-source.json';

function boundSourcePageKinds(bytes,sourceSha){
    const entry=readHwpxPackage(bytes,name=>name===provenancePath)[provenancePath];
    if(!entry)return new Map();
    const proof=JSON.parse(strFromU8(entry));
    return new Map(proof.source?.sha256===sourceSha?(proof.sourcePages??[]).map(page=>[page.number,page.kind]):[]);
}

export function shadedFormulaPanels(graphics,tables,pageWidth){
    const lines=graphics.segments.filter(line=>line.axis==='h');
    return graphics.fills.flatMap(({bbox,color})=>{
        const [left,top,right,bottom]=bbox, width=right-left, height=bottom-top;
        const shade=/^#([a-f0-9]{2})\1\1$/iu.exec(color);
        if(!shade||parseInt(shade[1],16)<152||parseInt(shade[1],16)>246||width<pageWidth*.35||height<24||height>160||
            tables.some(table=>table.bbox[0]<right&&table.bbox[2]>left&&table.bbox[1]<bottom&&table.bbox[3]>top))return [];
        const bars=lines.filter(line=>line.at>top+4&&line.at<bottom-4&&line.start>left+4&&line.end<right-4&&
            line.end-line.start>=width*.2);
        return bars.some((line,i)=>bars.slice(i+1).some(other=>Math.abs(line.at-other.at)>10&&
            Math.abs(line.start-other.start)<=2&&Math.abs(line.end-other.end)<=2))?[bbox]:[];
    });
}

export async function pdfFitPages(bytes, numbers, signal, pageKinds) {
    Object.assign(globalThis, {DOMMatrix, Path2D, ImageData});
    const {getDocument, OPS} = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({data: Uint8Array.from(bytes), isEvalSupported: false, disableFontFace: true,
        cMapUrl: join(pdfRoot, 'cmaps') + '/', cMapPacked: true, standardFontDataUrl: join(pdfRoot, 'standard_fonts') + '/',
        wasmUrl: join(pdfRoot, 'wasm') + '/'});
    const abort = () => void task.destroy().catch(() => {});
    signal?.addEventListener('abort', abort, {once: true});
    try {
        const document = await task.promise;
        const selection = numbers ?? Array.from({length: document.numPages}, (_, index) => index + 1);
        if (selection.length > 300) throw Error('Style fit supports up to 300 pages');
        const pages = [];
        const samples = samplePages(selection.length);
        for (const [index, number] of selection.entries()) {
            signal?.throwIfAborted();
            const page = await document.getPage(number);
            const view = page.getViewport({scale: 1});
            const [operators, text] = await Promise.all([page.getOperatorList(), page.getTextContent()]);
            const graphics = pdfGraphics(operators, OPS, view);
            const items = pdfTextItems(text, view, graphics.textPaints);
            const {tables} = recoverPdfTables(items, graphics, number);
            const fonts = new Map();
            const glyphs = graphics.textGlyphs.map(glyph => {
                if (!fonts.has(glyph.font)) {
                    const font = page.commonObjs.has(glyph.font) ? page.commonObjs.get(glyph.font) : null;
                    const family = font?.name ? pdfFontFamily(font.name) : null;
                    const bold = font?.black || font?.bold || (family ? sourceWeight(family).bold : null);
                    fonts.set(glyph.font, {family, bold});
                }
                return {text: glyph.text, baseline: glyph.baseline, x: glyph.x, width: glyph.bbox[2] - glyph.x,
                    height: glyph.size, ...fonts.get(glyph.font)};
            });
            const bands = graphics.fills.map(fill => fill.bbox).filter(([left,top,right,bottom]) => right - left > 30 && bottom - top <= 9)
                .map(([left,top,right,bottom]) => ({at: (top + bottom) / 2, start: left, end: right}));
            // A gradient ribbon can be painted as many adjacent clipped fills.
            const ribbonSegments = [...graphics.fills, ...graphics.images].map(mark => mark.bbox)
                .filter(([left,top,right,bottom]) => right - left >= 1 && bottom > top && bottom - top <= 9 && top < view.height * .115)
                .map(([left,top,right,bottom]) => ({at: (top + bottom) / 2, start: left, end: right}));
            pages.push({page: number, kind:pageKinds?.get(number), width: view.width, height: view.height, glyphs, tables,
                rules: [...graphics.segments.filter(line => line.axis === 'h'), ...bands], ribbonSegments,
                formulaPanels: shadedFormulaPanels(graphics,tables,view.width),
                rasterRows: graphics.images.filter(image => image.kind === 'text-raster').map(image => image.bbox),
                images: graphics.images.filter(image => image.kind !== 'text-raster').map(image => image.bbox)});
            if (samples.has(index)) {
                const {createCanvas} = await import('@napi-rs/canvas');
                const viewport = page.getViewport({scale: pixelsPerPoint});
                if (viewport.width * viewport.height <= 16_000_000) {
                    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
                    try {
                        await page.render({canvas, canvasContext: canvas.getContext('2d'), viewport, background: 'white'}).promise;
                        sampleInk(canvas, pages.at(-1));
                    } catch {signal?.throwIfAborted(); /* Retain vector evidence. */}
                    finally {canvas.width = canvas.height = 1;}
                }
            }
            page.cleanup();
        }
        return pages;
    } finally {
        signal?.removeEventListener('abort', abort);
        await task.destroy();
    }
}

const pt = value => value * .75;
const box = ({x, y, w, h}) => [x, y, x + w, y + h].map(pt);

export async function rhwpFitPages(bytes, signal, {acceptPageCount,pageCache,geometryOnly=false,sampleRaster=true,preview,lineOrigins=false,batchSamples=true,textRepairReuse}={}) {
    const {document, dispose} = preview??await openNativePreview(bytes);
    try {
        const total = document.pageCount();
        if (total < 1 || total > 300) throw Error('Style fit supports up to 300 rendered pages');
        if (acceptPageCount && !acceptPageCount(total)) return null;
        const pages = [], samples = samplePages(total);
        for (let page = 0; page < total; page++) {
            signal?.throwIfAborted();
            if(geometryOnly&&!samples.has(page))continue;
            const info = JSON.parse(document.getPageInfo(page));
            const {runs} = JSON.parse(document.getPageTextLayout(page));
            const {controls} = JSON.parse(document.getPageControlLayout(page));
            const glyphs = runs.flatMap(run => {
                const chars = Array.from(run.text ?? '');
                if (!chars.length || run.charX?.length !== chars.length + 1) return [];
                const height = pt(run.fontSize || run.h);
                return chars.flatMap((text, index) => {
                    if (!text.trim()) return [];
                    const advance = pt(run.charX[index + 1] - run.charX[index]);
                    return [{text, x: pt(run.x + run.charX[index]), baseline: pt(run.y) + height * .8,
                        width: Math.max(0, advance - (index + 1 < chars.length ? pt(run.letterSpacing || 0) : 0)), height,
                        family: run.fontFamily, bold: run.bold}];
                });
            });
            const tables = controls.filter(control => control.type === 'table' && !control.headerFooter).map(control => ({
                bbox: box(control), cells: (control.cells ?? []).filter(cell => [cell.x,cell.y,cell.w,cell.h].every(Number.isFinite))
                    .map(cell => ({row:cell.row,rowSpan:cell.rowSpan,bbox:box(cell)})),
                rowHeights: [...Map.groupBy((control.cells ?? []).filter(cell =>
                    (cell.rowSpan ?? 1) === 1 && cell.h > 0), cell => cell.row).values()]
                    .map(cells => pt(Math.min(...cells.map(cell => cell.h))))
            }));
            const rules = controls.filter(control => ['line', 'shape', 'image'].includes(control.type) &&
                control.h >= 0 && control.h <= 9 && control.w >= 30)
                .map(control => ({at: pt(control.y + control.h / 2), start: pt(control.x), end: pt(control.x + control.w)}));
            const images = controls.filter(control => control.type === 'image' && !control.headerFooter && control.h > 42).map(box);
            const rasterRows = controls.filter(control => control.type === 'image' && !control.headerFooter && control.h <= 42).map(box);
            const origins=lineOrigins?[...Map.groupBy(runs.filter(run=>run.text?.trim()&&!run.cellPath&&!run.headerFooter),
                run=>[run.secIdx,run.paraIdx,run.y].join('/')).values()].map(line=>{
                const first=line[0];
                return {section:first.secIdx,paragraph:first.paraIdx,y:pt(first.y),x:pt(Math.min(...line.map(run=>run.x)))};
            }):undefined;
            pages.push({page: page + 1, width: pt(info.width), height: pt(info.height), glyphs, tables, rules, images, rasterRows,origins,
                printedNumber: Number.isInteger(info.pageNumber) ? info.pageNumber : null,
                paperStyle: {width: pt(info.width), height: pt(info.height), margins: {top: pt(info.marginTop),
                    right: pt(info.marginRight), bottom: pt(info.marginBottom), left: pt(info.marginLeft)},
                headerOffset: pt(info.marginHeader), footerOffset: pt(info.marginFooter)}});
        }
        if(!geometryOnly&&sampleRaster)await forEachVisualSample(document,readHwpxPackage(bytes),[...samples].map(page=>page+1),{pageCache,signal,batch:batchSamples,textRepairReuse},
            (canvas,number)=>sampleInk(canvas,pages[number-1]));
        return pages;
    } finally { if(!preview)dispose(); }
}

function nativeRoleStyles(bytes) {
    const entries = readHwpxPackage(bytes), catalog = pageStyleCatalog(entries);
    if (!entries['Contents/header.xml']) return {};
    const {nodes} = indexHwpxSection(strFromU8(entries['Contents/header.xml']), 'Contents/header.xml');
    const paragraphs = new Map(), bold = new Set();
    const local = node => node?.name.split(':').at(-1);
    const conversions = {intent: 'indent', prev: 'spaceBefore', next: 'spaceAfter'};
    for (const node of nodes) {
        if (local(node) === 'bold' && local(node.parent) === 'charPr') bold.add(node.parent.attrs.id);
        let ancestor = node.parent;
        while (ancestor && local(ancestor) !== 'paraPr') ancestor = ancestor.parent;
        if (!ancestor) continue;
        const id = ancestor.attrs.id, style = paragraphs.get(id) ?? {};
        paragraphs.set(id, style);
        if (local(node) === 'lineSpacing' && node.attrs.type === 'PERCENT') style.lineSpacing = Number(node.attrs.value);
        if (local(node.parent) === 'margin' && Object.hasOwn(conversions, local(node)) && node.attrs.unit === 'HWPUNIT')
            style[conversions[local(node)]] = Number(node.attrs.value) / 100;
    }
    const observations = new Map();
    for (const [name, data] of Object.entries(entries).filter(([key]) => /^Contents\/section\d+\.xml$/.test(key))) {
        for (const paragraph of indexHwpxSection(strFromU8(data), name).paragraphs) {
            const text = paragraph.textSlots.map(slot => slot.text).join('').trim();
            if (!text) continue;
            const role = nativeTypographyRole(paragraph, catalog.styleNames.get(paragraph.styleId), text);
            const styles = paragraph.textSlots.map(slot => slot.charShapeId).filter(id => catalog.chars.has(id));
            const [main] = [...Map.groupBy(styles, id => id).entries()].sort((a, b) => b[1].length - a[1].length);
            if (!main) continue;
            const id = main[0], char = catalog.chars.get(id);
            if (!observations.has(role)) observations.set(role, []);
            observations.get(role).push({...paragraphs.get(paragraph.paragraphShapeId), fontSize: char.fontSizePt,
                ratio: char.widthPercent, spacing: char.spacingPercent, bold: bold.has(id), fontFamily: catalog.fonts.get(char.fontId)});
        }
    }
    return Object.fromEntries([...observations].map(([role, rows]) => {
        const values = {};
        for (const key of ['fontSize', 'ratio', 'spacing', 'lineSpacing', 'indent', 'spaceBefore', 'spaceAfter']) {
            const observed = rows.map(row => row[key]).filter(Number.isFinite);
            if (observed.length >= rows.length * .6)
                values[key] = ['ratio', 'spacing', 'lineSpacing'].includes(key) ? Math.round(median(observed)) : median(observed);
        }
        values.bold = rows.filter(row => row.bold).length >= rows.length * .5;
        const fonts = [...Map.groupBy(rows.filter(row => row.fontFamily), row => row.fontFamily)];
        const major = fonts.sort((a, b) => b[1].length - a[1].length)[0];
        if (major?.[1].length >= rows.length * .65) values.fontFamily = major[0];
        return [role, values];
    }));
}

export async function measureRhwpStyleFit(bytes, signal, options) {
    const pages = await rhwpFitPages(bytes, signal, options);
    if (!pages) return null;
    return {measurement: measureStyleFit(pages), applied: {schema: STYLE_FIT_SCHEMA,
        page: measuredPageStyle(pages), roles: nativeRoleStyles(bytes)}};
}

export async function measureBodyLocations(document,bytes,review,signal,bodyOnly=true){
    const index=await indexCandidate(bytes);
    let layout;
    try{
        layout=visualLayout(document,bytes,index,signal,{bodyOnly});
        const links=new Map(review.harness.links.filter(link=>link.status==='linked').map(link=>[link.id,link]));
        for(const item of review.harness.objectCorrespondence?.evidence??[])
            if(item.reason==='figureLayoutParagraph')links.set(item.sourceId,item);
        const kinds=new Set(['paragraph','heading','textRegion','table','picture','caption','graph']);
        return review.inventory.items.flatMap(item=>{
            signal?.throwIfAborted();
            const kind=item.facts?.observedKind??item.kind,source=item.sources?.[0]?.pdf;
            const link=links.get(item.itemId);
            if(!kinds.has(kind)||!source||item.facts?.area||!link)return [];
            const regions=link.segments?link.segments.flatMap(segment=>layout.regions(segment.address,segment.range)):
                (link.addresses??[link.address]).flatMap(address=>layout.regions(address,link.normalizedRange));
            const pages=[...new Set(regions.map(region=>region.page))];
            const placement=!item.ownerId&&pages.length===1&&source.bbox?.length===4
                ? union(regions.flatMap(region=>region.label?[region.box,region.label.box]:[region.box])).slice(0,2)
                : null;
            return pages.length?[{id:item.itemId,kind,status:'located',source,
                output:{page:pages[0],fragments:pages.map(page=>({page})),placement}}]:[];
        });
    }finally{await layout?.clear();}
}

export async function restoreWithStyleFit(engine,input,options={}){
    const start=performance.now();
    const restore=engine.restoreSequence?.(input)??engine.restore.bind(engine);
    const {visualAuditDiskCache}=await import('./node-visual-audit-cache.mjs');
    const shared={...options,fitSourceCache:new Map(),witnessCache:new Map(),sourcePixels:visualSourcePixels(),
        pageCache:visualPageCache(undefined,renderedPageDiskCache(options.visualCacheRoot)),
        visualAuditCache:visualAuditDiskCache(options.visualCacheRoot)};
    const {checkedProjectStyleProfile,judgeProjectStyleTrial}=await import('../engine/projectStyleTrial.js');
    const {PDF_HWPX_WRITER_VERSION}=await import('../engine/pdfHwpxWriter.js');
    const saved=!input.spec?.styleFitProfile&&checkedProjectStyleProfile(options.projectStyleProfile,PDF_HWPX_WRITER_VERSION);
    let trial,trialMs,profileTrial,defaultStart=performance.now();
    if(saved){
        options.onProgress?.({stage:'style-fit-profile'});
        trial=await restore({...input,spec:{...input.spec,styleFitProfile:saved.profile}},shared);
        defaultStart=performance.now();
        trialMs=Math.round(defaultStart-start);
    }
    const original=await restore(input,{...shared,preliminaryBaseline:!saved&&!options.fullBaseline});
    if(!original.ok)return original;
    const restoreMs=Math.round(performance.now()-start);
    const {bytes,review}=original.value;
    const provisional=review.scorecard.provisionalBaseline;
    const fullBaseline=()=>restoreWithStyleFit(engine,input,{...options,fullBaseline:true});
    if(provisional?.collisionUnavailable)return fullBaseline();
    const figures = [...visualTimings(trial?.value?.review,'fit-profile-figures'),...visualTimings(review,'base-figures')];
    const timings = (fit = []) => original.value.timing = {
        restoreMs, fitMs:Math.round(performance.now()-start)-restoreMs, figures:[...figures,...fit]};
    if(saved){
        const trialScore=trial?.ok?trial.value.review.scorecard:null;
        const outcome=judgeProjectStyleTrial(review.scorecard,trialScore,review.scorecard.pages.length);
        profileTrial={id:saved.id,writerVersion:saved.writerVersion,profile:saved.profile,...outcome,
            defaultScore:review.scorecard.total,trialScore:trialScore?.total??null,
            defaultMs:Math.round(performance.now()-defaultStart),trialMs,draftSha256:trialScore?.draftSha256??null};
        review.projectStyleTrial=profileTrial;
    }
    let result,stopPrefetch;
    try{
        if(provisional){
            const {prefetchVisualSource}=await import('./node-source-visual-prefetch.mjs');
            stopPrefetch=prefetchVisualSource(input.bytes,input.bundle,review.scorecard,shared.sourcePixels,options.signal);
        }
        result=await fitReproduction({pdf:input.bytes,baseDraft:bytes,baseScore:review.scorecard,baseReview:review,
            appliedBaseline:review.styleFitApplied,requested:profileTrial?.eligible?saved.profile:input.spec?.styleFitProfile,
            styleSeed:profileTrial?.eligible?trial.value:null,engine:{restore},input,maxPerStage:2,
            retryOnlyMeasuredOvershoot:true},shared);
    }catch(error){
        await stopPrefetch?.();
        stopPrefetch=null;
        options.signal?.throwIfAborted();
        if(provisional)return fullBaseline();
        options.onFitError?.(error);
        review.automaticStyleFitFailed=true;
        timings();
        return original;
    }finally{await stopPrefetch?.();}
    if(profileTrial)result.review.styleFitRun.projectStyleTrial={...profileTrial,
        usedInFinal:profileTrial.eligible&&result.review.styleFitRun.bestSha256!==result.review.styleFitRun.baseSha256};
    if(provisional&&(!result.review.scorecard.metrics.pagination||
        result.review.scorecard.metrics.pagination.pageCount!==review.scorecard.pages.length||
        result.review.styleFitRun.bestSha256===result.review.styleFitRun.baseSha256))return fullBaseline();
    if(result.review.styleFitRun.bestSha256===result.review.styleFitRun.baseSha256)
        original.value.fitted={review:{styleFitRun:result.review.styleFitRun}};
    else original.value.fitted=result;
    timings(result.timing);
    return original;
}

function visualTimings(review, stage) {
    return (review?.harness?.visual ?? []).flatMap(({timing}) => timing ? [{
        stage, observations:timing.observations, deferred:timing.deferred??0, auditHits:timing.auditHits??0,
        totalMs:timing.totalMs, prepareMs:timing.prepareMs,
        sourceMs:timing.sourceCache?.renderMs, draftMs:timing.draftCache?.renderMs, pixelMs:timing.pixelMs,
        witnessMs:timing.witness?.milliseconds,diskHits:timing.diskHits,
        sourceRenders:timing.sourceCache?.renders,draftRenders:timing.draftCache?.renders,
        draftSheets:timing.sheets,draftSheetPages:timing.sheetPages,pngMs:timing.png?.ms}] : []);
}

export async function fitReproduction({pdf, baseDraft, baseScore, baseReview, appliedBaseline, requested, styleSeed, engine, input, printedBaseline,
    maxPerStage, retryOnlyMeasuredOvershoot}, options = {}) {
    const {signal, onProgress} = options;
    if (baseScore.sourceSha256 !== sha(pdf) || baseScore.draftSha256 !== sha(baseDraft) ||
        !Array.isArray(baseScore.pages) || !baseScore.pages.length || baseScore.pages.length > 300)
        throw Error('Style fit base revision mismatch');
    onProgress?.({stage: 'style-fit-measure'});
    const pageCache=options.pageCache??visualPageCache();
    const source = measureStyleFit(await pdfFitPages(pdf, baseScore.pages, signal,boundSourcePageKinds(baseDraft,baseScore.sourceSha256)));
    const before = await measureRhwpStyleFit(baseDraft, signal, {pageCache});
    const baseline = {bytes: baseDraft, score: baseScore, review:baseReview??{scorecard:baseScore}, ...before, requested};
    if (appliedBaseline?.schema === STYLE_FIT_SCHEMA) {
        baseline.applied = {...before.applied, page: {...before.applied.page, ...appliedBaseline.page},
            roles: Object.fromEntries([...new Set([...Object.keys(before.applied.roles), ...Object.keys(appliedBaseline.roles ?? {})])]
                .map(role => [role, {...before.applied.roles[role], ...appliedBaseline.roles?.[role]}]))};
    }
    const witnessCache = options.witnessCache??new Map(), fitSourceCache = options.fitSourceCache??new Map();
    const {runLockedStyleFit}=await import('../engine/styleFitLocked.js');
    const timing=[];
    const build = async (profile, mode, prepared, pass, expectedPageCount) => {
        if (!engine) return null;
        let preview,rejectedPageCount;
        const inspectFitCandidate=mode==='typography'&&expectedPageCount!=null&&!input.captionRepairs?.length?
            async ({bytes})=>{
                preview=await openNativePreview(bytes);
                const pageCount=preview.document.pageCount();
                if(pageCount===expectedPageCount)return true;
                rejectedPageCount=pageCount;
                return false;
            }:undefined;
        try{
            const response=prepared?.bytes?{ok:true,value:prepared}:
                await engine.restore({...input,bytes:pdf,sourcePages:baseScore.pages,
                    spec:{...input.spec,styleFitProfile:profile}}, {signal,witnessCache,fitSourceCache,pageCache,sourcePixels:options.sourcePixels,
                        visualAuditCache:options.visualAuditCache,inspectFitCandidate,
                        onProgress:mode==='score'?event=>onProgress?.({...event,stage:`fit-${pass}-${event.stage}`}):undefined,
                        geometryProbe:mode==='geometry',inventoryProbe:mode==='objects'||mode==='typography'});
            if(rejectedPageCount!=null)return {rejectedPageCount};
            if(!response.ok)return null;
            const {bytes,review}=response.value;
            if(mode==='score'){
                timing.push(...visualTimings(review,pass==='frame'?'fit-frame-figures':'fit-role-figures'));
                onProgress?.({stage:`fit-${pass}-measure`});
            }
            if(mode==='objects')return {bytes,review};
            if(mode==='geometry'){
                const pages=await rhwpFitPages(bytes,signal,{pageCache,geometryOnly:true});
                return {measurement:measureStyleFit(pages),applied:review.styleFitApplied};
            }
            if(mode==='typography'){
                preview??=await openNativePreview(bytes);
                const pageCount=preview.document.pageCount();
                if(expectedPageCount!=null&&pageCount!==expectedPageCount)return {rejectedPageCount:pageCount};
                const pages=await rhwpFitPages(bytes,signal,{sampleRaster:false,preview});
                const bodyLocations=await measureBodyLocations(preview.document,bytes,review,signal);
                return {bytes,review,bodyLocations,measurement:measureStyleFit(pages),applied:review.styleFitApplied};
            }
            const pages=await rhwpFitPages(bytes,signal,{pageCache});
            return {bytes,review,measurement:measureStyleFit(pages),applied:review.styleFitApplied,score:review.scorecard};
        }finally{preview?.dispose();}
    };
    const trial = async (profile, best, stage, inspect, inspectPageCount) => {
        if (!engine) return {error: 'writerUnavailable'};
        let measurement, rejected;
        const inspectFitCandidate = async ({bytes, review}) => {
            const pages = await rhwpFitPages(bytes, signal, {pageCache,acceptPageCount(count) {
                rejected = inspectPageCount(count);return !rejected;
            }});
            if (!pages) return false;
            measurement = measureStyleFit(pages);
            rejected = inspect(measurement, review.styleFitApplied);
            return !rejected;
        };
        const response = await engine.restore({...input, bytes: pdf, sourcePages: baseScore.pages, previousScore: best.score,
            spec: {...input.spec, styleFitProfile: profile}}, {signal, witnessCache, fitSourceCache, pageCache, inspectFitCandidate, onProgress: event => onProgress?.({
                ...event, stage: `style-fit-${stage}`})});
        if (!response.ok) return {error: rejected ?? (response.error?.code === 'STYLE_FIT_NOT_APPLIED' ? 'writerUnavailable' : response.error?.code ?? 'restoreFailed')};
        const {bytes, review} = response.value;
        if (!review.styleFitApplied) return {error: 'writerUnavailable'};
        measurement ??= (await measureRhwpStyleFit(bytes, signal)).measurement;
        return {bytes, review, measurement, applied: review.styleFitApplied, score: review.scorecard};
    };
    const calibration = options.legacyFit&&printedBaseline &&
        await compareStyleFitPrint(pdf, baseDraft, baseScore, printedBaseline, {source, draft: before.measurement, signal});
    const seedMeasurement=styleSeed&&await measureRhwpStyleFit(styleSeed.bytes,signal,{pageCache});
    const startingDraft=seedMeasurement?{...styleSeed,measurement:seedMeasurement.measurement,
        applied:styleSeed.review.styleFitApplied,score:styleSeed.review.scorecard}:undefined;
    let priorMeasurement;
    const measurePriorTypography=options.priorVerifiedDraft?async()=>priorMeasurement??=
        measureStyleFit(await rhwpFitPages(options.priorVerifiedDraft,signal,{sampleRaster:false})):undefined;
    const priorProvenance=options.priorVerifiedDraft&&readHwpxPackage(options.priorVerifiedDraft,name=>name===provenancePath)[provenancePath];
    const priorPrintCompatible=priorProvenance&&JSON.parse(strFromU8(priorProvenance)).bodyPrintFallbacks?.length>0;
    const countEquivalentUnitRepairs=options.priorVerifiedDraft?async candidate=>{
        try{
            const {countEquivalentRasterUnitRepairs}=await import('./node-raster-unit-repair.mjs');
            return countEquivalentRasterUnitRepairs(options.priorVerifiedDraft,candidate);
        }catch{return 0;}
    }:undefined;
    const {best, receipt,validationDraft} = options.legacyFit?
        await runStyleFit({source,baseline,trial,maxPerStage,calibration:calibration?.calibration,retryOnlyMeasuredOvershoot,signal,onProgress}):
        await runLockedStyleFit({source,baseline,requested,startingDraft,probe:profile=>build(profile,'geometry'),
            verifyObjects:profile=>build(profile,'objects'),score:(profile,pass)=>build(profile,'score',undefined,pass),
            measureTypography:options.diagnosticStages?undefined:(profile,prepared,expectedPages)=>build(profile,'typography',prepared,undefined,expectedPages),
            verifyPrint:options.verifyPrint,priorVerifiedScore:options.priorVerifiedScore,
            measurePriorTypography,priorPrintCompatible,countEquivalentUnitRepairs,
            diagnosticStages:options.diagnosticStages,flowing:input?.spec?.flowBodyPages!==false,signal,onProgress});
    const first = source.pages[0], draftFirst = before.measurement.pages[0], finalFirst = best.measurement.pages[0];
    const extract = item => ({features:item.features,pages:[item]});
    const {bodyBoundaryFit}=await import('../engine/styleFitLocked.js');
    const flowing=input?.spec?.flowBodyPages!==false;
    const chosenBoundaries=bodyBoundaryFit(source,best,flowing);
    receipt.firstPage = {sourcePage: first.page, draftPage: draftFirst.page,
        before: styleFitResiduals(extract(first),extract(draftFirst),null,bodyBoundaryFit(source,baseline,flowing)),
        after: styleFitResiduals(extract(first),extract(finalFirst),null,chosenBoundaries)};
    const prior=options.priorVerifiedScore;
    if(measurePriorTypography&&prior?.draftSha256!==best.score.draftSha256&&best.score.total<=prior?.total&&
        prior?.pages?.join(',')===baseScore.pages.join(',')){
        const previous=await measurePriorTypography();
        const pitch=rows=>rows.find(row=>row.key==='tableBody.pitch')??null;
        receipt.priorVerifiedTablePitch={draftSha256:prior.draftSha256,chapter:pitch(styleFitResiduals(source,previous)),
            opening:pitch(styleFitResiduals(extract(first),extract(previous.pages[0])))};
    }
    if(best!==baseline){
        try{
            const {recordBoundaryInk}=await import('./node-body-boundary-ink.mjs');
            await recordBoundaryInk(pdf,source,best,chosenBoundaries,{signal,pageCache});
            const measured=new Map(chosenBoundaries.evidence.filter(row=>row.topInk).map(row=>[row.page,row]));
            for(const edge of receipt.stages.find(stage=>stage.stage==='typography')?.boundaries?.evidence??[]){
                const confirmation=measured.get(edge.page);
                if(confirmation?.draftPage===edge.draftPage)edge.topInk=confirmation.topInk;
            }
        }catch{signal?.throwIfAborted(); /* The scored revision retains its nominal geometry. */}
    }
    if (validationDraft) await options.captureValidationDraft?.(validationDraft,receipt);
    return {bytes: best.bytes, review: {...best.review, styleFitRun: receipt, reportReady: false, supervisorAccepted: false},timing};
}

export async function compareStyleFitPrint(pdf, bytes, score, printed, {source, draft, signal, printedAlignment, review} = {}) {
    if (sha(pdf) !== score.sourceSha256 || sha(bytes) !== score.draftSha256) throw Error('Style fit print revision mismatch');
    source ??= measureStyleFit(await pdfFitPages(pdf, score.pages, signal,boundSourcePageKinds(bytes,score.sourceSha256)));
    draft ??= (await measureRhwpStyleFit(bytes, signal)).measurement;
    const print = measureStyleFit(await pdfFitPages(printed, null, signal));
    const calibration = {...calibrateStyleFit(draft, print), draftSha256: score.draftSha256, printSha256: sha(printed)};
    function boundaries(candidate,pageKey,bodyKey){
        const numbers=Map.groupBy(candidate.pages.filter(page=>page.printedNumber!=null),page=>page.printedNumber);
        return source.pages.map(page=>{
            const matches=numbers.get(page.printedNumber);
            const match=matches?.length===1?matches[0]:null;
            const expected=page.bodyEnvelope,actual=match?.bodyEnvelope??null;
            const topMarginDelta=Number.isFinite(page.bodyMarginTop)&&Number.isFinite(match?.bodyMarginTop)
                ? match.bodyMarginTop-page.bodyMarginTop:null;
            return {sourcePage:page.page,[pageKey]:match?.page??null,printedNumber:page.printedNumber,source:expected,[bodyKey]:actual,topMarginDelta,
                sourceEdges:page.bodyEdges,draftEdges:match?.bodyEdges??null,sourceHeader:page.headerBoundary,
                draftHeader:match?.headerBoundary??null,paperBodyFrame:match?.paperBodyFrame??null,
                spacing:pairedFlowGaps(page,match),
                ...(expected&&actual?{delta:Object.fromEntries(['left','right','top','bottom'].map(side=>[side,actual[side]-expected[side]]))}:{})};
        });
    }
    const bodyBoundaries=boundaries(print,'printedPage','printed');
    const rhwpBodyBoundaries=boundaries(draft,'draftPage','draft');
    const printedRows = printedAlignment?.(bodyBoundaries) ?? [];
    const evidence={evidence:bodyBoundaries.map((row,index)=>{
        const alignment=printedRows[index]?.status;
        return {page:row.sourcePage,alignment,
            ...compareBodyLineEdges({bodyEdges:row.sourceEdges},{bodyEdges:row.draftEdges},alignment==='same')};
    })};
    const {bodyBoundaryFit,printedHeaderClearance}=await import('../engine/styleFitLocked.js');
    const extract = item => ({features:item.features,pages:[item]});
    return {renderer: 'Hancom PDF', sourceSha256: score.sourceSha256, draftSha256: score.draftSha256,
        sourcePages: source.pageCount, draftPages: draft.pageCount, printedPages: print.pageCount, calibration,
        headerRight: assessHeaderRight(source,print), rhwpHeaderRight: assessHeaderRight(source,draft),
        header: printedHeaderClearance(source,print),
        residuals: styleFitResiduals(source,print,null,evidence),
        rhwpResiduals: styleFitResiduals(source,draft,null,
            bodyBoundaryFit(source,{measurement:draft,review},review?.harnessOptions?.flow!==false)),
        firstPage: styleFitResiduals(extract(source.pages[0]),extract(print.pages[0]),null,evidence),
        bodyBoundaries,rhwpBodyBoundaries,
        reportReady: false, supervisorAccepted: false};
}
