import {materializeVisualPair} from './node-visual-handoff.mjs';
import {renderedPageDiskCache} from './node-rendered-page-cache.mjs';

export async function verifiedHarnessCrops(pdfBytes, draftBytes, trial,{visualCacheRoot}={}) {
    if(trial?.reviewContext!==undefined&&!['text','caption','anchor'].includes(trial.reviewContext))throw Error('Invalid review context');
    const valid = bounds => Number.isSafeInteger(bounds?.page) && bounds.page >= 1 && bounds.page <= 1000 &&
        Array.isArray(bounds.bbox) && bounds.bbox.length === 4 && bounds.bbox.every(Number.isFinite);
    for (const location of [trial?.source, trial?.output]) {
        if (!valid(location) || (location.fragments && (!Array.isArray(location.fragments) ||
            !location.fragments.length || location.fragments.length > 12 || !location.fragments.every(valid)))) throw Error('Invalid crop location');
    }
    const request = {schema: 'hwpx-harness-visual-review/1', sourceSha256: trial.sourceSha256,
        candidateSha256: trial.draftSha256, renderedSha256: trial.draftSha256,
        pairs: [{itemId: 'review', source: trial.source, output: trial.output}]};
    const {images,contexts} = await materializeVisualPair(request, 'review',
        {source: pdfBytes, draft: draftBytes, reviewContext: trial.reviewContext==='anchor'?undefined:trial.reviewContext,
            pageCache:renderedPageDiskCache(visualCacheRoot,{readOnly:true})});
    const describe = (anchor, image, context) => {
        const pngBytes=context?.pngBytes??image,sha256=context?.sha256??anchor.pngSha256;
        return {pngBytes,width:pngBytes.readUInt32BE(16),height:pngBytes.readUInt32BE(20),sha256,
            anchorSha256:anchor.pngSha256,region:{page:anchor.page,bbox:context?.bbox??anchor.bbox,pngSha256:sha256,
                ...(context?.fragments ? {fragments:context.fragments} : {})}};
    };
    return {source:describe(trial.source,images[0],contexts.length===2?contexts[0]:null),
        draft:describe(trial.output,images[1],contexts.length===2?contexts[1]:null)};
}
