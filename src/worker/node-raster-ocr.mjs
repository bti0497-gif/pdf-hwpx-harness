import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {createCanvas, GlobalFonts, ImageData} from '@napi-rs/canvas';
import {ReportEngineError, engineCheckCancelled} from '../engine/engineContract.js';
import {pdfGraphics} from '../engine/pdfStructure.js';
import {loadPdfImageObject, pdfImageRgba} from '../engine/pdfImagePixels.js';
import {tiledFigureBands} from '../engine/pdfPictureInventory.js';
import {pdfFurnitureRegion} from '../engine/pdfRestoration.js';
import {markerInk, isHancomTextStrip, planRasterReads, rasterStripGroups, rasterAngleMarkLine, corroborateRasterAngles, recoverRasterPage, corroborateRasterWords} from '../engine/pdfRasterText.js';
import {opticalWitness} from './node-visual-ocr.mjs';
import {nativeUnitRows,corroborateRasterUnits,recognizeUnitBrackets,terminalPeriodCandidate,corroborateTerminalPeriod,
    applyRasterTextCorrection} from '../engine/pdfRasterUnits.js';

const require = createRequire(import.meta.url);
const script = fileURLToPath(new URL('./windows-ocr.ps1', import.meta.url));

function typography(calibrateRasterInk) {
    const ctx = createCanvas(1, 1).getContext('2d');
    const fonts = join(process.env.WINDIR || 'C:/Windows', 'Fonts');
    const hancom = GlobalFonts.registerFromPath(join(fonts, 'HANBatang.ttf'), 'Report OCR Batang');
    const font = hancom ? '함초롬바탕' : '바탕';
    const metricFont = hancom ? 'Report OCR Batang' : font;
    const measure = (text, size, width) => {
        ctx.font = `${size}px "${metricFont}"`;
        const spaces = (text.match(/ /g) || []).length;
        const measured = ctx.measureText(text).width + spaces * Math.max(0, size * .5 - ctx.measureText(' ').width);
        return {font, widthPercent: measured > .5 ?
            Math.max(70, Math.min(100, Math.round((width + Math.min(1.6, size * .13)) / measured * 100))) : 100};
    };
    if(calibrateRasterInk)measure.glyphSize = words => {
        ctx.font = `40px "${metricFont}"`;
        const sizes = words.flatMap(({text,ink})=>{
            if(!ink||!/^\p{Script=Hangul}{2,}$/u.test(text))return [];
            const metrics=ctx.measureText(text);
            const height=metrics.actualBoundingBoxAscent+metrics.actualBoundingBoxDescent;
            const size=height>0?ink.h*40/height:0;
            return size>=8.5&&size<=17?[size]:[];
        }).sort((a,b)=>a-b);
        if(sizes.length<2)return null;
        const middle=Math.floor(sizes.length/2);
        return (sizes[middle]+sizes[Math.floor((sizes.length-1)/2)])/2;
    };
    return measure;
}

function recoveredLines(page){
    return [...page.lines,...page.tables.flatMap(table=>table.cells.flatMap(cell=>cell.lines??[]))]
        .filter(line=>line.ocr&&line.rasterSourceIds?.length);
}

function recordRepairs(recovered,page,evidence,lines,corrections){
    if(!corrections.length)return;
    evidence.reviewItems.push(...corrections);
    const repairs=recovered.evidence.unitRepairs??=[];
    repairs.push(...corrections.map(({priorText,text,tableId,sourceImageIds,before,after,reasons})=>
        ({page:page.number,priorText,text,tableId,sourceImageIds,...(before?{before,after,reason:reasons[0]}:{})})));
    const byStrip=new Map(lines.map(line=>[line.rasterSourceIds[0],line]));
    for(const row of evidence.rows){
        const line=byStrip.get(row.sourceImageIds[0]);
        if(line){row.text=line.text;row.widthPercent=line.runs[0].style.widthPercent;}
    }
    const repaired=new Set(corrections.flatMap(change=>change.sourceImageIds));
    for(const table of page.tables)for(const cell of table.cells){
        if(cell.lines?.some(line=>line.rasterSourceIds?.some(id=>repaired.has(id))))cell.text=cell.lines.map(line=>line.text).join('\n');
    }
}

export function verifyRasterUnits(original,recovered){
    const evidenceByPage=new Map(recovered.evidence.pages.map(page=>[page.page,page]));
    let measure;
    for(const page of recovered.pdf.pages){
        const evidence=evidenceByPage.get(page.number);
        if(!evidence?.rows?.some(row=>row.containsDigits))continue;
        const rows=nativeUnitRows(original.pages.filter(neighbor=>Math.abs(neighbor.number-page.number)===1)
            .flatMap(neighbor=>neighbor.tables));
        const lines=recoveredLines(page);
        const corrections=corroborateRasterUnits(page.lines.filter(line=>line.ocr&&line.rasterSourceIds?.length),rows,measure??=typography(false));
        for(const line of lines){
            const reading=recognizeUnitBrackets(line.text);
            if(!reading.changes.length)continue;
            applyRasterTextCorrection(line,reading.text,measure);
            corrections.push(...reading.changes.map(change=>({...change,bbox:line.bbox,sourceImageIds:line.rasterSourceIds})));
        }
        recordRepairs(recovered,page,evidence,lines,corrections);
    }
    return recovered;
}

export async function verifyRasterText(bytes,original,recovered,{signal}={}){
    verifyRasterUnits(original,recovered);
    const evidenceByPage=new Map(recovered.evidence.pages.map(page=>[page.page,page]));
    const pages=recovered.pdf.pages.filter(page=>evidenceByPage.has(page.number)&&recoveredLines(page).some(line=>terminalPeriodCandidate(line.text)));
    if(!pages.length)return recovered;
    const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
    const root=dirname(require.resolve('pdfjs-dist/package.json'));
    const task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:false,disableFontFace:true,
        enableXfa:false,useWorkerFetch:false,cMapUrl:join(root,'cmaps')+'/',cMapPacked:true,
        standardFontDataUrl:join(root,'standard_fonts')+'/',wasmUrl:join(root,'wasm')+'/'});
    const witness=opticalWitness(signal,undefined,3,true),measure=typography(false);
    const retryVerification=new Set();
    try{
        const pdf=await task.promise;
        for(const page of pages){
            engineCheckCancelled(signal);
            const sheet=await pdf.getPage(page.number),viewport=sheet.getViewport({scale:1});
            const lines=recoveredLines(page),corrections=[];
            try{
                const jobs=[];
                for(const line of lines.filter(line=>terminalPeriodCandidate(line.text))){
                    const [left,top,right,bottom]=line.bbox;
                    const scale=5,x=Math.max(0,left-1),y=Math.max(0,top-1);
                    const w=Math.ceil((Math.min(viewport.width,right+6)-x)*scale),h=Math.ceil((Math.min(viewport.height,bottom+2)-y)*scale);
                    if(w<1||h<1||w*h>280_000)continue;
                    const canvas=createCanvas(w,h);
                    try{
                        await sheet.render({viewport,canvasContext:canvas.getContext('2d'),canvas,
                            transform:[scale,0,0,scale,-x*scale,-y*scale],background:'white'}).promise;
                        const reading=witness.read(canvas,line.rasterSourceIds.join('+')+':period');
                        jobs.push(reading.then(result=>{
                            if(!result){retryVerification.add(page.number);return;}
                            const change=corroborateTerminalPeriod(line.text,result);
                            if(change){
                                applyRasterTextCorrection(line,line.text+'.',measure);
                                return {...change,bbox:line.bbox,sourceImageIds:line.rasterSourceIds};
                            }
                        }).finally(()=>{canvas.width=canvas.height=1;}));
                    }catch(error){canvas.width=canvas.height=1;engineCheckCancelled(signal);retryVerification.add(page.number);}
                }
                corrections.push(...(await Promise.all(jobs)).filter(Boolean));
                recordRepairs(recovered,page,evidenceByPage.get(page.number),lines,corrections);
            }finally{sheet.cleanup();}
        }
    }finally{await witness.close();await task.destroy();}
    if(retryVerification.size)recovered.retryVerification=retryVerification;
    return recovered;
}

function confirmedLeadingDash(words, independent, ctx, start, scale) {
    const first = words[0];
    const compact = value => value.normalize('NFKC').replace(/\s/gu, '');
    if (!first || words.length < 2 || !(independent?.confidence >= 85)) return null;
    const witness = compact(independent.text), text = compact(words.map(word=>word.text).join(''));
    if (!witness.startsWith('-') || !witness.endsWith(text) || witness.length > text.length + 2) return null;
    const left = Math.max(0,Math.floor(start)), top = Math.max(0,Math.floor(first.bbox[1]));
    const width = Math.floor(first.bbox[0])-left, height = Math.ceil(first.bbox[3])-top;
    if (width < scale*3 || width > scale*24 || height < scale*4 || height > scale*24) return null;
    const {data} = ctx.getImageData(left,top,width,height);
    let x0=width,y0=height,x1=-1,y1=-1,ink=0;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const index=(y*width+x)*4;
        if(data[index]>=130||data[index+3]<180)continue;
        x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);ink++;
    }
    const w=x1-x0+1,h=y1-y0+1;
    if(!ink||w<scale*3||w>scale*10||h>scale*1.4||w<4*h||ink/(w*h)<.65||
        Math.abs((y0+y1)/2-height/2)>height*.25)return null;
    return {text:'-',bbox:[left+x0,top+y0,left+x1+1,top+y1+1]};
}

async function recognizeStrips(page, operators, strips, viewport, recognize, signal, maxScale = 3, witness, measureInk=false, angleMarks=[]) {
    const left = Math.max(0, Math.min(...strips.map(strip => strip.bbox[0])) - 8);
    const top = Math.max(0, Math.min(...strips.map(strip => strip.bbox[1])) - 8);
    const right = Math.min(viewport.width, Math.max(...strips.map(strip => strip.bbox[2])) + 8);
    const bottom = Math.min(viewport.height, Math.max(...strips.map(strip => strip.bbox[3])) + 8);
    const scale = Math.min(maxScale, 3000 / Math.max(right - left, bottom - top));
    const canvas = createCanvas(Math.ceil((right - left) * scale), Math.ceil((bottom - top) * scale));
    const output = canvas.getContext('2d');
    try {
        output.fillStyle = 'white';
        output.fillRect(0, 0, canvas.width, canvas.height);
        for (const strip of [...strips].sort((a,b)=>a.operator-b.operator)) {
            engineCheckCancelled(signal);
            const arg = operators.argsArray[strip.operator][0];
            const image = typeof arg === 'string' ?
                await loadPdfImageObject(arg.startsWith('g_') ? page.commonObjs : page.objs, arg, signal) : arg;
            const source = createCanvas(image.width, image.height);
            try {
                const ctx = source.getContext('2d');
                if (image.bitmap) ctx.drawImage(image.bitmap, 0, 0);
                else ctx.putImageData(new ImageData(pdfImageRgba(image), image.width, image.height), 0, 0);
                const [a, b, c, d, e, f] = strip.transform;
                output.setTransform(scale * a / image.width, scale * b / image.width, -scale * c / image.height,
                    -scale * d / image.height, scale * (c + e - left), scale * (d + f - top));
                output.drawImage(source, 0, 0);
            } finally {
                source.width = source.height = 0;
            }
        }
        const originalWords = await recognize(canvas.toBuffer('image/png'));
        const independent = originalWords.length && witness
            ? await witness.read(canvas, strips.map(strip => strip.id).join('+') + '@' + scale) : null;
        const corroborated = corroborateRasterWords(originalWords,independent);
        const dash = confirmedLeadingDash(originalWords,independent,output,(Math.min(...strips.map(strip=>strip.bbox[0]))-left)*scale,scale);
        const words = dash ? [dash,...corroborated] : corroborated;
        const measured=words.map(({text,bbox,priorText,alternativeText}) => {
            let ink;
            if (/^[0Oo]$/u.test(text)||measureInk&&/^\p{Script=Hangul}{2,}$/u.test(text)) {
                const x=Math.max(0,Math.floor(bbox[0])-1), y=Math.max(0,Math.floor(bbox[1])-1);
                const w=Math.min(canvas.width,Math.ceil(bbox[2])+1)-x,h=Math.min(canvas.height,Math.ceil(bbox[3])+1)-y;
                if(w>0 && h>0 && w*h<100000){
                    ink=markerInk(output.getImageData(x,y,w,h).data,w,h);
                    if(ink)ink={...ink,w:ink.w/scale,h:ink.h/scale};
                }
            }
            return {text,bbox:bbox.map((value,i)=>value/scale+(i%2?top:left)),ink,...(priorText?{priorText}:{}),...(alternativeText?{alternativeText}:{})};
        });
        return corroborateRasterAngles(measured,independent,angleMarks);
    } finally {
        canvas.width = canvas.height = 0;
    }
}

export async function withRecognizer(signal, recognizePages, language='ko', {lazy=false}={}) {
    let child, closed, output, read;
    const abort = () => child?.kill();
    const start = async () => {
        if (process.platform !== 'win32') throw new ReportEngineError('OCR_UNAVAILABLE', 'Windows OCR is unavailable.');
        engineCheckCancelled(signal);
        child = spawn(join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
            ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Language',language],
            {windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
        closed = once(child, 'close').catch(() => {});
        child.stdin.on('error', () => {});
        output = createInterface({input: child.stdout, crlfDelay: Infinity});
        const responses = output[Symbol.asyncIterator]();
        signal?.addEventListener('abort', abort, {once: true});
        read = async () => {
            const {value, done} = await responses.next();
            engineCheckCancelled(signal);
            if (done) throw new ReportEngineError('OCR_UNAVAILABLE', 'Could not start Windows OCR.');
            return JSON.parse(value);
        };
        if (!(await read()).ready) throw new ReportEngineError('OCR_UNAVAILABLE', 'Windows OCR language is unavailable.');
    };
    try {
        if (!lazy) await start();
        return await recognizePages(async png => {
            engineCheckCancelled(signal);
            if (!child) await start();
            child.stdin.write(png.toString('base64') + '\n');
            const result = await read();
            if (!Array.isArray(result.words)) throw new ReportEngineError('OCR_FAILED', 'Windows could not recognize the PDF page image.');
            return result.words;
        });
    } finally {
        output?.close();
        child?.stdin.end();
        if (closed) await closed;
        signal?.removeEventListener('abort', abort);
    }
}

export async function recoverNodePdfRasterText(bytes, pdf, numbers, {signal, onProgress = () => {},calibrateRasterInk=false} = {}) {
    engineCheckCancelled(signal);
    if (createHash('sha256').update(bytes).digest('hex') !== pdf.source.sha256)
        throw new ReportEngineError('BINDING_MISMATCH', 'PDF bytes differ from the analyzed source.');
    const sources = pdf.pages.filter(page => numbers.includes(page.number) && page.kind !== 'blank' &&
        !page.ocr?.mergedLines && page.images.some(image => image.kind === 'text-raster'));
    const recovered = new Map(), excludeImageIds = new Set(), pages = [];
    if (sources.length) await withRecognizer(signal, async recognize => {
        const {getDocument, OPS} = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const root = dirname(require.resolve('pdfjs-dist/package.json'));
        const task = getDocument({data: bytes.slice(), isEvalSupported: false, useSystemFonts: false, disableFontFace: true,
            enableXfa: false, useWorkerFetch: false, cMapUrl: join(root, 'cmaps') + '/', cMapPacked: true,
            standardFontDataUrl: join(root, 'standard_fonts') + '/', wasmUrl: join(root, 'wasm') + '/'});
        const abort = () => { void task.destroy().catch(() => {}); };
        const witness = opticalWitness(signal);
        signal?.addEventListener('abort', abort, {once: true});
        try {
            const document = await task.promise;
            const measure = typography(calibrateRasterInk);
            for (const [index, source] of sources.entries()) {
                engineCheckCancelled(signal);
                onProgress({stage:'raster-ocr', page: source.number, current:index+1, index, total: sources.length});
                const page = await document.getPage(source.number);
                try {
                    const operators = await page.getOperatorList();
                    const viewport = page.getViewport({scale: 1});
                    const graphics = pdfGraphics(operators, OPS, viewport);
                    const figureTiles=new Set(tiledFigureBands(source.images.filter(image=>!pdfFurnitureRegion(image.bbox,source)))
                        .flatMap(band=>band.tileParts.map(image=>image.id)));
                    const strips = source.images.filter((image, i) => {
                        const found = graphics.images[i];
                        if (!found || image.operator !== found.operator || image.kind !== found.kind ||
                            !image.bbox.every((v, j) => Math.abs(v - found.bbox[j]) < 1e-6))
                            throw new ReportEngineError('BINDING_MISMATCH', 'PDF picture geometry differs from analysis.');
                        const args = operators.argsArray[found.operator];
                        return !figureTiles.has(image.id)&&isHancomTextStrip(found, args?.[1] ?? args?.[0]?.width, args?.[2] ?? args?.[0]?.height);
                    });
                    if (!strips.length) continue;
                    const plan = planRasterReads(source, strips);
                    const words = plan.batch.length
                        ? await recognizeStrips(page, operators, plan.batch, viewport, recognize, signal,3,undefined,calibrateRasterInk)
                        : [];
                    const first = recoverRasterPage(source, strips, words, measure);
                    const isolated = new Map();
                    const converted = new Set(first.convertedIds);
                    const pending = [...plan.isolated, ...rasterStripGroups(plan.batch)
                        .filter(({images}) => images.every(image => !converted.has(image.id)))];
                    for (const {box, images} of pending) {
                        const short = box[2] - box[0] <= 36;
                        const angleLine=rasterAngleMarkLine(source,box);
                        const angleMarks=angleLine?graphics.textGlyphs.filter(glyph=>/^[°˚]$/u.test(glyph.text)&&
                            glyph.x>=angleLine.bbox[0]-.2&&glyph.x<angleLine.bbox[2]&&
                            glyph.baseline>=angleLine.bbox[1]&&glyph.baseline<=angleLine.bbox[3]+1).sort((a,b)=>a.x-b.x):[];
                        const reading = await recognizeStrips(page, operators, images, viewport, recognize, signal, short ? 2 : 5, witness,calibrateRasterInk,angleMarks);
                        const retry = reading.length || !short ? reading
                            : await recognizeStrips(page, operators, images, viewport, recognize, signal, 5,undefined,calibrateRasterInk);
                        if (retry.length) isolated.set(images[0].id, retry);
                    }
                    const result = isolated.size ? recoverRasterPage(source, strips, words, measure, isolated) : first;
                    recovered.set(source.number, result.page);
                    for (const id of result.convertedIds) excludeImageIds.add(id);
                    const isolatedCount = plan.isolated.reduce((n,group)=>n+group.images.length,0);
                    result.evidence.readPlan = {batch:plan.batch.length, isolated:isolatedCount,
                        skipped:strips.length-plan.batch.length-isolatedCount};
                    pages.push(result.evidence);
                } finally {
                    page.cleanup();
                }
            }
        } finally {
            signal?.removeEventListener('abort', abort);
            await task.destroy();
            await witness.close();
        }
    }, 'ko', {lazy:true});
    return {pdf: {...pdf, pages: pdf.pages.map(page => recovered.get(page.number) || page)}, excludeImageIds, evidence: {
        schema: 'hwpx-harness-pdf-raster-ocr/1', method: 'windows-korean-ocr', sourceSha256: pdf.source.sha256,
        converted: excludeImageIds.size, retained: pages.reduce((sum, page) => sum + page.retained, 0),
        pages, needsProofreading: excludeImageIds.size > 0, reportReady: false, supervisorAccepted: false
    }};
}
