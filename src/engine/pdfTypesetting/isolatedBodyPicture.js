export function isolatedBodyPicture(image,blocks,decorations) {
    if(image.kind!=='figure'||!image.bbox)return false;
    const [x,y,right,bottom]=image.bbox;
    const sameBand=box=>box && Math.min(bottom,box[3])-Math.max(y,box[1])>1;
    if(blocks.some(b=>b.kind==='picture' ? (b.images||[b.image]).some(other=>other!==image&&sameBand(other?.bbox))
        : sameBand(b.source?.bbox)))return false;
    const overlaps=box=>sameBand(box)&&Math.min(right,box[2])-Math.max(x,box[0])>1;
    if(['fills','paths','charts'].some(key=>decorations?.[key]?.some(shape=>overlaps(shape.bbox))))return false;
    return !decorations?.rules?.some(r=>r.axis==='h' ? r.at>=y-1&&r.at<=bottom+1&&r.end>x&&r.start<right :
        r.at>=x-1&&r.at<=right+1&&r.end>y&&r.start<bottom);
}
