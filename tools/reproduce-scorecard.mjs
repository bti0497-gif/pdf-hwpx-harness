import {parseArgs} from 'node:util';
import {basename, join, resolve} from 'node:path';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {DOMMatrix, Path2D, ImageData} from '@napi-rs/canvas';
import {createReportEngine} from '../src/engine/engineFacade.js';
import {scanPdfDirect, hwpxPixelHash} from '../src/worker/node-harness-pdf.mjs';
import {checkVisualReview} from '../src/worker/node-visual-review.mjs';
import {checkLineLayout} from '../src/worker/node-line-layout.mjs';
import {extractNodePdfPictures} from '../src/worker/node-pictures.mjs';
import {installedFontFamilies} from '../src/worker/node-installed-fonts.mjs';

Object.assign(globalThis, {DOMMatrix, Path2D, ImageData});
const {values: args} = parseArgs({options: {
    pdf: {type: 'string'}, pages: {type: 'string'}, out: {type: 'string'},
    truth: {type: 'string'}, 'truth-sections': {type: 'string'}, previous: {type: 'string'},
    'hancom-result': {type: 'string'},
    pagination: {type: 'string', default: 'flow'}, ocr: {type: 'boolean'},
    headings: {type: 'string', default: 'hybrid'}, 'line-spacing': {type: 'string'},
    'score-only': {type: 'boolean'}, 'recheck-figures': {type: 'boolean'},
    'region-baseline': {type: 'string'}, 'region-transcription': {type: 'string'}, 'visual-cache-pages': {type: 'string'},
    fit: {type: 'boolean'}, 'legacy-fit':{type:'boolean'}, 'project-style-profile':{type:'string'},
    'profile-control':{type:'string'}, 'trial-style-profile':{type:'string'}, 'trial-page-start-spacing':{type:'boolean'},
    'production-fit':{type:'boolean'}, 'ocr-ink-size': {type: 'boolean'}, 'visual-cache':{type:'string'}, 'verified-fit':{type:'string'}
}});
const range = /^(\d+)-(\d+)$/.exec(args.pages ?? '');
if (!args.pdf || !args.out || !range || !['flow', 'source-breaks'].includes(args.pagination) ||
    args.fit && args['score-only'] || args['ocr-ink-size'] && !args.ocr)
    throw Error('Usage: node tools/reproduce-scorecard.mjs --pdf <copy.pdf> --pages <first-last> --out artifacts/<run> [--truth <copy.hwpx> --truth-sections <comma-separated indices>] [--previous <scorecard.json>] [--hancom-result <result.json>] [--ocr [--ocr-ink-size]] [--fit] [--pagination flow|source-breaks] [--headings paragraph|hybrid|measured] [--line-spacing 50..400] [--score-only --recheck-figures] [--region-baseline <stage2.json> --region-transcription <stage2.json>]');
const first = Number(range[1]), last = Number(range[2]);
const lineSpacingPercent = args['line-spacing'] === undefined ? undefined : Number(args['line-spacing']);
if (!['paragraph', 'hybrid', 'measured'].includes(args.headings) ||
    (lineSpacingPercent !== undefined && (!Number.isInteger(lineSpacingPercent) || lineSpacingPercent < 50 || lineSpacingPercent > 400)))
    throw Error('Use --headings paragraph|hybrid|measured and --line-spacing 50..400');
if (first < 1 || last < first || last > 1000 || last - first >= 300) throw Error('Invalid PDF page range');
const cachePages = args['visual-cache-pages'] === undefined ? undefined : Number(args['visual-cache-pages']);
if (cachePages !== undefined && (!Number.isInteger(cachePages) || cachePages < 1 || cachePages > 32)) throw Error('Use a visual cache page limit of 1..32');
const pages = Array.from({length: last - first + 1}, (_, i) => first + i);
const out = resolve(args.out), root = resolve('artifacts');
if (!out.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))) throw Error('Output must be below artifacts');
const visualCacheRoot=args['visual-cache']&&resolve(args['visual-cache']);
if(visualCacheRoot&&!visualCacheRoot.startsWith(root+(process.platform==='win32'?'\\':'/')))
    throw Error('The raster cache must be below artifacts.');
await mkdir(out, {recursive: true});
const pdfBytes = new Uint8Array(await readFile(args.pdf));
const draftFile = join(out, 'candidate.hwpx'), evidenceFile = join(out, 'stage2.json');
let review, draftBytes;
if (args['score-only']) {
    review = JSON.parse(await readFile(evidenceFile, 'utf8'));
    draftBytes = await readFile(draftFile);
} else {
    const started = performance.now();
    const engine = createReportEngine({scanPdfDirect, hwpxPixelHash, checkVisual: input => checkVisualReview({...input,
        renderCache: cachePages === undefined ? undefined : {pages: cachePages}}), checkLineLayout,
        extractPictures: extractNodePdfPictures, installedFontFamilies,
        recoverRasterText: async (...input) => (await import('../src/worker/node-raster-ocr.mjs')).recoverNodePdfRasterText(...input)});
    const projectId = 'project:completion-scorecard';
    let lastStage, lastCount = -100;
    const progress = {onProgress(event) {
        if (event.stage !== lastStage) process.stderr.write(event.stage + '\n');
        if (event.stage === 'visual-compare' && Number.isInteger(event.current) &&
            (event.current >= lastCount + 100 || event.current === event.total)) {
            process.stderr.write(`visual-compare ${event.current}/${event.total}\n`);
            lastCount = event.current;
        }
        lastStage = event.stage;
    }};
    function unwrap(result) {
        if (!result.ok) throw Error(JSON.stringify(result.error));
        return result.value;
    }
    const bundle = unwrap(await engine.analyze({bytes: pdfBytes, filename: basename(args.pdf), projectId}, progress));
    const chapter = bundle.analysis.chapters.find(chapter => pages.every(page => chapter.pages.includes(page)));
    if (!chapter) throw Error('Selected pages cross analyzed chapter boundaries: ' +
        JSON.stringify(bundle.analysis.chapters.map(({id, pages}) => ({id, first: pages[0], last: pages.at(-1)}))));
    const input={bytes: pdfBytes, bundle, projectId, chapterId: chapter.id, sourcePages: pages,
        recoverRasterText: args.ocr === true, settings:{calibrateRasterInk:args['ocr-ink-size']===true},
        spec: {flowBodyPages: args.pagination === 'flow', headingPagination: args.headings,
            ...(lineSpacingPercent !== undefined ? {lineSpacingPercent} : {})}};
    let priorVerifiedScore;
    if(args['verified-fit']){
        const prior=resolve(args['verified-fit']);
        if(!prior.startsWith(root+(process.platform==='win32'?'\\':'/'))||!args.fit)
            throw Error('Use a saved fit below artifacts.');
        const {createHash}=await import('node:crypto'), digest=bytes=>createHash('sha256').update(bytes).digest('hex');
        const proof=JSON.parse(await readFile(join(prior,'stage2.json'),'utf8'));
        const scope=proof.harnessOptions;
        if(proof.scorecard.sourceSha256!==digest(pdfBytes)||
            proof.scorecard.draftSha256!==digest(await readFile(join(prior,'candidate.hwpx')))||
            scope.ocr!==input.recoverRasterText||scope.flow!==input.spec.flowBodyPages||
            scope.headings!==input.spec.headingPagination||scope.lineSpacingPercent!==(lineSpacingPercent??null))
            throw Error('Saved fit proof differs from the requested reproduction.');
        priorVerifiedScore=proof.scorecard;
    }
    if(args['trial-style-profile']){
        const path=resolve(args['trial-style-profile']);
        const prefix=root+(process.platform==='win32'?'\\':'/');
        if(!path.startsWith(prefix)||args.fit||args['profile-control'])throw Error('Use a local profile for one diagnostic candidate.');
        const {validateStyleFitProfile}=await import('../src/engine/styleFitProfile.js');
        input.spec.styleFitProfile=validateStyleFitProfile(JSON.parse(await readFile(path,'utf8')));
    }
    if(args['trial-page-start-spacing']){
        if(args.fit||args['profile-control'])throw Error('Use a single diagnostic candidate for page-start spacing.');
        input.spec.styleFitProfile={schema:'style-fit/1',...input.spec.styleFitProfile,pageStartClearance:true};
    }
    const fit=args.fit&&(await import('../src/worker/node-style-fit.mjs')).restoreWithStyleFit;
    const projectStyleProfile=args['project-style-profile']?JSON.parse(await readFile(args['project-style-profile'],'utf8')):null;
    let candidate;
    if(args['profile-control']){
        const {createHash}=await import('node:crypto');
        const {checkedProjectStyleProfile,judgeProjectStyleTrial}=await import(
            '../src/engine/projectStyleTrial.js');
        const {PDF_HWPX_WRITER_VERSION}=await import('../src/engine/pdfHwpxWriter.js');
        const saved=checkedProjectStyleProfile(projectStyleProfile,PDF_HWPX_WRITER_VERSION);
        const control=resolve(args['profile-control']);
        if(fit||!saved||!control.startsWith(root+(process.platform==='win32'?'\\':'/')))throw Error('Use a matching profile and a local control.');
        const [controlDraft,controlReview,controlTiming]=await Promise.all([
            readFile(join(control,'candidate.hwpx')),
            readFile(join(control,'stage2.json'),'utf8').then(JSON.parse),
            readFile(join(control,'timing.json'),'utf8').then(JSON.parse)]);
        const basis=controlReview.scorecard, controls=controlReview.harnessOptions;
        const fp=bytes=>createHash('sha256').update(bytes).digest('hex');
        if(basis.sourceSha256!==fp(pdfBytes)||basis.draftSha256!==fp(controlDraft)||basis.pages.join()!==pages.join()||
            controlReview.engineVersion!==saved.writerVersion||controls.ocr!==input.recoverRasterText||
            controls.flow!==input.spec.flowBodyPages||controls.headings!==input.spec.headingPagination||
            controls.styleFitProfile||controls.lineSpacingPercent!=null)throw Error('Profile control does not match the default revision.');
        const trialStarted=performance.now();
        candidate=unwrap(await engine.restore({...input,spec:{...input.spec,styleFitProfile:saved.profile}},progress));
        const trial=candidate.review.scorecard;
        const audit={profile:saved,controlSha256:basis.draftSha256,trialSha256:trial.draftSha256,
            defaultScore:basis.total,trialScore:trial.total,defaultMs:controlTiming.restoreMs,
            defaultPages:basis.metrics.pagination?.pageCount,trialPages:trial.metrics.pagination?.pageCount,
            trialMs:Math.round(performance.now()-trialStarted),...judgeProjectStyleTrial(basis,trial,pages.length)};
        await writeFile(join(out,'profile-trial.json'),JSON.stringify(audit,null,2));
    }else candidate=unwrap(await (fit?fit(engine,input,{...progress,legacyFit:args['legacy-fit']===true,projectStyleProfile,
        diagnosticStages:!args['production-fit'],visualCacheRoot,priorVerifiedScore,
        onFitError(error){process.stderr.write(`style-fit error: ${error.stack}\n`);},
        async captureValidationDraft(draft,receipt){
            const validation=join(out,'validation');
            await mkdir(validation,{recursive:true});
            await writeFile(join(validation,'candidate.hwpx'),draft.bytes);
            await writeFile(join(validation,'stage2.json'),JSON.stringify(draft.review));
            await writeFile(join(validation,'fit.json'),JSON.stringify(receipt,null,2));
        }}):engine.restore(input,progress)));
    ({review, bytes: draftBytes} = candidate);
    await writeFile(draftFile, draftBytes);
    await writeFile(evidenceFile, JSON.stringify(review));
    await writeFile(join(out, 'timing.json'), JSON.stringify({totalMs: Math.round(performance.now() - started),
        ...candidate.timing,
        visual: review.harness?.visual?.map(item => ({renderer: item.renderer, ...item.timing})) ?? []}, null, 2));
    if(candidate.fitted){
        const fitDir=join(out,'fit'),best=candidate.fitted;
        await mkdir(fitDir,{recursive:true});
        await writeFile(join(fitDir,'fit.json'),JSON.stringify(best.review.styleFitRun,null,2));
        await writeFile(join(fitDir,'candidate.hwpx'),best.bytes??draftBytes);
        const fitReview=best.bytes?best.review:{...review,styleFitRun:best.review.styleFitRun};
        await writeFile(join(fitDir,'stage2.json'),JSON.stringify(fitReview));
        const {writeCompletionScorecard}=await import('./scorecard-report.mjs');
        await writeCompletionScorecard({out:fitDir,pages,pdfBytes,draftBytes:best.bytes??draftBytes,review:fitReview,args});
    }
}

const {writeCompletionScorecard} = await import('./scorecard-report.mjs');
if(args['region-baseline']||args['region-transcription']){
    if(!args['region-baseline']||!args['region-transcription'])throw Error('Supply both --region-baseline and --region-transcription');
    const {rescoreRegionText}=await import('./rescore-region-text.mjs');
    const json=async file=>JSON.parse(await readFile(file,'utf8'));
    const audit=await rescoreRegionText(pdfBytes,draftBytes,pages,review,await json(args['region-baseline']),await json(args['region-transcription']));
    await writeFile(join(out,'region-text-recheck.json'),JSON.stringify(audit,null,2));
}
if(args['recheck-figures']){
    const {recheckScorecardFigures}=await import('./recheck-scorecard-figures.mjs');
    const figures=await recheckScorecardFigures(pdfBytes,draftBytes,review);
    await writeFile(join(out,'figure-recheck.json'),JSON.stringify(figures,null,2));
}
await writeCompletionScorecard({out, pages, pdfBytes, draftBytes, review, args});
