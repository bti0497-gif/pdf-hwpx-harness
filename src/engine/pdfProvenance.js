import {readHwpxPackage} from './hwpxPackage.js';
import {strFromU8} from 'fflate';
export const needsPdfNativeRegeneration=version=>/^pdf-hwpx\/[1-9]$/.test(version||'');
export function inspectPdfProvenance(bytes){
    const entries=readHwpxPackage(bytes),value=entries['Contents/harness-source.json'];if(!value)return null;
    try{
        if(value.length>8*1024*1024)throw new Error();const data=JSON.parse(strFromU8(value));
        if(data.schema!=='hwpx-harness-pdf-provenance/1'||!/^[a-f0-9]{64}$/.test(data.source?.sha256||'')||!Array.isArray(data.sourcePages)||data.sourcePages.length>300||data.assets!=null&&(!Array.isArray(data.assets)||data.assets.length>20000))throw new Error();
        const assets=(data.assets||[]).map(a=>{if(typeof a.binaryItemId!=='string'||a.binaryItemId.length>100||!['text-raster','figure'].includes(a.kind)||!Array.isArray(a.bbox)||a.bbox.length!==4||!a.bbox.every(Number.isFinite))throw new Error();return {binaryItemId:a.binaryItemId,currentBinaryItemId:typeof a.currentBinaryItemId==='string'?a.currentBinaryItemId.slice(0,100):undefined,sourceImageId:String(a.sourceImageId||'').slice(0,200),sourcePage:a.sourcePage,kind:a.kind,bbox:a.bbox};});
        const missingPictures=Array.isArray(data.missingPictures)?data.missingPictures.filter(s=>typeof s==='string').slice(0,20000):[];
        const ocr=data.rasterOcr;
        const resampledFigures=(data.assets||[]).filter(asset=>asset.method==='pdf-image-object-resampled').length;
        const numericPages=ocr?.numericPages??ocr?.pages?.filter(p=>Array.isArray(p?.rows)&&
            p.rows.some(row=>row?.containsDigits===true)).map(p=>p.page);
        let pages=ocr?.pages;
        if(ocr&&!pages&&data.layoutEvidence==='Contents/harness-layout-evidence.json'&&entries[data.layoutEvidence]){
            const evidence=JSON.parse(strFromU8(entries[data.layoutEvidence]));
            if(evidence.sourceSha256===data.source.sha256)pages=evidence.ocrPages;
        }
        const retainedAssets=assets.filter(a=>a.kind==='text-raster' && Number.isInteger(a.sourcePage) && a.sourcePage>0 && a.sourcePage<=300);
        const retainedIds=new Set(retainedAssets.map(a=>a.sourcePage+'/'+a.sourceImageId));
        const reviewItems=(Array.isArray(pages)?pages:[]).filter(p=>Number.isInteger(p?.page)&&p.page>=1&&p.page<=300&&
            Array.isArray(p.reviewItems)).flatMap(p=>p.reviewItems.filter(item=>typeof item?.text==='string'&&
            Array.isArray(item.bbox)&&item.bbox.length===4&&item.bbox.every(Number.isFinite)&&Array.isArray(item.reasons)&&
            item.reasons.length>0&&item.reasons.every(r=>['number','unit','uncertain','unread'].includes(r)))
            .filter(item=>!(item.reasons.length===1 && item.reasons[0]==='unread' && item.sourceImageIds?.length &&
                Array.isArray(item.sourceImageIds) && item.sourceImageIds.every(id=>retainedIds.has(p.page+'/'+id))))
            .map(({text,bbox,reasons})=>({page:p.page,text,bbox,reasons})));
        for(const a of retainedAssets){
            reviewItems.push({page:a.sourcePage,bbox:a.bbox,text:a.sourceImageId,reasons:['unread'],
                sourceImageId:a.sourceImageId,binaryItemId:a.currentBinaryItemId||a.binaryItemId});
        }
        const rasterOcr=ocr?.schema==='hwpx-harness-pdf-raster-ocr/1'&&ocr.sourceSha256===data.source.sha256&&
            Number.isSafeInteger(ocr.converted)&&ocr.converted>=0&&Number.isSafeInteger(ocr.retained)&&ocr.retained>=0&&
            Array.isArray(numericPages)&&numericPages.length<=300 ? {converted:ocr.converted,retained:ocr.retained,
                ...(resampledFigures?{resampledFigures}:{}),
                ...(retainedAssets.length?{retainedTextAssets:retainedAssets.length}:{}),
                ...(reviewItems.length?{reviewItems}:{}),
                numericPages:numericPages.filter(page=>Number.isInteger(page)&&page>0&&page<=300)} : undefined;
        const bodyLayoutWarnings=['positioned-pdf-lines','matched-native-paragraphs-and-positioned-lines'].includes(data.paragraphReconstruction)
            ? ['이 작성본은 본문을 글상자로 배치한 이전 재현본입니다. 이어지는 본문을 한글 문단으로 편집하려면 원본 PDF에서 새 작성본을 만드세요.'] : [];
        return {status:missingPictures.length?'incomplete':'source-recorded',engineVersion:data.engineVersion,requiresNativeRegeneration:needsPdfNativeRegeneration(data.engineVersion),pdfSourceSha256:data.source.sha256,assets,sourcePages:data.sourcePages,missingPictures,warnings:[...bodyLayoutWarnings,...(needsPdfNativeRegeneration(data.engineVersion)?['이전 복원 엔진의 한글 열기 호환성 결함이 확인됐습니다. 기존 후보는 보존하고 원본 PDF에서 다시 한글화하세요. 새 후보도 실제 한글 검증이 필요합니다.']:[]),...(Array.isArray(data.warnings)?data.warnings.filter(s=>typeof s==='string').slice(0,1000):[]),...(missingPictures.length?[`원문 그림 ${missingPictures.length}개가 누락되었습니다. 재생성 전에 원문 자산을 확인하세요.`]:[])],paragraphReconstruction:data.paragraphReconstruction||'unverified',rasterOcr,assetRolesRecorded:Array.isArray(data.assets),verified:false};
    }catch{return {status:'unreadable',warnings:['PDF 복원 출처 정보를 확인할 수 없습니다. 원본과 대조하세요.'],assets:[],verified:false};}
}
