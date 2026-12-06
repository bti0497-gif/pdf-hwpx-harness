import {ENGINE_CONTRACT_VERSION,ReportEngineError,engineBytes,engineHash,engineJson,engineClone,engineProject,engineCheckCancelled,requireEngine} from './engineContract.js';
import {createEngineRecovery,readEngineRecovery} from './engineRecovery.js';
import {inventorySnapshot} from './harnessSnapshot.js';
import {nativeInventory,pdfInventory,verifyInventory} from './harnessInventory.js';
import {engineFailure} from './engineFailure.js';

import versions from './reconstructionVersions.json' with {type:'json'};
const defaults={
    async analyzePdf(bytes,filename,projectId,options){return (await import('./pdfAnalysis.js')).analyzePdfReport(bytes,filename,projectId,options);},
    async extractPictures(bytes,analysis,pages,options){
        if(!analysis.pages.filter(p=>pages.includes(p.number)).some(p=>p.images?.length))return {};
        requireEngine(typeof document!=='undefined','ADAPTER_REQUIRED','A local image extraction adapter is required outside the browser.');
        return (await import('./pdfOcr.js')).cropPdfPictures(bytes,analysis,pages,{...options,includeTextImages:true});
    }
};
const bundleSchema='hwpx-harness-engine-analysis/1';
// Real129-page PDF geometry exceeds32MB; keep a separate bounded analysis limit.
export const ENGINE_ANALYSIS_LIMIT=192*1024*1024;
const fingerprint=async bundle=>engineHash(new TextEncoder().encode(engineJson({...bundle,fingerprint:undefined},ENGINE_ANALYSIS_LIMIT)));

// Adapter functions must run locally. No API key, cloud, Electron, DOM or
// IndexedDB dependency is required to import or use the native/sidecar boundary.
export function createReportEngine(adapters={}){
    const local={...defaults,...adapters};
    const restoreBinding=Symbol('restore source binding');
    async function run(operation,options,action){
        try{
            engineCheckCancelled(options?.signal);
            const progress=event=>{engineCheckCancelled(options?.signal);options?.onProgress?.({operation,...event});};
            progress({stage:'start'});const value=await action(progress);engineCheckCancelled(options?.signal);progress({stage:'complete'});engineCheckCancelled(options?.signal);
            return {ok:true,operation,contractVersion:ENGINE_CONTRACT_VERSION,value,reportReady:false};
        }catch(error){return {ok:false,operation,contractVersion:ENGINE_CONTRACT_VERSION,error:engineFailure(error,{cancelled:!!options?.signal?.aborted}),reportReady:false};}
    }
    async function bind(input,progress){
        const bytes=engineBytes(input.bytes),submitted=input.bundle;
        engineProject(input.projectId);
        requireEngine(submitted&&[Object.prototype,null].includes(Object.getPrototypeOf(submitted)),
            'INVALID_STATE','Analysis must be a JSON object.');
        const expected=submitted.fingerprint;
        const mismatch='Analysis, project, or exact source version differs.';
        requireEngine(typeof expected==='string'&&/^[a-f0-9]{64}$/u.test(expected),'BINDING_MISMATCH',mismatch);
        // Use one validated canonical snapshot for both the immutable analysis and its hash.
        const fingerprintFieldLength=',"fingerprint":""'.length+expected.length;
        const canonical=engineJson({...submitted,fingerprint:undefined},ENGINE_ANALYSIS_LIMIT-fingerprintFieldLength);
        const bundle=JSON.parse(canonical);
        bundle.fingerprint=expected;
        requireEngine(bundle.schema===bundleSchema&&bundle.projectId===input.projectId&&bundle.material?.sha256===await engineHash(bytes)&&
            expected===await engineHash(new TextEncoder().encode(canonical)),'BINDING_MISMATCH',mismatch);
        progress({stage:'source-bound',sourceSha256:bundle.material.sha256});return {bytes,bundle};
    }
    async function context(input,bundle){
        const value={...engineClone(input.context||{}),material:bundle.material,analysis:bundle.analysis,projectId:bundle.projectId};
        requireEngine(Array.isArray(value.materials||[]),'INVALID_INPUT','Evidence metadata must be an array.');
        const provided=input.evidenceFiles||[];requireEngine(Array.isArray(provided),'INVALID_INPUT','Evidence files must be an array.');
        const ids=new Set();
        for(const material of value.materials||[]){
            requireEngine(typeof material.id==='string'&&!ids.has(material.id),'BINDING_MISMATCH','Evidence identities are duplicated or invalid.');ids.add(material.id);
            const matches=provided.filter(f=>f.id===material.id);
            requireEngine(matches.length===1&&await engineHash(engineBytes(matches[0].bytes))===material.sha256,'BINDING_MISMATCH','Every evidence material requires its exact local file bytes.');
        }
        return value;
    }
    return Object.freeze({
        contractVersion:ENGINE_CONTRACT_VERSION,
        analyze(input,options={}){return run('analyze',options,async progress=>{
            const bytes=engineBytes(input.bytes),projectId=engineProject(input.projectId),sha256=await engineHash(bytes),filename=String(input.filename||'source').slice(0,1000),isPdf=new TextDecoder().decode(bytes.subarray(0,5))==='%PDF-';
            const {buildWorkflowAnalysis}=await import('./workflowAnalysis.js');
            let pdf,document,profile,restoration,provenance,format;
            if(isPdf){format='pdf';pdf=await local.analyzePdf(bytes,filename,projectId,{...options,onProgress:event=>progress({stage:'pdf-analysis',...event})});
                requireEngine(pdf.source?.sha256===sha256&&pdf.projectId===projectId,'BINDING_MISMATCH','PDF adapter returned a different source or project.');
            }else{
                document=await (await import('./sourceParser.js')).analyzeReport(bytes,filename);format=document.format;
                if(format==='hwpx'){
                    profile=await (await import('./referenceAnalyzer.js')).analyzeReferenceSource(bytes,filename);
                    restoration=(await import('./restoration.js')).inspectRestoration(bytes,sha256);
                    provenance=(await import('./pdfProvenance.js')).inspectPdfProvenance(bytes);
                }
            }
            const material={id:`reference-${sha256}`,sha256,filename,format,size:bytes.length,role:'reference'};
            const analysis=buildWorkflowAnalysis({material,projectId,pdf,document,profile,restoration,provenance});
            const inventory=format==='pdf'?pdfInventory(pdf):format==='hwpx'?await nativeInventory(bytes):null;
            const verification=format==='hwpx'?await verifyInventory(inventory,bytes,{checkLineLayout:local.checkLineLayout,signal:options.signal}):undefined;
            const evidence=pdf?{pages:inventory.pageEvidence,decorations:inventory.decorations,issues:inventory.issues}:undefined;
            const bundle=engineClone({inventory:inventory&&inventorySnapshot(inventory,verification),inventoryEvidence:evidence,verification,schema:bundleSchema,analysisVersion:versions.analysis,projectId,material,analysis,pdf,document,profile,restoration,provenance},ENGINE_ANALYSIS_LIMIT);bundle.fingerprint=await fingerprint(bundle);
            return bundle;
        });},
        pairReference(input,options={}){return run('pair-reference',options,async progress=>{
            const {bundle:pdfBundle}=await bind({...input.pdf,projectId:input.projectId},progress),{bundle:nativeBundle}=await bind({...input.reference,projectId:input.projectId},progress);
            requireEngine(pdfBundle.material.format==='pdf'&&nativeBundle.material.format==='hwpx','UNSUPPORTED_FORMAT','Pair learning requires PDF and original HWPX inputs.');
            const {learnPairedReference,applyPairedReference}=await import('./pairedReferenceLearning.js');
            let pdf=pdfBundle.pdf;
            if(input.textReview)pdf=(await import('./pairedTextReview.js')).applyPairedTextReview(pdf,nativeBundle.document,nativeBundle.profile,nativeBundle.material,engineClone(input.textReview));
            pdf=applyPairedReference(pdf,learnPairedReference(pdf,nativeBundle.document,nativeBundle.profile,nativeBundle.material));
            const {buildWorkflowAnalysis}=await import('./workflowAnalysis.js'),bundle={...pdfBundle,pdf,analysis:buildWorkflowAnalysis({material:pdfBundle.material,projectId:input.projectId,pdf})};
            bundle.fingerprint=await fingerprint(bundle);return bundle;
        });},
        // A fit scores several drafts against one request-owned input. Bind
        // the immutable source once, then use it for each candidate in that run.
        restoreSequence(input){
            const binding={...input};
            let verified;
            const bindOnce=()=>verified??=bind(binding,()=>{}).then(result=>{
                function freeze(value){
                    if(value&&typeof value==='object'){
                        for(const child of Object.values(value))freeze(child);
                        Object.freeze(value);
                    }
                }
                freeze(result.bundle);
                return result;
            });
            const restore=(candidate,options={})=>this.restore(candidate,{...options,[restoreBinding]:async progress=>{
                const bound=await bindOnce();
                requireEngine(binding.bytes===candidate.bytes&&binding.bundle===candidate.bundle&&bound.bundle.projectId===candidate.projectId&&
                    binding.chapterId===candidate.chapterId&&binding.partId===candidate.partId,
                    'BINDING_MISMATCH','Restore trial left the bound project, source or chapter.');
                progress({stage:'source-bound',sourceSha256:bound.bundle.material.sha256});
                return bound;
            }});
            restore.validate=async()=>{await bindOnce();};
            return restore;
        },
        restore(input,options={}){return run('restore',options,async progress=>{
            const {bytes,bundle}=await (options[restoreBinding]?.(progress)??bind(input,progress));
            requireEngine(bundle.material.format==='pdf','UNSUPPORTED_FORMAT','Faithful PDF restoration requires a PDF analysis; existing HWPX stays an immutable source.');
            const {isRestorablePdfAnalysisVersion}=await import('./pdfStructure.js');
            requireEngine(bundle.analysisVersion===bundle.pdf?.parserVersion && isRestorablePdfAnalysisVersion(bundle.analysisVersion),
                'REANALYSIS_REQUIRED','PDF analysis version changed.');
            const {chapterConversionScope,chapterConversionPlan}=await import('./chapterConversion.js');
            const source={material:bundle.material,analysis:bundle.analysis,pdf:bundle.pdf,
                projectId:bundle.projectId,chapterId:input.chapterId,partId:input.partId,sourcePages:input.sourcePages};
            const scope=chapterConversionScope(source);
            const pages=input.sourcePages??scope.sourcePages;
            requireEngine(Array.isArray(pages)&&pages.length>0&&pages.every((page,i)=>scope.sourcePages.includes(page)&&(i===0||page>pages[i-1])),
                'INVALID_PAGE','Selected pages must be ordered and within the analyzed chapter.');
            const sourceCache=options.fitSourceCache;
            const sourceKey=sourceCache&&engineJson([bundle.fingerprint,pages,input.recoverRasterText===true,input.settings||{}]);
            async function loadSource(kind,load){
                if(!sourceCache)return load();
                const key=kind+':'+sourceKey;
                if(sourceCache.has(key))return sourceCache.get(key);
                const value=await load();engineCheckCancelled(options.signal);
                sourceCache.set(key,value);
                return value;
            }
            let restoration;
            if(input.recoverRasterText===true){
                requireEngine(typeof local.recoverRasterText==='function','OCR_UNAVAILABLE','Windows Korean OCR is unavailable.');
                restoration=await loadSource('ocr',()=>local.recoverRasterText(bytes,bundle.pdf,pages,{...options,
                    calibrateRasterInk:input.settings?.calibrateRasterInk===true,
                    onProgress:event=>progress({...event,stage:'recognize-raster-text'})}));
            }
            const plan=chapterConversionPlan({...source,pdf:restoration?.pdf??bundle.pdf},engineClone(input.settings||{}));
            plan.rasterOcr=restoration?.evidence;
            const chartsByPage=Object.fromEntries(plan.pageDecorations.map(p=>[p.sourcePage,p.charts]));
            const inventory=pdfInventory(bundle.pdf,pages,restoration?.pdf??bundle.pdf,restoration?.evidence,chartsByPage);
            const originalInventory=restoration?pdfInventory(bundle.pdf,pages,bundle.pdf,undefined,chartsByPage):inventory;
            const {bindSourceCaptionOwners,repairCaptionOwner}=await import('./harnessCaptionRepair.js');
            bindSourceCaptionOwners(inventory.items);
            plan.readingOrigins=inventory.items.filter(i=>i.readingOrigin).map(i=>({id:i.id,page:i.source.page,bbox:i.source.bbox,text:i.text||undefined,...i.readingOrigin}));
            const spec=engineClone(input.spec||{});
            if(spec.styleFitProfile)(await import('./styleFitProfile.js')).validateStyleFitProfile(spec.styleFitProfile);
            async function writeCandidate(){
                const {extractPdfEmbeddedFonts,verifyPdfEmbeddedFonts}=await import('./pdfEmbeddedFonts.js');
                const fonts=await loadSource('fonts',()=>extractPdfEmbeddedFonts(bytes,bundle.pdf,pages,options));engineCheckCancelled(options.signal);
                progress({stage:'extract-pictures'});const pictures=await loadSource('pictures',()=>local.extractPictures(bytes,bundle.pdf,pages,{...options,
                    excludeImageIds:restoration?.excludeImageIds,fitFigureBudget:!!restoration,includeChartRegions:true,chartsByPage,
                    onProgress:event=>progress({stage:'extract-pictures',...event})}));
                await verifyPdfEmbeddedFonts(plan,fonts);engineCheckCancelled(options.signal);progress({stage:'package-hwpx'});
                const installedFamilies=await loadSource('installed-fonts',()=>local.installedFontFamilies?.());
                const numberingAudit=!options.geometryProbe&&!options.inventoryProbe;
                return (await import('./pdfHwpxWriter.js')).writePdfHwpx(plan,{spec,pictures,fonts,installedFamilies,numberingAudit});
            }
            const candidate=options.prepareTextTrial
                ? await options.prepareTextTrial({inventory,pages})
                : await writeCandidate();
            if(spec.styleFitProfile)requireEngine(candidate.review.styleFitApplied?.schema==='style-fit/1',
                'STYLE_FIT_NOT_APPLIED','The writer did not report the applied role styles.');
            if(spec.styleFitProfile&&options.inspectFitCandidate)requireEngine(await options.inspectFitCandidate(candidate),
                'STYLE_FIT_RESIDUAL','The measured style change did not improve the targeted residuals.');
            const repairs=input.captionRepairs??[];
            requireEngine(Array.isArray(repairs)&&repairs.length<=32&&new Set(repairs).size===repairs.length&&repairs.every(id=>typeof id==='string'),
                'INVALID_INPUT','Caption repair targets must be unique source inventory IDs.');
            for(const target of repairs){
                engineCheckCancelled(options.signal);
                candidate.bytes=await repairCaptionOwner(candidate.bytes,inventory,target);
            }
            // A geometry probe is internal to the fit loop. It cannot publish a
            // revision or act as a substitute for the content scorecard.
            if(options.geometryProbe)return candidate;
            if(options.inventoryProbe){
                candidate.review.harness=await verifyInventory(inventory,candidate.bytes,{signal:options.signal});
                candidate.review.inventory=inventorySnapshot(inventory,candidate.review.harness);
                return candidate;
            }
            progress({stage:'verify-content'});
            let direct,scanFailure;
            const {boundFigureOperators}=await import('./harnessDirect.js');
            try{direct=await loadSource('direct',()=>local.scanPdfDirect?.(bytes,pages,{...options,figureOperators:boundFigureOperators(inventory.items)}));}
            catch(error){engineCheckCancelled(options.signal);scanFailure=String(error.message);}
            candidate.review.harness=await verifyInventory(inventory,candidate.bytes,{direct,originalInventory,pdfBytes:bytes,printedPdfBytes:input.printedPdfBytes,checkVisual:local.checkVisual?(args=>local.checkVisual({
                ...args,witnessCache:options.witnessCache,pageCache:options.pageCache,sourcePixels:options.sourcePixels,textRepairReuse:options.textRepairReuse,
                preliminaryBaseline:options.preliminaryBaseline,visualAuditCache:options.visualAuditCache,onProgress:event=>progress(event)
            })):undefined,checkLineLayout:local.checkLineLayout,pixelHash:local.hwpxPixelHash,signal:options.signal});
            if(scanFailure)candidate.review.harness.issues.push({code:'pdfScanError',message:scanFailure});
            candidate.review.inventory=inventorySnapshot(inventory,candidate.review.harness);
            const {scoreReproduction,compare}=await import('./reproductionScorecard.js');
            candidate.review.scorecard=await scoreReproduction({pdfBytes:bytes,pages,draftBytes:candidate.bytes,
                inventory:candidate.review.inventory,harness:candidate.review.harness});
            if(input.previousScore)candidate.review.scoreComparison=compare(input.previousScore,candidate.review.scorecard);
            candidate.review.harnessOptions={ocr:input.recoverRasterText===true,flow:input.spec?.flowBodyPages!==false,
                headings:spec.headingPagination??'paragraph',lineSpacingPercent:spec.lineSpacingPercent??null,captionRepairs:repairs,
                ...(spec.styleFitProfile ? {styleFitProfile:spec.styleFitProfile} : {})};
            return candidate;
        });},
        inspectPdfLayout(input,options={}){return run('inspect-pdf-layout',options,async progress=>{
            const {bundle}=await bind(input,progress);
            requireEngine(bundle.material.format==='pdf','UNSUPPORTED_FORMAT','PDF layout inspection requires a PDF source.');
            const {chapterConversionScope}=await import('./chapterConversion.js');
            const {pdfAuthoringPlan,PDF_HWPX_WRITER_VERSION}=await import('./pdfHwpxWriter.js');
            const scope=chapterConversionScope({material:bundle.material,analysis:bundle.analysis,pdf:bundle.pdf,
                projectId:input.projectId,chapterId:input.chapterId,partId:input.partId});
            requireEngine(Number.isInteger(input.page)&&scope.sourcePages.includes(input.page),'INVALID_PAGE','The page must belong to the selected report part.');
            const page=bundle.pdf.pages.find(item=>item.number===input.page);
            const plan=pdfAuthoringPlan(bundle.pdf,{pages:[page.number]},input.projectId,'reference');
            const figureBands=plan.blocks.filter(block=>block.table?.figureGrid).map(({source,table})=>({
                bbox:source.bbox,columns:table.columns,pictureFrame:table.pictureFrame,pairs:source.figures
            }));
            const matched=new Set(figureBands.flatMap(band=>band.pairs.map(pair=>pair.imageId)));
            const figures=page.images.filter(image=>image.kind==='figure');
            return {schema:'hwpx-harness-pdf-layout-evidence/1',sourceSha256:bundle.material.sha256,writerVersion:PDF_HWPX_WRITER_VERSION,
                page:page.number,widthPt:page.widthPt,heightPt:page.heightPt,figureBands,
                possibleTitles:page.lines.slice(0,200).map((line,index)=>({index,bbox:line.bbox,text:line.text.slice(0,180)})),
                unmatchedFigures:figures.filter(image=>!matched.has(image.id)).slice(0,100).map(({id,bbox})=>({id,bbox})),
                truncated:page.lines.length>200||figures.length-matched.size>100,reportReady:false};
        });},
        prepareDraft(input,options={}){return run('prepare-draft',options,async progress=>{
            const {bundle}=await bind(input,progress);
            return (await import('./draftPreparation.js')).buildDraftPreparation(await context(input,bundle));
        });},
        writeDraft(input,options={}){return run('write-draft',options,async progress=>{
            const {bytes,bundle}=await bind(input,progress);return (await import('./draftWriter.js')).writePreparedDraft(bytes,await context(input,bundle));
        });},
        exportCollection(input,options={}){return run('export-collection',options,async progress=>{
            const {bytes,bundle}=await bind(input,progress);return (await import('./draftCollection.js')).exportDraftCollection(bytes,await context(input,bundle));
        });},
        importCollection(input,options={}){return run('import-collection',options,async progress=>{
            const {bytes,bundle}=await bind(input,progress),filled=engineBytes(input.filledBytes);return (await import('./draftCollection.js')).importDraftCollection(bytes,filled,input.filename||'returned.hwpx',await context(input,bundle));
        });},
        exportArtifact(input,options={}){return run('export',options,async()=>{
            const bytes=engineBytes(input.bytes),sha256=await engineHash(bytes);engineProject(input.projectId);
            requireEngine(!input.expectedSha256||input.expectedSha256===sha256,'BINDING_MISMATCH','Export file version differs.');
            const filename=[...String(input.filename||'candidate.hwpx')].map(c=>c.charCodeAt(0)<32||/[<>:"/\\|?*]/.test(c)?' ':c).join('').slice(0,180);
            return {bytes,sha256,size:bytes.length,filename,projectId:input.projectId,reportReady:false};
        });},
        createRecovery(input,options={}){return run('create-recovery',options,()=>createEngineRecovery(input));},
        recover(input,options={}){return run('recover',options,()=>readEngineRecovery(input.bytes,{projectId:input.projectId,expectedSha256:input.expectedSha256}));}
    });
}
export {ReportEngineError,ENGINE_CONTRACT_VERSION};
