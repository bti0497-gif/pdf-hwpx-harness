const {test} = require('node:test');
const assert = require('node:assert/strict');

test('a previously verified fit replaces a second final comparison only on exact reproduction or improvement',async()=>{
    const {compareVerifiedFit}=await import('../../src/engine/styleFitLocked.js');
    const prior={schema:'hwpx-harness-reproduction-scorecard/1',sourceSha256:'source',draftSha256:'kept',pages:[101,102],
        pictureAudit:'picture',textAudit:'text',total:88,critical:{missingCharacters:0},preservation:{status:'passed'},
        metrics:{pagination:{pageCount:2,quality:1},position:{quality:.6}}};
    assert.equal(compareVerifiedFit(prior,{...prior},2).verdict,'same');
    assert.equal(compareVerifiedFit(prior,{...prior,draftSha256:'other'},2),null);
    assert.equal(compareVerifiedFit(prior,{...prior,draftSha256:'improved',total:89,
        metrics:{...prior.metrics,position:{quality:.65}}},2).verdict,'better');
    assert.equal(compareVerifiedFit(prior,{...prior,critical:{missingCharacters:1}},2),null);
    assert.equal(compareVerifiedFit(prior,{...prior,pages:[102,103]},2),null);
});

test('an otherwise aligned Hancom print cannot confirm the locked geometry with a moved or unmeasured footer', async () => {
    const {lockedPrintGeometry}=await import('../../src/engine/styleFitLocked.js');
    const checked=['page.width','page.height','page.headerRule','page.footerRule'].map(key=>({key,residual:.5}));
    assert.ok(lockedPrintGeometry(checked).every(row=>row.passed));
    assert.deepEqual(lockedPrintGeometry([...checked.slice(0,3),{key:'page.footerRule',residual:-16.30}]).at(-1),
        {key:'page.footerRule',residual:-16.30,passed:false});
    assert.deepEqual(lockedPrintGeometry(checked.slice(0,3)).at(-1),
        {key:'page.footerRule',residual:null,passed:false});
});

test('the header audit joins ribbon pieces and reports a single page that overhangs', async () => {
    const {measureStyleFit}=await import('../../src/engine/styleFitMeasurement.js');
    const {assessHeaderRight,headerRightRegresses,styleFitResiduals}=await import('../../src/engine/styleFitLoop.js');
    const {lockedPrintGeometry}=await import('../../src/engine/styleFitLocked.js');
    const page=(number,right)=>({page:number,printedNumber:number,width:595,height:842,tables:[],images:[],
        glyphs:[{text:'장',x:right-8,width:8,height:10,baseline:51},{text:'끝',x:580,width:8,height:10,baseline:92}],
        rules:[{at:59,start:70,end:409,sampled:true}],
        ribbonSegments:[{at:59,start:70,end:390},{at:59.25,start:390,end:525},{at:91,start:70,end:585}]});
    const source=measureStyleFit([page(1,521),page(2,521),page(3,521)]);
    const draft=measureStyleFit([page(1,521),page(2,538),page(3,521)]);
    assert.deepEqual(draft.pages[1].headerEdges,{textRight:538,bandRight:525,overflow:13});
    const before=assessHeaderRight(source,source),after=assessHeaderRight(source,draft);
    assert.equal(after.exceededPages,1);
    assert.equal(after.comparedPages,3);
    assert.equal(headerRightRegresses(before,after),true);
    assert.equal(headerRightRegresses(after,after),false);
    assert.equal(headerRightRegresses(before,assessHeaderRight(source,measureStyleFit([page(1,521)]))),true);
    const residuals=styleFitResiduals(source,draft);
    const worst=residuals.find(row=>row.key==='page.headerBandOverflow');
    assert.deepEqual([worst.source,worst.draft,worst.residual],[0,13,-13]);
    assert.equal(lockedPrintGeometry(residuals).at(-1).passed,false);
    assert.equal(lockedPrintGeometry([{...worst,draft:null,residual:null}]).at(-1).passed,false);
});

test('the print audit exposes the mandatory clearance from the scanned PDF',async()=>{
    const {PDFDocument}=require('pdf-lib');
    const {createHash}=require('node:crypto');
    const {compareStyleFitPrint}=await import('../../src/worker/node-style-fit.mjs');
    const {measureStyleFit}=await import('../../src/engine/styleFitMeasurement.js');
    const pdf=await PDFDocument.create();
    pdf.addPage([595,842]);
    const bytes=await pdf.save(),draft=Buffer.from('synthetic draft identifier');
    const hash=buffer=>createHash('sha256').update(buffer).digest('hex');
    const measurement=measureStyleFit([{page:1,printedNumber:1,width:595,height:842,glyphs:[],images:[],tables:[],rules:[]}]);
    const scored={sourceSha256:hash(bytes),draftSha256:hash(draft),pages:[1]};
    const audit=await compareStyleFitPrint(bytes,draft,scored,bytes,{source:measurement,draft:measurement});
    assert.equal(audit.printedPages,1);
    assert.equal(audit.header.limitPt,.5);
    assert.equal(audit.header.passed,true);
});

test('body adjustments preserve previously measured edges and count new failures', async () => {
    const {compareBodyBoundaryChanges}=await import('../../src/engine/styleFitLocked.js');
    const before={evidence:[{page:12,top:-4,bottom:null},{page:13,top:0,bottom:1}],misses:1};
    const after={evidence:[{page:12,top:-1,bottom:5},{page:13,top:0,bottom:1}],misses:1};
    assert.deepEqual(compareBodyBoundaryChanges(before,after),{lost:0,totalError:[5,2],preserved:true});
    assert.equal(compareBodyBoundaryChanges(before,{...after,misses:2}).preserved,false);
    const lost={...after,evidence:[after.evidence[0],{page:13,top:0,bottom:null}]};
    assert.equal(compareBodyBoundaryChanges(before,lost).lost,1);
    assert.equal(compareBodyBoundaryChanges(before,lost).preserved,false);
});

test('body edge measurements distinguish running bands, top titles, tables and blank sheets', async () => {
    const {measureStyleFit,compareBodyLineEdges}=await import('../../src/engine/styleFitMeasurement.js');
    const glyphs=(text,y)=>Array.from(text,(letter,i)=>({text:letter,x:72+i*8,baseline:y+8,width:8,height:10}));
    const header={start:70,end:525,at:59};
    const table={bbox:[75,93,520,110]};
    const page=(n,extra={})=>({page:n,width:595,height:842,tables:[],images:[],rasterRows:[],rules:[header],
        glyphs:[...glyphs('반복 머리말',43),...glyphs('일반 본문 문장',83),...glyphs('마지막 문단',720)],...extra});
    const pages=measureStyleFit([page(1),page(2),page(3,{rules:[{start:75,end:520,at:93}],tables:[table],
        glyphs:[...glyphs('반복 머리말',43),...glyphs('5.1 페이지 제목',80),...glyphs('표 셀 문자',95),
            ...glyphs('첫 일반 문단',125),...glyphs('마지막 문단',720)]}),
        page(4,{kind:'divider'}),page(5,{glyphs:[...glyphs('5.1 페이지 제목',80),
            ...glyphs('다른 일반 문단',155),...glyphs('마지막 문단',720)]}),
        page(6,{glyphs:[...glyphs('5.1 페이지 제목',80),...glyphs('첫 일반 문단',128),...glyphs('마지막 문단',720)]})]).pages;
    assert.deepEqual(pages[2].headerBoundary,{y:59,basis:'repeated'});
    assert.equal(pages[2].bodyEdges.firstBlock.kind,'heading');
    assert.equal(pages[2].bodyEdges.firstLine.y,125);
    assert.equal(compareBodyLineEdges(pages[0],pages[2],false).top,null);
    assert.equal(compareBodyLineEdges(pages[0],pages[2],true).bottom,0);
    assert.equal(compareBodyLineEdges(pages[3],pages[2],true).status,'excluded');
    assert.equal(compareBodyLineEdges(pages[2],pages[4],true).top,null);
    assert.equal(compareBodyLineEdges(pages[2],pages[5],true).top,3);
});

test('shaded fraction panels retain their object edge and do not supply a body text line', async () => {
    const {shadedFormulaPanels}=await import('../../src/worker/node-style-fit.mjs');
    const {measureStyleFit}=await import('../../src/engine/styleFitMeasurement.js');
    const bbox=[60,85,530,180];
    const graphics={fills:[{bbox,color:'#d4d4d4'}],segments:[{axis:'h',start:160,end:420,at:107},
        {axis:'h',start:160,end:420,at:153}]};
    const formulaPanels=shadedFormulaPanels(graphics,[],595);
    assert.deepEqual(formulaPanels,[bbox]);
    assert.deepEqual(shadedFormulaPanels(graphics,[{bbox}],595),[]);
    const glyphs=(text,y)=>Array.from(text,(letter,i)=>({text:letter,x:105+i*8,baseline:y+8,width:8,height:10}));
    const {bodyEdges}=measureStyleFit([{page:1,width:595,height:842,tables:[],images:[],rasterRows:[],formulaPanels,
        rules:[{start:60,end:530,at:60}],glyphs:[...glyphs('수식에 포함된 글자',92),...glyphs('일반 본문 문장',204)]}]).pages[0];
    assert.equal(bodyEdges.firstBlock.kind,'formula');
    assert.equal(bodyEdges.firstBlock.y,85);
    assert.equal(bodyEdges.firstLine.y,204);
});

const source = {
    pageCount: 2,
    pages: [101, 102].map((page, index) => ({
        page, printedNumber: index + 1, width: 600, height: 840, bodyMarginTop: 80,
        bodyEnvelope: {top: 80, bottom: 780, count: 24},
        features: Object.fromEntries(Object.entries({
            width: 600, height: 840, bodyMarginTop: 80, bodyBottom: 60, bodyFrameLeft: 50,
            bodyFrameRight: 45, headerRule: 48, footerRule: 38
        }).map(([key, value]) => [`page.${key}`, {value}]))
    }))
};
source.features = source.pages[0].features;
const make = (profile = {}, pageCount = 2, score = 80, sha = 'baseline', extra = 0, mark = 48) => {
    const applied = {page: {width: 610, height: 842, ...profile.page,
        margins: {top: 43, bottom: 32, left: 38, right: 40, ...profile.page?.margins},
        headerOffset: profile.page?.headerOffset ?? 20, footerOffset: profile.page?.footerOffset ?? 15},
        roles: {body: {lineSpacing: 130, ...profile.roles?.body}}};
    const {width, height} = applied.page;
    return {applied, measurement: {pageCount, features: {...source.features, 'page.width':{value:width},
        'page.height':{value:height}, 'page.headerRule':{value:mark}},
        pages: source.pages.map((page, index) => ({...page, page:index + 1}))},
    score: {schema:'hwpx-harness-reproduction-scorecard/1',sourceSha256:'source',draftSha256:sha,pages:[101,102],
        total:score,metrics:{position:{quality:score/100}},preservation:{status:'passed'},critical:{}},
    review: {engineVersion:'test-writer', inventory:{items:[{itemId:'a',kind:'paragraph'}]},
        harness:{counts:{paragraph:{expected:1,linked:1,unexpected:extra}}}}};
};

test('geometry locks independently of pagination and is preserved in the body trial', async () => {
    const {runLockedStyleFit} = await import('../../src/engine/styleFitLocked.js');
    const baseline = make();
    const probes = [], scores = [];
    const result = await runLockedStyleFit({
        source, baseline, flowing:false,
        probe(profile) {
            probes.push(structuredClone(profile));
            const value = make(profile, 31, 1);
            delete value.score;
            return value;
        },
        score(profile) {
            scores.push(structuredClone(profile));
            const fitted = !!profile.roles?.body?.lineSpacing;
            return make(profile, fitted?2:3, 75, fitted?'fit':'geometry');
        }
    });
    assert.deepEqual(result.receipt.stages.map(row => row.stage),
        ['sheet','margins','furniture','objects','typography','final']);
    assert.equal(probes.length, 3);
    assert.deepEqual(probes[2].page, {width:600,height:840,margins:{top:48,bottom:38,left:50,right:45},
        headerOffset:32,footerOffset:22});
    assert.deepEqual(scores[0].page, scores[1].page);
    assert.ok(result.receipt.stages.slice(0, 5).every(row => row.locked));
    assert.ok(result.receipt.stages.slice(0, 3).every(row => row.attempts[0].beforeScore === null));
    assert.deepEqual(result.receipt.stages[1].residuals[0].evidence,[{page:101,value:80},{page:102,value:80}]);
    assert.equal(result.best, baseline);
    assert.equal(result.receipt.stages.at(-1).reason, 'scorecard');
});

test('the continuation frame is measured separately from the chapter opening and locks independent of page count',async()=>{
    const {runLockedStyleFit}=await import('../../src/engine/styleFitLocked.js');
    const numbers=[1,2,3,4];
    const page=(number,y,top=65,bottom=778)=>{
        const chapterOpening=number===1;
        return {...source.pages[0],page:number,printedNumber:number,headerBoundary:{y:48},footerBoundary:800,chapterOpening,
            paperBodyFrame:{top,bottom},bodyEdges:{status:'body',
                firstBlock:{kind:chapterOpening?'heading':'body',y:chapterOpening?96:y},firstLine:{kind:'body',y},
                lastBlock:{kind:'body',y:766},lastLine:{kind:'body',y:766}}};
    };
    const target={...source,features:{...source.features,'body.pitch':{value:25}},pages:numbers.map(n=>page(n,86)),pageCount:4};
    const baseline=make({},4);
    baseline.measurement.pages=numbers.map(n=>page(n,68));
    baseline.score.pages=numbers;
    const probe=(profile,shift=0)=>{
        const trial=make(profile,33);
        const {margins,openingHeaderOffset,headerOffset,footerOffset,height}=trial.applied.page;
        trial.measurement.pages=numbers.map(n=>page(n,86,margins.top+(n===1?openingHeaderOffset??headerOffset:headerOffset)+shift,
            height-margins.bottom-footerOffset));
        return trial;
    };
    const proposals=[];
    const settings={source:target,baseline,flowing:false,
        verifyObjects:()=>({review:make({},3,80,'trial',1).review}),
        score:()=>assert.fail('The candidate does not have complete objects')};
    const result=await runLockedStyleFit({...settings,probe(profile){proposals.push(structuredClone(profile));return probe(profile);}});
    assert.equal(result.receipt.sourceGeometry.continuing.top,83);
    assert.equal(result.receipt.sourceGeometry.continuing.bottom,778);
    assert.deepEqual(result.receipt.sourceGeometry.continuing.topEvidence.map(row=>row.page),[2,3,4]);
    assert.equal(proposals[1].page.margins.bottom,47);
    assert.equal(proposals[1].page.margins.top,undefined);
    assert.equal(proposals[1].page.headerOffset,40);
    assert.equal(proposals[1].page.openingHeaderOffset,22);
    assert.equal(proposals.length,2);
    assert.deepEqual(result.receipt.stages[1].residuals.map(row=>row.residual),[0,0,0]);
    assert.equal(result.receipt.stages[2].locked,true);
    assert.equal(result.best,baseline);
    const drifted=await runLockedStyleFit({...settings,probe:profile=>probe(profile,4)});
    assert.equal(drifted.receipt.stages[1].reason,'sourceGeometryUnconfirmed');
    assert.equal(drifted.receipt.stages[1].locked,false);

    const nearly=structuredClone(baseline);
    nearly.applied.page.margins.bottom=47.06;
    const exact=await runLockedStyleFit({...settings,baseline:nearly,probe});
    assert.equal(exact.receipt.stages[1].attempts[0].changes.find(row=>row.field==='page.margins.bottom').after,47);

    const bodyTrials=[];
    const fitted=await runLockedStyleFit({...settings,probe,verifyObjects:()=>({review:baseline.review}),
        measureTypography(profile){
            bodyTrials.push(structuredClone(profile));
            const value=probe(profile);
            value.measurement.pageCount=profile.roles?.body?.flowSpacingScale===.9?4:5;
            delete value.score;
            return value;
        },
        score:profile=>probe(profile)});
    assert.equal(bodyTrials.length,2);
    assert.deepEqual(bodyTrials[0].page,bodyTrials[1].page);
    assert.equal(bodyTrials[1].roles.body.flowSpacingScale,.9);
    assert.equal(fitted.receipt.stages[4].attempts[0].reason,'typographyImproved');

    const checkedFrame=profile=>{
        const trial=probe(profile);
        trial.measurement.pageCount=4;
        trial.measurement.pages[0].bodyEdges.lastLine.y-=6;
        trial.score={...baseline.score,total:81,draftSha256:'frame',metrics:{position:{quality:.81}}};
        return trial;
    };
    const selection={...settings,probe,verifyObjects:()=>({review:baseline.review}),
        measureTypography(profile){const draft=checkedFrame(profile);delete draft.score;return draft;},score:checkedFrame};
    const pageStarts={...selection,flowing:true,
        measureTypography(profile,_prepared,expectedPages){
            const draft=checkedFrame(profile);
            const preserved=profile.preserveSourcePageStarts===true;
            if(preserved)assert.equal(expectedPages,4);
            draft.applied.preserveSourcePageStarts=preserved;
            draft.measurement.pageCount=preserved?4:2;
            delete draft.score;
            return draft;
        },
        score(profile){
            assert.equal(profile.preserveSourcePageStarts,true);
            const draft=checkedFrame(profile);
            draft.applied.preserveSourcePageStarts=true;
            return draft;
        }};
    const restored=await runLockedStyleFit(pageStarts);
    assert.equal(restored.best.score.draftSha256,'frame');
    assert.equal(restored.receipt.stages[4].attempts[0].changes[0].field,'preserveSourcePageStarts');
    assert.equal(restored.receipt.stages[4].attempts[0].afterPages,4);
    const preview=await runLockedStyleFit(selection);
    assert.equal(preview.best.score.draftSha256,'frame');
    assert.equal(preview.receipt.stages.at(-1).status,'selectedForReview');
    assert.equal(preview.receipt.stages.at(-1).reason,'printPending');
    assert.equal(preview.receipt.reportReady,false);
    const native={draftSha256:'frame',sourceSha256:'source',geometryPassed:true,passed:false,printedPages:4,header:{passed:true}};
    assert.equal((await runLockedStyleFit({...selection,verifyPrint:()=>native})).receipt.stages.at(-1).reason,'boundaryReviewPending');
    assert.equal((await runLockedStyleFit({...selection,verifyPrint:()=>({...native,printedPages:5})})).best,baseline);
    assert.equal((await runLockedStyleFit({...selection,verifyPrint:()=>({...native,geometryPassed:false})})).best,baseline);
    const overflow=await runLockedStyleFit({...selection,verifyPrint:()=>({...native,passed:true,header:{passed:false}})});
    assert.equal(overflow.best,baseline);
    assert.equal(overflow.receipt.stages.at(-1).reason,'printHeaderFailed');

    const tracking='body.trackingHangul';
    const roleSource={...target,features:{...target.features,[tracking]:{value:-4,count:12}}};
    const pageRejected=await runLockedStyleFit({...selection,source:roleSource,
        measureTypography(profile,_prepared,expectedPages){
            if(profile.roles?.body?.spacing!=null){
                assert.equal(expectedPages,4);
                return {rejectedPageCount:5};
            }
            const draft=checkedFrame(profile);
            draft.applied.roles.body.spacing=0;
            draft.measurement.features[tracking]={value:0,count:12};
            delete draft.score;
            return draft;
        }});
    const trial=pageRejected.receipt.stages[4].attempts.find(attempt=>attempt.changes.some(change=>change.key===tracking));
    assert.equal(trial.reason,'pagination');
    assert.equal(trial.afterPages,5);
    assert.equal(pageRejected.best.score.draftSha256,'frame');

    const scorePasses=[];
    const measuredRole={...selection,source:roleSource,
        measureTypography(profile){
            const draft=checkedFrame(profile);
            draft.applied.roles.body.spacing=profile.roles?.body?.spacing??0;
            draft.measurement.features[tracking]={value:draft.applied.roles.body.spacing,count:12};
            delete draft.score;
            return draft;
        },
        score(profile,pass){
            scorePasses.push(pass);
            const draft=checkedFrame(profile);
            draft.applied.roles.body.spacing=profile.roles?.body?.spacing??0;
            if(pass==='role')draft.score={...draft.score,total:82,draftSha256:'measured-role'};
            return draft;
        }};
    const firstFit=await runLockedStyleFit(measuredRole);
    assert.equal(firstFit.best.score.draftSha256,'measured-role');
    assert.equal(firstFit.receipt.stages.at(-1).frameComparison,'measuredRoleFitImprovedBaseline');
    assert.deepEqual(scorePasses,['role']);
    scorePasses.length=0;
    await runLockedStyleFit({...measuredRole,priorVerifiedScore:{...baseline.score,total:83}});
    assert.deepEqual(scorePasses,['role','frame']);
    scorePasses.length=0;
    const placed=await runLockedStyleFit({...measuredRole,measureTypography(profile){
        const draft=measuredRole.measureTypography(profile);
        draft.bodyLocations=Array.from({length:8},(_,i)=>({id:String(i),kind:'paragraph',status:'located',
            source:{page:2,bbox:[50,90,90,100]},
            output:{page:2,placement:[50,profile.roles?.body?.spacing!=null?95:91]}}));
        return draft;
    }});
    assert.equal(placed.receipt.stages[4].attempts.find(a=>a.roleResidual)?.reason,'positionRegression');
    assert.deepEqual(scorePasses,['frame']);

    const rightInset='body.rightInset';
    const rowPreservation={...measuredRole,source:{...roleSource,features:{...roleSource.features,[rightInset]:{value:8,count:3}}},
        measureTypography(profile){
            const draft=measuredRole.measureTypography(profile);
            const kept=profile.keepOcrRowBreaks===true;
            draft.applied.keepOcrRowBreaks=kept;
            delete draft.applied.roles.body.printCompatibleTracking;
            draft.review.inventory.items[0].facts={readingOrigin:{kind:'ocr'}};
            draft.measurement.features[rightInset]={value:kept?9:19,count:3};
            draft.bodyLocations=Array.from({length:8},(_,i)=>({id:String(i),kind:'paragraph',status:'located',
                source:{page:2,bbox:[50,90,90,100]},output:{page:2,placement:[50,!kept&&profile.roles?.body?.spacing!=null?95:91]}}));
            return draft;
        },
        score(profile,pass){
            const {score}=measuredRole.score(profile,pass);
            return {...rowPreservation.measureTypography(profile),score:{...score,
                metrics:{...score.metrics,pagination:{pageCount:4,quality:1}}}};
        }};
    const keptRows=await runLockedStyleFit(rowPreservation);
    const attempts=keptRows.receipt.stages[4].attempts;
    assert.equal(attempts.find(attempt=>attempt.roleResidual).reason,'positionRegression');
    const retry=attempts.find(attempt=>attempt.accepted&&attempt.changes.some(change=>change.field==='keepOcrRowBreaks'));
    assert.equal(retry.accepted,true);
    assert.deepEqual(retry.relatedRoleResiduals,[{key:rightInset,before:-11,after:-1}]);
    assert.equal(keptRows.best.score.draftSha256,'measured-role');
    const tied={...rowPreservation,priorVerifiedScore:{...keptRows.best.score,draftSha256:'verified-prior'},
        measurePriorTypography:()=>rowPreservation.measureTypography({}).measurement};
    const equivalent=await runLockedStyleFit(tied);
    assert.equal(equivalent.best.score.draftSha256,'measured-role');
    assert.deepEqual(equivalent.receipt.stages.at(-1).equivalentBodyFit,{previousSha256:'verified-prior',candidateSha256:'measured-role',
        improvements:[{key:tracking,before:-4,after:0},{key:rightInset,before:-11,after:-1}]});
    const alreadyWithin=await runLockedStyleFit({...tied,
        measurePriorTypography:()=>rowPreservation.measureTypography({roles:{body:{spacing:-4}},keepOcrRowBreaks:true}).measurement});
    assert.notEqual(alreadyWithin.best.score.draftSha256,'measured-role');
    const lowerPosition=await runLockedStyleFit({...tied,priorVerifiedScore:{...tied.priorVerifiedScore,
        metrics:{...tied.priorVerifiedScore.metrics,position:{quality:.99}}}});
    assert.notEqual(lowerPosition.best.score.draftSha256,'measured-role');
    const printCompatible={...tied,measureTypography(profile){
        const trial=rowPreservation.measureTypography(profile);
        if(profile.roles?.body?.printCompatibleTracking)trial.applied.roles.body.printCompatibleTracking=true;
        return trial;
    },measurePriorTypography:()=>rowPreservation.measureTypography({roles:{body:{spacing:-4}},keepOcrRowBreaks:true}).measurement};
    const preferred=await runLockedStyleFit(printCompatible);
    assert.equal(preferred.receipt.stages.at(-1).equivalentBodyFit.printCompatible,true);
    const alreadyPrintCompatible=await runLockedStyleFit({...printCompatible,priorPrintCompatible:true});
    assert.notEqual(alreadyPrintCompatible.best.score.draftSha256,'measured-role');

    const bodyFields={'body.trackingHangul':-4,'body.paragraphGap':12,'body.rightInset':2};
    const ocrSource={...target,features:{...target.features,...Object.fromEntries(Object.entries(bodyFields)
        .map(([key,value])=>[key,{value,count:12}]))}};
    const priorOcr={...baseline.score,total:81,metrics:{position:{quality:.81},pagination:{pageCount:4,quality:1}}};
    const ocrDraft=(profile,score=82)=>{
        const trial=checkedFrame(profile);
        trial.review.inventory.items[0].facts={readingOrigin:{kind:'ocr'}};
        trial.applied.keepOcrRowBreaks=!!profile.keepOcrRowBreaks;
        trial.applied.roles.body={lineSpacing:120,spacing:0,ratio:100,...profile.roles?.body};
        const values=profile.keepOcrRowBreaks?[-3,13,2]:[0,16,6];
        Object.keys(bodyFields).forEach((key,index)=>{trial.measurement.features[key]={value:values[index],count:12};});
        if(profile.keepOcrRowBreaks)trial.score={...priorOcr,total:score,draftSha256:'ocr-rows',
            metrics:{...priorOcr.metrics,position:{quality:score/100}}};
        return trial;
    };
    const ocrFit={...selection,source:ocrSource,priorVerifiedScore:priorOcr,verifyObjects:p=>ocrDraft(p),
        measureTypography(profile){
            const trial=ocrDraft(profile);
            delete trial.score;
            return trial;
        },score:profile=>ocrDraft(profile)};
    const balanced=await runLockedStyleFit(ocrFit);
    assert.equal(balanced.best.score.draftSha256,'ocr-rows');
    const balanceAttempt=balanced.receipt.stages[4].attempts.find(a=>a.changes.some(c=>c.field==='keepOcrRowBreaks'));
    assert.equal(balanceAttempt.accepted,true);
    assert.deepEqual(balanceAttempt.relatedRoleResiduals.map(r=>r.after),[-1,0]);
    const guarded=await runLockedStyleFit({...ocrFit,score:profile=>ocrDraft(profile,80.5)});
    assert.notEqual(guarded.best.score.draftSha256,'ocr-rows');
    const rebalanced=await runLockedStyleFit({...ocrFit,measureTypography(profile){
        const trial=ocrFit.measureTypography(profile);
        if(profile.keepOcrRowBreaks&&profile.roles.body.flowSpacingScale<1.01)
            trial.measurement.pages[1].bodyEdges.firstLine.y+=8;
        return trial;
    }});
    const bodyAttempts=rebalanced.receipt.stages[4].attempts.filter(a=>a.relatedRoleResiduals);
    assert.deepEqual(bodyAttempts.map(a=>a.reason),['boundaryRegression','typographyImproved']);
    assert.equal(rebalanced.best.score.draftSha256,'ocr-rows');

    const positionedBody=profile=>{
        const trial=ocrFit.measureTypography(profile),body=profile.roles?.body;
        trial.measurement.features[tracking]={value:0,count:12};
        trial.measurement.features['body.paragraphGap']={value:body?.gapBeforeAdjustment!=null?13:16,count:12};
        trial.measurement.features[rightInset]={value:body?.ratio!=null?2:6,count:12};
        trial.bodyLocations=Array.from({length:8},(_,i)=>({id:String(i),kind:'paragraph',status:'located',
            source:{page:2,bbox:[50,90,90,100]},
            output:{page:2,placement:[50,!profile.keepOcrRowBreaks&&(body?.gapBeforeAdjustment!=null||body?.ratio!=null)?95:91]}}));
        return trial;
    };
    const gapsAndWidth={...ocrFit,priorVerifiedScore:null,source:{...ocrSource,features:{...ocrSource.features,
        [tracking]:{value:0,count:12}}},verifyObjects:positionedBody,measureTypography:positionedBody};
    const preservedEdges=await runLockedStyleFit(gapsAndWidth);
    const edgeAttempts=preservedEdges.receipt.stages[4].attempts.filter(a=>a.roleResidual);
    assert.deepEqual(edgeAttempts.map(a=>a.reason),['positionRegression','positionRegression','typographyImproved']);
    assert.equal(edgeAttempts.at(-1).afterPages,4);
    assert.equal(preservedEdges.best.score.draftSha256,'ocr-rows');

    const openingGap=gap=>({key:'bound-heading',role:'subheading',side:'before',neighbor:'body',gap});
    for(const original of target.pages.slice(1))original.flowGaps=[openingGap(12)];
    const spacedFrame=(profile,better=true)=>{
        const trial=checkedFrame(profile);
        const adjustment=profile.roles?.subheading?.gapBeforeAdjustment??0;
        trial.applied.roles.subheading=profile.roles?.subheading;
        for(const draft of trial.measurement.pages.slice(1))draft.flowGaps=[openingGap(7+adjustment)];
        trial.measurement.pages[0].bodyEdges.lastLine.y+=adjustment;
        if(adjustment)trial.score={...trial.score,draftSha256:'spaced',total:better?82:80.5,
            metrics:{position:{quality:better ? .82 : .805}}};
        return trial;
    };
    const spacingSelection={...selection,measureTypography(profile){const draft=spacedFrame(profile);delete draft.score;return draft;}};
    const spaced=await runLockedStyleFit({...spacingSelection,score:spacedFrame});
    assert.equal(spaced.best.score.draftSha256,'spaced');
    assert.equal(spaced.receipt.stages[4].attempts[0].changes[0].field,'roles.subheading.gapBeforeAdjustment');
    assert.equal(spaced.receipt.stages[4].attempts[0].changes[0].after,4);
    const rejected=await runLockedStyleFit({...spacingSelection,score:profile=>spacedFrame(profile,false)});
    assert.equal(rejected.best.score.draftSha256,'frame');
    assert.equal(rejected.receipt.stages[4].retainedFrame,true);
});

test('object additions prevent a lock even when every source item is linked', async () => {
    const {runLockedStyleFit} = await import('../../src/engine/styleFitLocked.js');
    const result = await runLockedStyleFit({source,baseline:make(),flowing:false,
        probe:profile=>make(profile),score:profile=>make(profile,2,75,'trial',1)});
    assert.equal(result.receipt.stages[3].locked, false);
    assert.equal(result.receipt.stages[3].inventory[0].unexpected, 1);
    assert.equal(result.receipt.stages[4].locked, false);
});

test('the product holds the prior revision without running a full score if object verification fails', async () => {
    const {runLockedStyleFit} = await import('../../src/engine/styleFitLocked.js');
    const baseline=make();
    const result=await runLockedStyleFit({source,baseline,flowing:false,probe:profile=>make(profile),
        verifyObjects:profile=>({review:make(profile,2,75,'trial',1).review}),
        score:()=>assert.fail('Only a diagnostic run should rescore this candidate')});
    assert.equal(result.best,baseline);
    assert.equal(result.receipt.stages[3].reason,'objectCorrespondencePending');
    assert.equal(result.receipt.stages[4].pageCount,2);
    assert.equal(result.receipt.stages.at(-1).reason,'stageUnconfirmed');
});

test('generated picture tables bind a paragraph only when text and origin identify a unique source occurrence', async () => {
    const {confirmedSourceObjects}=await import('../../src/engine/harnessStructuralCorrespondence.js');
    const row=(kind,key,offset,extra={})=>({kind,key,page:101,address:{section:'Contents/section0.xml',offset},...extra});
    const table=row('table','grid',1,{figureLayout:true});
    const cell=row('cell','grid/cell',2,{parent:'grid'});
    const picture=row('picture','grid/cell/picture',3,{sourceImage:'image'});
    const paragraph=row('paragraph','grid/cell/paragraph',4,{text:'Same text',hint:{bbox:[50,60,150,75]}});
    const realTable=row('table','unexpected-table',5);
    const unboundPicture=row('picture','unexpected-table/picture',6);
    const counts={table:{unexpected:2},cell:{unexpected:1},paragraph:{expected:1,linked:0,missing:1,unexpected:1}};
    const issues=[...[table,cell,paragraph,realTable,unboundPicture].map(item=>({code:'unexpected',kind:item.kind,
        source:{page:101},address:item.address})),{code:'missing',kind:'paragraph',id:'source'}];
    const source={id:'source',text:'Same text',source:{page:101,bbox:[50,60,90,75]}};
    const input={rows:[table,cell,picture,paragraph,realTable,unboundPicture],counts,issues,sourceItems:[source]};
    const matched=confirmedSourceObjects(input);
    assert.equal(matched.counts.paragraph.linked,1);
    assert.equal(matched.counts.paragraph.missing,0);
    assert.equal(matched.counts.table.unexpected,1);
    assert.equal(counts.paragraph.missing,1);
    const ambiguous=confirmedSourceObjects({...input,sourceItems:[source,{...source,id:'second'}],
        issues:[...issues,{code:'missing',kind:'paragraph',id:'second'}]});
    assert.equal(ambiguous.counts.paragraph.linked,0);
});

test('the final lock requires evidence from the exact revision and its source', async () => {
    const {runLockedStyleFit} = await import('../../src/engine/styleFitLocked.js');
    const settings={source,baseline:make(),flowing:false,probe:profile=>make(profile),
        score:profile=>make(profile,2,81,'trial')};
    assert.equal((await runLockedStyleFit(settings)).receipt.stages.at(-1).reason,'printPending');
    const verified=await runLockedStyleFit({...settings,verifyPrint:async ()=>({
        sourceSha256:'source',draftSha256:'trial',printedPages:2,passed:true,header:{passed:true}
    })});
    assert.equal(verified.best.score.draftSha256,'trial');
});

test('one physically printed header beyond half a point overrides a higher score and body tolerance', async () => {
    const {printedHeaderClearance,decidePrintedAdoption}=await import('../../src/engine/styleFitLocked.js');
    const page=(number,over,printedNumber=number)=>({page:number,printedNumber,headerEdges:{textRight:500+over,bandRight:500}});
    const source={pages:[page(1,0),page(2,0)]};
    const clear=printedHeaderClearance(source,{pages:[page(1,.5),page(2,-.5)]});
    const overflow=printedHeaderClearance(source,{pages:[page(1,.5),page(2,.501)]});
    assert.equal(clear.passed,true);
    assert.deepEqual(overflow.exceeded,[2]);
    assert.deepEqual(printedHeaderClearance(source,{pages:[page(1,0)]}).missing,[2]);
    assert.deepEqual(printedHeaderClearance(source,{pages:[page(1,0),page(2,0),page(3,2,44)]}).exceeded,[3]);
    const before={header:overflow,score:98,printedPages:2,contentDefects:0};
    const after={header:clear,score:97,printedPages:2,contentDefects:0};
    assert.equal(decidePrintedAdoption(before,after,2),'printHeaderFailed');
    assert.equal(decidePrintedAdoption(after,before,2),'replacesOverflowingPrint');
    assert.equal(decidePrintedAdoption({...after,contentDefects:1},before,2),'printContentDefects');
    assert.equal(decidePrintedAdoption({...after,printedPages:3},before,2),'printPagination');
});

test('typography can reject a wrong body page count with bound layout before the full score', async () => {
    const {runLockedStyleFit}=await import('../../src/engine/styleFitLocked.js');
    const baseline=make();
    const output=await runLockedStyleFit({source,baseline,flowing:false,probe:profile=>make(profile),
        verifyObjects:profile=>({review:make(profile).review}),
        measureTypography:profile=>{
            const value=make(profile,3);
            delete value.score;
            return value;
        },
        score:()=>assert.fail('Scoring requires a measured typography pass')});
    assert.equal(output.best,baseline);
    assert.equal(output.receipt.stages[3].locked,true);
    assert.equal(output.receipt.stages[4].pageCount,3);
    assert.equal(output.receipt.stages[4].locked,false);
});

test('a measured pagination improvement permits one role-only follow-up', async () => {
    const {runLockedStyleFit}=await import('../../src/engine/styleFitLocked.js');
    const tried=[];
    const result=await runLockedStyleFit({source,baseline:make(),flowing:false,probe:profile=>make(profile),
        verifyObjects:profile=>({review:make(profile).review}),
        measureTypography:profile=>{
            tried.push(structuredClone(profile));
            const spacing=profile.roles?.body?.lineSpacing;
            const trial=make(profile,spacing==null?4:spacing===65?3:2);
            delete trial.score;
            return trial;
        },
        score:profile=>make(profile,2,79,'scored')});
    assert.deepEqual(tried.map(profile=>profile.roles?.body?.lineSpacing),[undefined,65,50]);
    assert.deepEqual(tried[2].page,tried[0].page);
    assert.equal(result.receipt.stages[4].pageCount,2);
    assert.equal(result.receipt.stages[4].attempts.filter(item=>item.accepted).length,2);
    assert.equal(result.receipt.stages.at(-1).reason,'scorecard');
});

test('top is checked on a reflowing page, while bottom is checked on an aligned page', async () => {
    const {bodyBoundaryFit} = await import('../../src/engine/styleFitLocked.js');
    const draft = make();
    draft.measurement.pages[0] = {...draft.measurement.pages[0],bodyMarginTop:83,bodyEnvelope:{bottom:725}};
    draft.measurement.pages[1] = {...draft.measurement.pages[1],bodyEnvelope:{bottom:777}};
    draft.review.harness.visual = [{renderer:'RHWP test',locations:[
        {source:{page:101},output:{page:2},kind:'paragraph',status:'located'},
    ]}];
    const flow = bodyBoundaryFit(source,draft,true);
    assert.deepEqual(flow.evidence.map(row=>[row.alignment,row.top,row.bottom]),
        [['reflow',3,null],['reflow',0,null]]);
    assert.equal(flow.misses,1);
    draft.review.harness.visual = [];
    const fixed = bodyBoundaryFit(source,draft,false);
    assert.deepEqual(fixed.evidence.map(row=>[row.alignment,row.top,row.bottom]),
        [['same',3,-55],['same',0,-3]]);
});
