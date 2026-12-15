import {reproductionPitch} from './reproductionStyle.js';

// A full first paragraph that could have fitted below the preceding plate is
// evidence of an intentional heading start. Ordinary text continuations reflow.
function bounds(block) {
    return [block.source?.bbox, block.captionSource?.bbox,
        ...(block.images || (block.image ? [block.image] : [])).map(image => image.bbox)].filter(Boolean);
}

// Restore the space after the previous sheet's last printed object as native
// paragraph spacing. A heading may still move when earlier content is edited.
export function sourceHeadingClearance(previous, heading, bodyBottomPt, decorations) {
    if (previous?.page.kind !== 'body' || previous.page.number + 1 !== heading?.source?.page ||
        heading.kind !== 'heading' || !Number.isFinite(bodyBottomPt) ||
        !['majorHeading','subheading'].includes(heading.source?.roleEvidence?.role)) return 0;
    const bottoms = previous.blocks.flatMap(block => bounds(block).map(box => box[3]));
    if (!bottoms.length) return 0;
    let end = Math.max(...bottoms);
    for (const shape of [...decorations?.charts || [], ...decorations?.paths || [], ...decorations?.fills || []])
        end = Math.max(end, shape.bbox[3]);
    for (const rule of decorations?.rules || [])
        end = Math.max(end, rule.axis === 'h' ? rule.at : rule.end);
    return Math.max(0, bodyBottomPt - end);
}

// Compare a short sheet with other observed sheets of the same chapter and
// paper, rather than assuming every report fills a nominal printable area.
export function observedBodyBottoms(groups) {
    const samples=new Map(),result=new Map();
    for(const {page,blocks} of groups){
        if(page.kind!=='body')continue;
        const key=JSON.stringify([page.chapter,page.widthPt,page.heightPt]);
        const bottom=Math.max(...blocks.flatMap(b=>bounds(b).map(box=>box[3])));
        if(!Number.isFinite(bottom))continue;
        if(!samples.has(key))samples.set(key,[]);
        samples.get(key).push({page:page.number,bottom});
    }
    for(const list of samples.values()){
        if(list.length<3)continue;
        const sorted=list.map(v=>v.bottom).sort((a,b)=>a-b);
        const median=(sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
        for(const item of list)result.set(item.page,median);
    }
    return result;
}

export function sourceHeadingBreak(previous, current, bodyBottom) {
    if (!previous || !current || previous.page.kind !== 'body' || current.page.kind !== 'body') return null;
    // Paint-order underlays can precede text in the block list, even when the
    // illustrations are near the foot of the sheet. Compare physical tops.
    const top = block => Math.min(block.source?.bbox?.[1] ?? Infinity,
        block.captionSource?.bbox?.[1] ?? Infinity, ...(block.images || []).map(im=>im.bbox[1]));
    const ordered = current.blocks.filter(block=>Number.isFinite(top(block))).sort((a,b)=>top(a)-top(b));
    const first = ordered[0];
    if (first?.kind !== 'heading' || !['majorHeading','subheading'].includes(first.source?.roleEvidence?.role)) return null;
    const following = ordered.find(block => block.kind !== 'heading');
    if (following?.kind !== 'paragraph' || !following.text || !following.source?.bbox) return null;
    const boxes = previous.blocks.flatMap(block => bounds(block).map(box => ({bottom:box[3],kind:block.kind})));
    if (!boxes.length) return null;
    const last = boxes.reduce((a,b) => a.bottom >= b.bottom ? a : b);
    if (!['picture','table'].includes(last.kind)) return null;
    const required = following.source.bbox[3] - first.source.bbox[1];
    const headroom = bodyBottom - last.bottom;
    if (!(required > 0 && headroom >= required + first.size)) return null;
    return {from:previous.page.number,to:current.page.number,headroomPt:headroom,headingAndParagraphPt:required};
}

const isOpeningHeading = block => {
    if (!block) return false;
    const role = block.source?.roleEvidence?.role;
    if (block.kind === 'heading' && ['majorHeading', 'subheading'].includes(role)) return true;
    return block.kind === 'paragraph' && role === 'body' && (block.size || 0) >= 11.5 &&
        /^\s*(?:\d+|[가-힣])[.)]\s/u.test(block.text || '');
};

// Picture and title are now separate paragraphs. A heading that fits alone
// under them can be stranded above its first line, even with keepWithNext.
// Keep a genuine source boundary only when the measured group straddles the
// previous frame bottom and fits inside a fresh frame.
export function linkedHeadingBoundary(previous,current,frameTop,frameBottom) {
    if(previous?.page.kind!=='body'||current.page.kind!=='body'||previous.page.number+1!==current.page.number)return null;
    const lineTop=b=>b?.source?.baseline-.85*b?.size;
    const end=b=>Math.max(...bounds(b).map(box=>box[3]));
    const prior=previous.blocks.reduce((last,b)=>!last||end(b)>end(last)?b:last,null);
    if(!prior)return null;
    const last=prior.flowLines?.at(-1)??prior;
    const priorEnd=Number.isFinite(lineTop(last))?Math.max(end(prior),lineTop(last)+reproductionPitch(last.size)):end(prior);
    const room=frameBottom-priorEnd;
    const text=current.blocks.filter(b=>b.text&&Number.isFinite(lineTop(b))).sort((a,b)=>lineTop(a)-lineTop(b));
    const index=text.findIndex(isOpeningHeading), heading=text[index],following=text[index+1];
    if(index<0||following?.kind!=='paragraph'||following.source.titleOwner||heading.vertical||following.vertical)return null;
    // A multi-image title can acquire its owner only when panels are grouped.
    const label=index?text[index-1]:previous.lastFlowBlock??prior;
    if(!label.source?.titleOwner?.imageIds?.length)return null;
    const origin=index?Math.min(lineTop(text[0]),...current.blocks.flatMap(b=>bounds(b).map(box=>box[1]))):frameTop;
    const titleEnd=index?lineTop(label)+reproductionPitch(label.size):frameTop;
    const head=Math.max(lineTop(heading),titleEnd);
    const need=Math.max(head+reproductionPitch(heading.size),lineTop(following))+following.size-origin;
    if(!(room>head-origin&&room<need&&need<=frameBottom-frameTop))return null;
    return {from:previous.page.number,to:current.page.number,headroomPt:room,headingAndParagraphPt:need,
        reason:'linked-picture-title-and-heading'};
}

const hasTightCaptionedBox = (blocks, curLast, frameBottom) => {
    if (frameBottom - curLast.bottom >= 19) return false;
    if (curLast.block.kind === 'table' && (curLast.block.caption || curLast.block.captionSource)) return true;
    const bandPictures = blocks.filter(b => b.kind === 'picture' && b.source?.bbox && curLast.bottom - b.source.bbox[3] <= 75);
    const hasCaption = Boolean(curLast.block.caption || curLast.block.captionSource ||
        /^\s*<\s*(?:그림|표)\s*[\d-]+/u.test(curLast.block.text || ''));
    return hasCaption && (bandPictures.length >= 2 || bandPictures.some(b => (b.images?.length || 0) > 1 || b.labels));
};

const enclosingFrameBox = (bbox, decorations) => {
    if (!Array.isArray(bbox) || !decorations) return null;
    const candidates = [];
    for (const fill of decorations.fills || []) {
        const b = fill?.bbox;
        if (Array.isArray(b) && b.length === 4 && b[0] <= bbox[0] + 1 && b[1] <= bbox[1] + 1 && b[2] >= bbox[2] - 1 && b[3] >= bbox[3] - 1) {
            candidates.push(b);
        }
    }
    const rules = (decorations.rules || []).filter(r => !r.filled);
    const hasRule = (axis, at, start, end) => rules.some(r => r.axis === axis && Math.abs(r.at - at) <= 1 && r.start <= start + 1 && r.end >= end - 1);
    const hTop = rules.filter(r => r.axis === 'h' && r.at <= bbox[1] + 1 && r.start <= bbox[0] + 1 && r.end >= bbox[2] - 1);
    const hBot = rules.filter(r => r.axis === 'h' && r.at >= bbox[3] - 1 && r.start <= bbox[0] + 1 && r.end >= bbox[2] - 1);
    for (const topRule of hTop) {
        for (const botRule of hBot) {
            if (botRule.at <= topRule.at + 4 || botRule.at - topRule.at > 250) continue;
            const left = Math.max(topRule.start, botRule.start), right = Math.min(topRule.end, botRule.end);
            if (left <= bbox[0] + 1 && right >= bbox[2] - 1 && hasRule('v', left, topRule.at, botRule.at) && hasRule('v', right, topRule.at, botRule.at)) {
                candidates.push([left, topRule.at, right, botRule.at]);
            }
        }
    }
    return candidates
        .filter(b => b[3] - b[1] <= 250)
        .sort((a, b) => (a[2] - a[0]) * (a[3] - a[1]) - (b[2] - b[0]) * (b[3] - b[1]))[0] || null;
};

// Readers that do not implement keepWithNext can orphan a leading heading on
// the previous sheet when it fits in remaining headroom while its following
// line or figure does not, or drop an intentional short-page break.
export function keptHeadingBreak(previous, current, frameBottom, decorations = null) {
    if (!previous || !current || previous.page.kind !== 'body' || current.page.kind !== 'body' || !Number.isFinite(frameBottom)) return null;
    const curBoxes = current.blocks.flatMap(block => bounds(block).map(box => ({ bottom: box[3], block })));
    if (!curBoxes.length) return null;
    const curLast = curBoxes.reduce((a, b) => a.bottom >= b.bottom ? a : b);
    if (hasTightCaptionedBox(current.blocks, curLast, frameBottom)) return null;
    const top = block => Math.min(block.source?.bbox?.[1] ?? Infinity,
        block.captionSource?.bbox?.[1] ?? Infinity, ...(block.images || []).map(im => im.bbox[1]));
    const ordered = current.blocks.filter(block => Number.isFinite(top(block))).sort((a, b) => top(a) - top(b));
    const first = ordered[0];
    if (!first?.source?.bbox) return null;
    const boxes = previous.blocks.flatMap(block => bounds(block).map(box => ({ bottom: box[3], kind: block.kind })));
    if (!boxes.length) return null;
    const last = boxes.reduce((a, b) => a.bottom >= b.bottom ? a : b);
    const headroom = frameBottom - last.bottom;
    if (headroom <= 2) return null;
    const firstBottom = first.source.bbox[3] - first.source.bbox[1];
    const frameBox = first.kind === 'paragraph' ? enclosingFrameBox(first.source.bbox, decorations) : null;
    if (frameBox && frameBox[3] - frameBox[1] > headroom && firstBottom <= headroom) {
        return {
            from: previous.page.number,
            to: current.page.number,
            headroomPt: headroom,
            headingAndParagraphPt: frameBox[3] - frameBox[1],
        };
    }
    if (!isOpeningHeading(first)) return null;
    const following = ordered.find(block => block !== first && !isOpeningHeading(block));
    if (!following) return null;
    const keepWholeFollow = following.kind === 'paragraph' && (following.flowLines?.length ?? 1) <= 3;
    const followBottom = following.kind === 'paragraph'
        ? (keepWholeFollow ? following.source?.bbox?.[3] : following.flowLines?.[0]?.source?.bbox?.[3] ?? following.source?.bbox?.[3])
        : Math.max(...bounds(following).map(box => box[3]));
    if (!Number.isFinite(followBottom)) return null;
    const keepRequired = followBottom - first.source.bbox[1] +
        (keepWholeFollow && ['picture', 'table'].includes(last.kind) ? (first.size || 0) : 0);
    const fullFollowingBottom = following.source?.bbox?.[3] ?? followBottom;
    const shortPlateBreak = headroom >= 24 && (['picture', 'table'].includes(last.kind) || headroom >= 50) &&
        fullFollowingBottom - first.source.bbox[1] + (first.size || 0) <= headroom;
    const orphanedKeepBreak = (firstBottom <= headroom || (headroom >= 4 && headroom <= 18)) && keepRequired > headroom;
    if (!shortPlateBreak && !orphanedKeepBreak) return null;
    return {
        from: previous.page.number,
        to: current.page.number,
        headroomPt: headroom,
        headingAndParagraphPt: Math.max(0, keepRequired),
    };
}
