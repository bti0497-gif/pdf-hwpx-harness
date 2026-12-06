const compact=value=>String(value??'').normalize('NFC').replace(/\s/gu,'');
const broken=/[\uFFFD\u0000\uE000-\uF8FF]/u;
// Compare as printed. Keep the sign, leading/trailing zeroes, decimal point,
// exponent and unit spelling, including compatibility characters such as ㎥.
const quantities=text=>(String(text).normalize('NFC').match(/(?:[+\-−±]\s*)?(?:\d+(?:[.,]\d+)*|\.\d+)(?:[Ee][+\-−]?\d+)?(?:\s*[%‰°℃μµΩΩ㎀-㏿a-zA-Z²³⁻/]+)?/gu)||[]).map(compact);
const unit=/(?:^|[^\p{L}])(?:kW|kWh|kVA|kV|mA|Hz|mm|cm|kg|mg\/L)(?=$|[^\p{L}])|[%‰°℃㎀-㏿]/u;
export function hasQuantityEvidence(text) {
    const prose=String(text??'').normalize('NFC')
        .replace(/^\s*(?:\(\s*\d{1,2}\s*\)|\d{1,2}\s*[.)](?!\d))\s*(?=\p{L})/u,'')
        .replace(/(\p{Script=Hangul})\s+\d\s*$/u,'$1');
    // A list marker or lone OCR digit after prose is only text evidence.
    // Keep bare numeric cells and quantities qualified by a unit.
    return quantities(prose).length>0||unit.test(prose);
}
export const ocrReviewKind=(...readings)=>readings.some(hasQuantityEvidence)?'ocrQuantity':'ocrTextReview';
const urgent=new Set(['differentText','missing','extraOrDuplicate','overlap','ocrQuantity','ocrTextReview','rasterBodyText']);
export function judgeVisual(item,native,pixel,{displaced=false,wrongEdge=false}={}){
    const result={...pixel,metrics:{...pixel.metrics}};
    const textRegion=item.readingOrigin||broken.test(item.text)||item.textLayer==='unavailable';
    const reliable=typeof item.text==='string'&&!textRegion&&!item.field&&native&&typeof native.text==='string';
    const tokenMismatch=reliable&&JSON.stringify(quantities(item.text))!==JSON.stringify(quantities(native.text));
    const equal=reliable&&!tokenMismatch&&compact(item.text)===compact(native.text);
    const same=displaced?'positionOnly':'similar';
    if(reliable&&!equal){
        result.kind=pixel.kind==='missing'?'missing':'differentText';
        result.metrics.textBasis='pdf-layer';
        result.metrics.quantityMismatch=tokenMismatch;
    }else if(!['missing','extraOrDuplicate','overlap'].includes(result.kind)){
        const weightKnown=typeof item.sourceWeight?.bold==='boolean'&&typeof native?.characterBold==='boolean';
        const sizeKnown=item.sourceSize>0&&native?.sizePt>0;
        const formatDiff=(weightKnown&&item.sourceWeight.bold!==native.characterBold)||
            (sizeKnown&&Math.abs(item.sourceSize-native.sizePt)>Math.max(.55,item.sourceSize*.06));
        if(formatDiff){result.kind='weightOrSize';result.metrics.formatBasis='source-and-charPr';}
        else if(result.kind==='weightOrSize'&&weightKnown&&sizeKnown)result.kind=same;
        else if(result.kind==='differentText'&&equal)result.kind=same;
        if(item.readingOrigin?.kind==='retained-raster')result.kind='rasterBodyText';
        else if(item.readingOrigin?.requiresConfirmation&&result.kind!=='differentText')result.kind=ocrReviewKind(item.text,native?.text);
    }
    if(item.field&&pixel.kind==='differentText'&&!textRegion){result.kind='fieldAppearance';}
    if(wrongEdge){result.kind='furnitureDifference';result.metrics.oppositePageEdge=true;}
    result.severity=urgent.has(result.kind)?'review':'reference';
    return result;
}
