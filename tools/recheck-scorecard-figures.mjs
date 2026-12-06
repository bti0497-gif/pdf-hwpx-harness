import {boundFigureOperators, compareDirect} from '../src/engine/harnessDirect.js';
import {indexCandidate} from '../src/engine/harnessNative.js';
import {visiblePages} from '../src/engine/harnessInventory.js';
import {scanPdfDirect, hwpxPixelHash} from '../src/worker/node-harness-pdf.mjs';
import {engineHash} from '../src/engine/engineContract.js';

export async function recheckScorecardFigures(pdfBytes, draftBytes, review) {
    const {harness, inventory}=review;
    if(!harness.independent)throw Error('Rechecking figures requires the original independent audit');
    const items=inventory.items.filter(i=>i.kind==='picture').map(i=>({
        id:i.itemId,kind:i.kind,source:i.sources[0].pdf,...i.facts
    }));
    const figureOperators=boundFigureOperators(items);
    const index=await indexCandidate(draftBytes,{pixelHash:hwpxPixelHash});
    const sourceSha256=await engineHash(pdfBytes);
    if(sourceSha256!==inventory.sourceSha256||sourceSha256!==harness.sourceSha256||sourceSha256!==index.source.source?.sha256||
        index.candidateSha256!==inventory.draftSha256||index.candidateSha256!==harness.candidateSha256)
        throw Error('Figure audit evidence does not match the source and draft');
    const raw=await scanPdfDirect(pdfBytes,[...figureOperators.keys()],{figureOperators,figuresOnly:true});
    const {picturePlacements}=compareDirect(raw,items,visiblePages(index).rows);
    const byId=new Map(picturePlacements.filter(item=>item.status==='placed-match').map(item=>[item.id,item]));
    const rawMismatches=new Set(harness.independent.issues.filter(issue=>issue.code==='instancePixelMismatch').map(issue=>issue.id));
    const otherProblems=new Set(harness.issues.filter(issue=>!issue.code.startsWith('visual.')).map(issue=>issue.id));
    const corrected=[];
    for(const link of harness.links){
        const match=byId.get(link.id);
        if(!match||!rawMismatches.has(link.id)||otherProblems.has(link.id)||link.status!=='review'||
            link.address.section!==match.address.section||link.address.offset!==match.address.offset)continue;
        link.status='linked';
        harness.counts.picture.unconfirmed--;
        harness.counts.picture.linked++;
        corrected.push(link.id);
    }
    const correctedIds=new Set(corrected);
    harness.independent.issues=harness.independent.issues.filter(issue=>issue.code!=='instancePixelMismatch'||!correctedIds.has(issue.id));
    harness.independent.picturePlacements=picturePlacements;
    return {sourceSha256:inventory.sourceSha256,draftSha256:index.candidateSha256,picturePlacements,corrected,
        reportReady:false,supervisorAccepted:false};
}
