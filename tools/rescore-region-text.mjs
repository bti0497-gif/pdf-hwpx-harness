import {auditRegionText, textEvidenceItems} from '../src/engine/harnessRegionText.js';
import {engineHash} from '../src/engine/engineContract.js';
import {indexCandidate} from '../src/engine/harnessNative.js';
import {visiblePages} from '../src/engine/harnessInventory.js';
import {scanPdfDirect} from '../src/worker/node-harness-pdf.mjs';

export async function rescoreRegionText(pdfBytes, draftBytes, pages, review, original, transcription){
    const sha=await engineHash(pdfBytes);
    const scope='pdf-pages/'+pages.join(',');
    for(const evidence of [review,original,transcription]){
        if(evidence.inventory?.sourceSha256!==sha||evidence.inventory.scope!==scope||evidence.harness?.sourceSha256!==sha||
            evidence.inventory.draftSha256!==evidence.harness.candidateSha256)
            throw Error('Region text evidence differs from the original PDF scope');
    }
    const index=await indexCandidate(draftBytes);
    if(index.candidateSha256!==review.inventory.draftSha256||index.source.source?.sha256!==sha)
        throw Error('Region text evidence differs from the reopened HWPX');
    const raw=await scanPdfDirect(pdfBytes,pages,{textOnly:true});
    // The second reader corroborates quantities for the receipt's own raster
    // regions. A baseline has no writable raster region to receive that credit.
    review.harness.regionText=auditRegionText(raw,textEvidenceItems(original.inventory),textEvidenceItems(transcription.inventory),
        visiblePages(index).rows,transcription.harness.visual,review.harness.links);
    return {sourceSha256:sha,draftSha256:index.candidateSha256,transcriptionSha256:transcription.inventory.draftSha256,
        ...review.harness.regionText,reportReady:false,supervisorAccepted:false};
}
