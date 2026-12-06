import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {basename, join, resolve, sep} from 'node:path';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {fitReproduction, compareStyleFitPrint} from '../src/worker/node-style-fit.mjs';
import {createReportEngine} from '../src/engine/engineFacade.js';
import {scanPdfDirect, hwpxPixelHash} from '../src/worker/node-harness-pdf.mjs';
import {checkVisualReview} from '../src/worker/node-visual-review.mjs';
import {checkLineLayout} from '../src/worker/node-line-layout.mjs';
import {extractNodePdfPictures} from '../src/worker/node-pictures.mjs';
import {installedFontFamilies} from '../src/worker/node-installed-fonts.mjs';
import {DOMMatrix, Path2D, ImageData} from '@napi-rs/canvas';
import {printBodyAnchors,classifyPrintedBoundaries} from './print-body-evidence.mjs';
import {compareBodyLineEdges} from '../src/engine/styleFitMeasurement.js';
import {lockedPrintGeometry} from '../src/engine/styleFitLocked.js';

Object.assign(globalThis, {DOMMatrix, Path2D, ImageData});

const {values: args} = parseArgs({options: {pdf: {type: 'string'}, baseline: {type: 'string'}, out: {type: 'string'},
    printed: {type: 'string'}, hancom: {type: 'boolean'}, 'legacy-fit': {type:'boolean'},
    'measure-only': {type: 'boolean'}, 'print-only': {type: 'boolean'}, 'production-fit':{type:'boolean'},
    iterations: {type: 'string', default: '1'}}});
if (!args.pdf || !args.baseline || !args.out || args['print-only'] && !args.printed && !args.hancom)
    throw Error('node tools/style-fit.mjs --pdf <source copy> --baseline <scorecard folder> --out <artifact folder> [--iterations 1..3] [--measure-only] [--hancom | --printed <Hancom PDF>] [--print-only]');
const artifacts = resolve('artifacts') + sep;
const safe = path => {
    const target = resolve(path);
    if (!target.startsWith(artifacts)) throw Error('Use a local copy or output below artifacts.');
    return target;
};
const out = safe(args.out), base = safe(args.baseline), started = performance.now();
await mkdir(out, {recursive: true});
const pdf = new Uint8Array(await readFile(safe(args.pdf)));
const baseline = JSON.parse(await readFile(join(base, 'stage2.json'), 'utf8'));
const draft = new Uint8Array(await readFile(join(base, 'candidate.hwpx')));
const printed = args.printed ? new Uint8Array(await readFile(safe(args.printed))) :
    args.hancom ? await printWithHancom(join(base, 'candidate.hwpx'), 'hancom-baseline') : undefined;
let lastStage;
let candidatePrintAudit;
const options = {legacyFit:args['legacy-fit']||args['measure-only'],diagnosticStages:!args['production-fit'],
    verifyPrint:args.hancom?verifyCandidatePrint:undefined,onProgress(event) {
    if (lastStage !== event.stage) process.stderr.write(event.stage + '\n');
    lastStage = event.stage;
},async captureValidationDraft(candidate) {
    await writeFile(join(out,'validation.hwpx'),candidate.bytes);
    await json('validation-stage2.json',candidate.review);
    if(args.hancom&&!candidatePrintAudit)await verifyCandidatePrint(candidate);
}};
let engine, input;
if (!args['measure-only'] && !args['print-only']) {
    engine = createReportEngine({scanPdfDirect, hwpxPixelHash, checkVisual: checkVisualReview, checkLineLayout,
        extractPictures: extractNodePdfPictures, installedFontFamilies,
        recoverRasterText: async (...params) => (await import('../src/worker/node-raster-ocr.mjs')).recoverNodePdfRasterText(...params)});
    const projectId = 'project:completion-style-fit';
    const reply = await engine.analyze({bytes: pdf, filename: basename(args.pdf), projectId}, options);
    if (!reply.ok) throw Error(JSON.stringify(reply.error));
    const bundle = reply.value, pages = baseline.scorecard.pages;
    const chapter = bundle.analysis.chapters.find(chapter => pages.every(page => chapter.pages.includes(page)));
    if (!chapter) throw Error('Saved score does not match a chapter in this PDF');
    const setup = baseline.harnessOptions;
    input = {bundle, projectId, chapterId: chapter.id, recoverRasterText: setup.ocr, captionRepairs: setup.captionRepairs,
        spec: {flowBodyPages: setup.flow, headingPagination: setup.headings, lineSpacingPercent: setup.lineSpacingPercent}};
}

const json = (name, value) => writeFile(join(out, name), JSON.stringify(value, null, 2) + '\n');
if (args['print-only']) {
    await writePrintAudit(draft, baseline, printed);
} else {
    const fitStarted=performance.now();
    const {bytes, review} = await fitReproduction({pdf, baseDraft: draft, baseScore: baseline.scorecard,baseReview:baseline,
        requested: baseline.harnessOptions.styleFitProfile, appliedBaseline: baseline.styleFitApplied, engine, input, printedBaseline: printed,
        maxPerStage: Number(args.iterations)}, options);
    const fit = review.styleFitRun;
    await json('fit.json', {...fit, elapsedMs: Math.round(performance.now() - started),fitMs:Math.round(performance.now()-fitStarted)});
    await writeFile(join(out, 'fit.md'), `# 조판 요소 맞춤\n\n원본 ${fit.sourcePages}쪽, 작성본 ${fit.baselinePages}→${fit.draftPages}쪽. 채점 ${fit.baselineScore.toFixed(2)}→${fit.bestScore.toFixed(2)}점.\n\n` +
        fit.stages.map(stage => `- ${stage.stage} · ${stage.status} ${stage.attempts.map(attempt => `${attempt.reason} (${attempt.beforeScore?.toFixed(2) ?? '—'}→${attempt.afterScore?.toFixed(2) ?? '—'})`).join(', ')}`).join('\n') +
        '\n\n' + residualTable(fit.firstPage.before, '첫 쪽 · 맞춤 전') + '\n' + residualTable(fit.firstPage.after, '첫 쪽 · 최선 판') + '\n' +
        residualTable(fit.initial, '장 전체 · 맞춤 전') + '\n' + residualTable(fit.residuals, '장 전체 · 최선 판'));
    await writeFile(join(out, 'candidate.hwpx'), bytes);
    await writeFile(join(out, 'stage2.json'), JSON.stringify(review.scorecard ? review : baseline));
    if (args.hancom) {
        const finalPrint = fit.baseSha256 === fit.bestSha256 ? printed : await readFile(join(out,'hancom-validation.pdf'));
        await writePrintAudit(bytes, review.scorecard ? review : baseline, finalPrint);
    }
}

async function verifyCandidatePrint(candidate){
    const path=join(out,'validation.hwpx');
    await writeFile(path,candidate.bytes);
    let print;
    try{print=await printWithHancom(path,'hancom-validation');}
    catch(error){
        candidatePrintAudit={sourceSha256:candidate.score.sourceSha256,draftSha256:candidate.score.draftSha256,
            printedPages:null,passed:false};
        await json('validation-hancom.json',{...candidatePrintAudit,error:error.message});
        return candidatePrintAudit;
    }
    const receipt=JSON.parse(await readFile(join(out,'hancom-validation-receipt.json'),'utf8'));
    const {anchors}=await printBodyAnchors(print,candidate.review);
    const audit=await compareStyleFitPrint(pdf,candidate.bytes,candidate.score,print,{
        review:candidate.review,printedAlignment:rows=>classifyPrintedBoundaries(rows,anchors,'printedPage','한글 2020',candidate.review.harnessOptions.flow)});
    const rows=classifyPrintedBoundaries(audit.bodyBoundaries,anchors,'printedPage','한글 2020',candidate.review.harnessOptions.flow);
    const within=value=>Number.isFinite(value)&&Math.abs(value)<=2;
    const checked=rows.map((row,index)=>{
        const {sourceEdges,draftEdges}=audit.bodyBoundaries[index];
        return {...row,bodyLines:compareBodyLineEdges({bodyEdges:sourceEdges},{bodyEdges:draftEdges},row.status==='same')};
    });
    const geometry=lockedPrintGeometry(audit.residuals);
    const geometryPassed=receipt.status==='passed'&&receipt.hidden&&receipt.printed&&receipt.processReleased&&
        receipt.draftSha256===audit.draftSha256&&receipt.pdfSha256===createHash('sha256').update(print).digest('hex')&&
        audit.printedPages===audit.sourcePages&&receipt.pages===audit.printedPages&&audit.header.passed&&geometry.every(row=>row.passed);
    const passed=geometryPassed&&checked.every(row=>row.bodyLines?.status==='excluded'||within(row.bodyLines?.top)&&
            (row.status==='reflow'||row.status==='same'&&within(row.bodyLines?.bottom)));
    await json('validation-hancom.json',{...audit,rows:checked,geometry,geometryPassed,passed});
    candidatePrintAudit={sourceSha256:audit.sourceSha256,draftSha256:audit.draftSha256,
        printSha256:receipt.pdfSha256,printedPages:audit.printedPages,header:audit.header,geometryPassed,passed};
    return candidatePrintAudit;
}

async function printWithHancom(input, label) {
    if (process.platform !== 'win32') throw Error('The installed Hancom 2020 is required for --hancom');
    const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const configPath = process.env.HWPX_HANCOM_CONFIG || fileURLToPath(new URL('../config/hancom-adapter.json', import.meta.url));
    const script = fileURLToPath(new URL('../adapters/windows/hancom-com.ps1', import.meta.url));
    const output = join(out, label + '.pdf');
    await new Promise((resolve, reject) => {
        const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-File', script,
            '-InputPath', input, '-PdfPath', output, '-ReceiptPath', join(out,label+'-receipt.json'), '-ConfigPath', configPath],
            {windowsHide: true, stdio: ['ignore', 'inherit', 'inherit']});
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(Error(`Hancom 2020 output failed (${code})`)));
    });
    return new Uint8Array(await readFile(output));
}

async function writePrintAudit(bytes, review, print) {
    const {anchors}=await printBodyAnchors(print,review);
    const audit = await compareStyleFitPrint(pdf, bytes, review.scorecard, print, {
        review,
        printedAlignment: rows => classifyPrintedBoundaries(rows,anchors,'printedPage','한글 2020',review.harnessOptions.flow)});
    await json('hancom.json', audit);
    await writeFile(join(out, 'hancom.md'), `# 한글 2020 인쇄 대조\n\n원본 ${audit.sourcePages}쪽, RHWP ${audit.draftPages}쪽, 한글 인쇄 ${audit.printedPages}쪽.\n\n` +
        residualTable(audit.firstPage, '첫 쪽') + '\n' + residualTable(audit.residuals, '장 전체 중앙값'));
}

function residualTable(rows, title) {
    const display = value => value == null ? '—' : String(value).replaceAll('|', '\\|');
    return `## ${title}\n\n| 역할·특징 | 원본 | 작성본 | 잔차 | 표본 수 원본/작성본 |\n|---|---:|---:|---:|---:|\n` +
        rows.map(row => `| ${row.key} | ${display(row.source)} | ${display(row.draft)} | ${display(row.residual)} | ${row.sourceSamples}/${row.draftSamples} |`).join('\n') + '\n';
}
