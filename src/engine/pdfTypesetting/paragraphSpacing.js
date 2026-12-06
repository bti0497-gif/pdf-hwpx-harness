import {paragraphRole} from '../paragraphRole.js';
import {nominalPrintSize,printedPitch} from './printedGeometry.js';

const isText = b => b?.text && ['heading','paragraph'].includes(b.kind) && !b.vertical && !b.pairedParagraph &&
    Number.isFinite(b.source?.baseline) && b.size > 0;
const roleOf = b => b.source.roleEvidence?.role || paragraphRole(b.text);
export const significantParagraphGap = (distance, lineHeight) => distance > lineHeight * 1.35;
export function hasFlowingParagraphs({page,blocks}) {
    return page.kind === 'body' || (page.kind === 'divider' &&
        blocks.some(b => isText(b) && roleOf(b) === 'body') &&
        blocks.some(b => isText(b) && ['majorHeading','subheading'].includes(roleOf(b))));
}
const round = n => Math.round(n * 100) / 100;
// Allow 1pt of variation within a PDF's observed spacing band. A singleton
// cannot establish a reusable role style.
const tolerance = 1;
function dominant(values) {
    if (values.length < 2) return 0;
    const sorted = values.slice().sort((a,b) => a-b);
    let first = 0, start = 0, count = 0;
    for (let i=0; i<sorted.length; i++) {
        while (sorted[i]-sorted[first] > 2*tolerance) first++;
        if (i-first+1 > count) { start=first; count=i-first+1; }
    }
    return count < 2 ? 0 : round((sorted[start+Math.floor((count-1)/2)]+sorted[start+Math.floor(count/2)])/2);
}
function observedGap(left,right,prior) {
    if (!isText(left) || !isText(right)) return null;
    const last = left.flowLines?.at(-1) ?? left;
    const step = nominalPrintSize(left.size)*(printedPitch(left,right,prior)?.percent ?? 120)/100;
    const gap = right.source.baseline-last.source.baseline-.85*(right.size-last.size)-step;
    return Number.isFinite(gap) ? round(Math.max(0,gap)) : null;
}

export function learnParagraphSpacing(groups) {
    const self = new Map(), before = new Map(), after = new Map(), transitions = [];
    function sample(map,role,value) {
        if (!map.has(role)) map.set(role,[]);
        map.get(role).push(value);
    }
    for (const group of groups) {
        if (!hasFlowingParagraphs(group)) continue;
        const {blocks}=group;
        // Independently painted pictures can lack a block bbox. Keep their
        // physical position in reading order so their height is never trained
        // as the default distance between two ordinary paragraphs.
        const top = b => b.source?.bbox?.[1] ?? b.images?.[0]?.bbox?.[1] ?? Infinity;
        const order = [...blocks].sort((a,b) => top(a)-top(b));
        for (let i=1; i<order.length; i++) {
            const left=order[i-1], right=order[i], gap=observedGap(left,right,order[i-2]);
            if (gap===null) continue;
            const from=roleOf(left), to=roleOf(right);
            if (from===to) sample(self,from,gap);
            else transitions.push({from,to,gap,heading:left.kind==='heading'});
        }
    }
    const roles = {};
    const defaults = role => roles[role] ??= {before:0,after:0};
    // Within one role the observed space belongs to its trailing margin. At a
    // role change assign only the residual, so two styles never duplicate it.
    for (const [role,values] of self) defaults(role).after=dominant(values);
    for (const {from,to,gap,heading} of transitions)
        if (!heading) sample(before,to,Math.max(0,gap-defaults(from).after));
    for (const [role,values] of before) defaults(role).before=dominant(values);
    for (const {from,to,gap,heading} of transitions)
        if (heading) sample(after,from,Math.max(0,gap-defaults(to).before));
    for (const [role,values] of after) if (values.length>=2) defaults(role).after=dominant(values);
    function resolve(flow) {
        const result = flow.map(() => ({before:null,after:0}));
        for (let i=0; i<flow.length; i++) {
            const right=flow[i];
            if (!isText(right)) continue;
            result[i].style=defaults(roleOf(right));
            if (!i) { result[i].before=0; continue; }
            const left=flow[i-1], gap=observedGap(left,right,flow[i-2]);
            if (gap===null) continue;
            const leading=result[i].style.before, trailing=defaults(roleOf(left)).after;
            if (Math.abs(gap-leading-trailing)<=tolerance) {
                result[i].before=leading;
                result[i-1].after=trailing;
            } else result[i].before=gap;
        }
        return result;
    }
    return {roles,resolve};
}
