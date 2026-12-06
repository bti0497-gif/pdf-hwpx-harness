const inside = (box, area) => box[0] >= area[0]-1 && box[1] >= area[1]-1 && box[2] <= area[2]+1 && box[3] <= area[3]+1;
const close = (a,b,pt=1) => Math.abs(a-b) <= pt;

// A cover summary can be painted as a three-column box with a second internal
// fill band but no horizontal rule between labels and the respective values.
export function coverSummarySeparator(lines, graphics, {width,height}) {
    const fills = graphics.fills || [];
    if (fills.length > 1000 || lines.length > 100) return null;
    const cards = fills.filter(({bbox:[left,top,right,bottom]}) =>
        right-left >= width*.15 && right-left <= width*.42 && bottom-top >= 34 && bottom-top <= 100 &&
        top > height*.17 && bottom < height*.72 && lines.some(line => line.size >= 23 && line.bbox[3] < top));
    for (const first of cards) {
        const band = cards.filter(card => card.color === first.color && close(card.bbox[1],first.bbox[1]) && close(card.bbox[3],first.bbox[3]))
            .sort((a,b) => a.bbox[0]-b.bbox[0]);
        if (band.length !== 3 || band.some((card,i) => i && !close(card.bbox[0],band[i-1].bbox[2],2))) continue;
        const [left,top] = band[0].bbox, [, ,right,bottom] = band[2].bbox;
        if (right-left < width*.6) continue;
        const evidence = band.map(({bbox}) => {
            const content = lines.filter(line => inside(line.bbox,bbox)).sort((a,b) => a.bbox[1]-b.bbox[1]);
            if (content.length !== 2 || content[0].size > content[1].size*.85) return null;
            const inner = fills.filter(fill => fill.bbox[0] > bbox[0]+2 && fill.bbox[2] < bbox[2]-2 &&
                fill.bbox[2]-fill.bbox[0] > (bbox[2]-bbox[0])*.7 && inside(fill.bbox,bbox));
            const label = inner.find(fill => inside(content[0].bbox,fill.bbox) && !inside(content[1].bbox,fill.bbox));
            const value = inner.find(fill => label && close(label.bbox[3],fill.bbox[1]) && inside(content[1].bbox,fill.bbox));
            return value ? {mid:value.bbox[1],number:/\d/.test(content[1].text)} : null;
        });
        const rule = graphics.segments.find(segment => segment.axis==='h' && close(segment.at,top,2) &&
            close(segment.start,left,2) && segment.widthPt>0 && segment.widthPt<=1);
        if (!rule || evidence.some(item=>!item) || evidence.filter(item=>item.number).length < 2 ||
            evidence.some(item=>!close(item.mid,evidence[0].mid))) continue;
        const mid = evidence[0].mid;
        if (mid-top < 12 || bottom-mid < 12) continue;
        return {bounds:[left,top,right,bottom],rule:{...rule,at:mid,start:left,end:right}};
    }
    return null;
}
