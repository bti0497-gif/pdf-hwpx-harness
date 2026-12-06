import {compare} from './reproductionScorecard.js';
import {compareBodyLineEdges,matchingFirstHeading,median,pairedFlowGaps} from './styleFitMeasurement.js';
import {assessHeaderRight,headerRightRegresses,planStyleFit,styleFitResiduals} from './styleFitLoop.js';
import {STYLE_FIT_SCHEMA,validateStyleFitProfile} from './styleFitProfile.js';

const round=value=>Math.round(value*100)/100;
const pageProfile=profile=>profile?.page??{};
const anchors=new Set(['paragraph','heading','textRegion','table','picture','caption','graph']);
const objectKinds=['paragraph','heading','textRegion','table','cell','picture','graph','caption'];
const stages=['sheet','margins','furniture','objects','typography','final'];
const lockedMarkKeys=['page.width','page.height','page.headerRule','page.footerRule'];
export const printedHeaderLimitPt=.5;

export function printedHeaderClearance(source,printed){
    const rows=printed.pages??[];
    const pages=rows.flatMap(row=>row.headerEdges?[{
        page:row.page,printedNumber:row.printedNumber??null,...row.headerEdges
    }]:[]);
    const exceeded=pages.filter(row=>row.textRight-row.bandRight>printedHeaderLimitPt).map(row=>row.page);
    const invalid=pages.filter(row=>!Number.isFinite(row.textRight)||!Number.isFinite(row.bandRight)).map(row=>row.page);
    const missing=(source.pages??[]).filter(row=>row.headerEdges).filter(row=>{
        const candidates=row.printedNumber==null?pages.filter(page=>page.page===row.page):
            pages.filter(page=>page.printedNumber===row.printedNumber);
        return candidates.length!==1;
    }).map(row=>row.page);
    return {limitPt:printedHeaderLimitPt,pages,exceeded,missing,invalid,
        passed:exceeded.length===0&&missing.length===0&&invalid.length===0};
}

export function decidePrintedAdoption(candidate,previous,reference){
    if(!candidate||candidate.header?.passed!==true)return 'printHeaderFailed';
    if(candidate.printedPages!==reference)return 'printPagination';
    if(candidate.contentDefects!==0)return 'printContentDefects';
    if(previous?.header?.exceeded?.length>0)return 'replacesOverflowingPrint';
    if(previous&&candidate.score<previous.score)return 'scorecard';
    return 'accepted';
}

export function lockedPrintGeometry(residuals){
    const result=lockedMarkKeys.map(key=>{
        const measurement=residuals.find(row=>row.key===key);
        const residual=measurement?.residual??null;
        return {key,residual,passed:Number.isFinite(residual)&&Math.abs(residual)<=2};
    });
    const overflow=residuals.find(row=>row.key==='page.headerBandOverflow');
    if(overflow)result.push({key:overflow.key,residual:overflow.residual,
        passed:Number.isFinite(overflow.draft)&&overflow.draft<=printedHeaderLimitPt});
    return result;
}

function sample(pages,key){
    const evidence=pages.map(page=>({page:page.page,value:page.features[key]?.value}))
        .filter(row=>Number.isFinite(row.value));
    return evidence.length?{key,value:round(median(evidence.map(row=>row.value))),evidence}:null;
}

const prose=kind=>kind==='body'||kind==='rasterText';
const continuingBody=page=>page?.bodyEdges?.status==='body'&&!page.chapterOpening;

function continuingBodyFrame(source,baseline){
    const current=pageProfile(baseline.applied);
    if(!current.margins||![current.headerOffset,current.footerOffset].every(Number.isFinite))return null;
    const printed=Map.groupBy(baseline.measurement.pages.filter(page=>page.printedNumber!=null),page=>page.printedNumber);
    const paired=page=>{
        const matches=printed.get(page.printedNumber);
        return matches?.length===1?matches[0]:null;
    };
    const running=source.pages.filter(continuingBody);
    const openings=running.flatMap(page=>{
        const {firstBlock,firstLine}=page.bodyEdges,header=page.headerBoundary?.y;
        return prose(firstBlock?.kind)&&firstLine&&Number.isFinite(header)?
            [{page:page.page,value:firstLine.y,header,gap:firstLine.y-header}]:[];
    });
    const common=openings.map(row=>openings.filter(other=>Math.abs(row.header-other.header)<=2&&
        Math.abs(row.gap-other.gap)<=2)).sort((a,b)=>b.length-a.length)[0]??[];
    if(common.length<3||common.length*2<openings.length)return null;
    const calibrated=common.flatMap(row=>{
        const draft=paired(running.find(page=>page.page===row.page));
        const {firstLine,firstBlock}=draft?.bodyEdges??{};
        if(!draft?.paperBodyFrame||!firstLine||!prose(firstBlock?.kind)||
            !Number.isFinite(draft.headerBoundary?.y)||Math.abs(draft.headerBoundary.y-row.header)>2)return [];
        return [{...row,draft:firstLine.y,frame:draft.paperBodyFrame.top,inkInset:firstLine.y-draft.paperBodyFrame.top}];
    });
    if(calibrated.length<2)return null;
    const top=round(median(common.map(row=>row.value))-median(calibrated.map(row=>row.inkInset)));
    const last=running.flatMap(page=>{
        const {lastBlock,lastLine}=page.bodyEdges;
        return prose(lastBlock?.kind)&&lastLine&&lastLine.y>page.height*.8&&Number.isFinite(page.footerBoundary)?
            [{page:page.page,value:lastLine.y,footer:page.footerBoundary}]:[];
    });
    if(last.length<2)return null;
    const footer=median(last.map(row=>row.footer)),pitch=source.features?.['body.pitch']?.value??18;
    const nearFooter=last.filter(row=>Math.abs(row.footer-footer)<=2);
    if(nearFooter.length<2)return null;
    const deepest=Math.max(...nearFooter.map(row=>row.value));
    const full=nearFooter.filter(row=>deepest-row.value<=pitch);
    const clearance=median(running.flatMap(page=>{
        const draft=paired(page);
        const gap=draft?.footerBoundary-draft?.paperBodyFrame?.bottom;
        return Number.isFinite(gap)&&gap>=2&&gap<=pitch?[gap]:[];
    }));
    const limit=Math.min(footer-2,deepest+pitch);
    if(full.length<2||clearance===null||limit<deepest+1)return null;
    const bottom=round(Math.min(limit,Math.max(deepest+1,footer-clearance)));
    const height=median(running.map(page=>page.height));
    const headerOffset=round(top-current.margins.top),bottomMargin=round(height-bottom-current.footerOffset);
    if(headerOffset<0||bottomMargin<0)return null;
    const chapterOpening=source.pages.flatMap(page=>{
        if(!page.chapterOpening)return [];
        const draft=paired(page),value=page.bodyEdges?.firstBlock?.y;
        if(!draft?.paperBodyFrame||!Number.isFinite(value)||!Number.isFinite(draft.bodyEdges?.firstBlock?.y)||
            Math.abs(draft.bodyEdges.firstBlock.y-value)>2)return [];
        return [{page:page.page,value,draft:draft.bodyEdges.firstBlock.y,frame:draft.paperBodyFrame.top}];
    });
    return {top,bottom,topEvidence:calibrated,bottomEvidence:full,
        bottomInterval:[round(deepest+1),round(limit)],nativeFooterClearance:round(clearance),
        headerOffset,bottomMargin,chapterOpening,
        openingHeaderOffset:chapterOpening.length?round(median(chapterOpening.map(row=>row.frame))-current.margins.top):null};
}

export function sourceStyleGeometry(source){
    const size=Object.fromEntries(['width','height'].map(key=>[key,sample(source.pages,`page.${key}`)]));
    for(const key of ['width','height']) {
        if(size[key]?.evidence.some(row=>Math.abs(row.value-size[key].value)>2))size[key]=null;
    }
    const occupied=source.pages.filter(page=>page.bodyEnvelope&&Number.isFinite(page.bodyMarginTop)&&
        page.bodyEnvelope.count>=8&&page.bodyEnvelope.bottom-page.bodyMarginTop>=.60*page.height);
    // A page can have a long body and still end a full paragraph early. Use the
    // lower edge reached by the densest pages, allowing one source line of play.
    const lowest=Math.max(...occupied.map(page=>page.bodyEnvelope.bottom));
    const linePitch=source.features?.['body.pitch']?.value??18;
    const full=occupied.filter(page=>lowest-page.bodyEnvelope.bottom<=linePitch*1.25);
    const slots={top:['bodyMarginTop'],bottom:['bodyBottom'],left:['bodyFrameLeft','leftVisible'],right:['bodyFrameRight','rightVisible']};
    const edges=Object.fromEntries(Object.entries(slots).map(([key,fields])=>[key,fields
        .map(field=>sample(full,`page.${field}`)).find(field=>field?.evidence.length>=2)??null]));
    const marks={header:sample(source.pages,'page.headerRule'),footer:sample(source.pages,'page.footerRule')};
    return {size,edges,marks,fullBodyPages:full.map(page=>page.page)};
}

function move(path,field,observed,value){
    return {key:field.key,field:path,before:observed,after:round(value),evidence:field.evidence,
        source:field.value,residual:null};
}
function changesFor(stage,geometry,work){
    const current=pageProfile(work.applied);
    if(stage==='sheet')return Object.entries(geometry.size).flatMap(([key,field])=>
        field&&Number.isFinite(current[key])?[move(`page.${key}`,field,current[key],field.value)]:[]);
    if(stage==='margins'&&geometry.continuing){
        const frame=geometry.continuing;
        const targets=[move('page.headerOffset',{key:'page.frameTop',value:frame.top,evidence:frame.topEvidence},current.headerOffset,frame.headerOffset),
            move('page.margins.bottom',{key:'page.frameBottom',value:frame.bottom,evidence:frame.bottomEvidence},current.margins.bottom,frame.bottomMargin)];
        if(frame.openingHeaderOffset!==null)targets.push(move('page.openingHeaderOffset',
            {key:'page.chapterOpeningFrame',value:frame.chapterOpening[0].frame,evidence:frame.chapterOpening},
            current.openingHeaderOffset??null,frame.openingHeaderOffset));
        return targets;
    }
    if(stage==='margins')return Object.entries(geometry.edges).flatMap(([key,field])=>{
        if(!field||!Number.isFinite(current.margins?.[key]))return [];
        // The HWPX body frame includes two reserved furniture distances. A PDF
        // supplies their combined printable frame, so freeze the measured mark
        // distances as the decomposition basis before assigning offsets.
        const mark=key==='top'?geometry.marks.header:key==='bottom'?geometry.marks.footer:null;
        const raw=mark?Math.min(field.value,mark.value):field.value;
        return [move(`page.margins.${key}`,field,current.margins[key],raw)];
    });
    return Object.entries(geometry.marks).flatMap(([key,rule])=>{
        const side=key==='header'?'top':'bottom',field=geometry.edges[side];
        if(!rule||!field||!Number.isFinite(current.margins?.[side])||!Number.isFinite(current[`${key}Offset`]))return [];
        const distance=geometry.continuing?current[`${key}Offset`]:Math.max(0,field.value-current.margins[side]);
        return [move(`page.${key}Offset`,rule,current[`${key}Offset`],distance)];
    });
}
function readPath(object,path){return path.split('.').reduce((value,key)=>value?.[key],object);}
function writePath(profile,path,value){
    const keys=path.split('.');
    let nested=profile;
    for(const key of keys.slice(0,-1))nested=nested[key]??={};
    nested[keys.at(-1)]=value;
}
function applied(changes,work){
    return changes.every(change=>{
        const observed=readPath(work.applied,change.field);
        return Number.isFinite(change.after)?
            Number.isFinite(observed)&&Math.abs(observed-change.after)<=.12:observed===change.after;
    });
}
function markError(measurement,targets){
    const errors=targets.map(change=>{
        const observed=measurement.features[change.key]?.value;
        return Number.isFinite(observed)? Math.abs(observed-change.source):null;
    });
    return errors.includes(null)?null:errors;
}
function measuredResiduals(record,measurement){
    for(const change of record.residuals){
        const actual=measurement.features[change.key]?.value;
        change.residual=Number.isFinite(actual)?round(actual-change.source):null;
    }
}

function printedFrameResiduals(record,measurement){
    const frames=measurement.pages.filter(continuingBody).map(page=>page.paperBodyFrame).filter(Boolean);
    const chapter=measurement.pages.filter(page=>page.chapterOpening).map(page=>page.paperBodyFrame?.top);
    for(const row of record.residuals){
        const values=row.key==='page.chapterOpeningFrame'?chapter:
            frames.map(frame=>frame[row.key==='page.frameTop'?'top':'bottom']);
        row.rendered=values.filter(Number.isFinite).map(value=>round(value-row.source));
        row.residual=median(row.rendered);
    }
    return record.residuals.every(row=>row.rendered.length&&row.rendered.every(value=>Math.abs(value)<=2));
}
function inventoryOf(candidate){
    const harness=candidate.review?.harness;
    const counts=harness?.objectCorrespondence?.counts??harness?.counts??{};
    const rows=[];
    for(const kind of objectKinds){
        const item=counts[kind];
        if(!item?.expected&&!item?.unexpected)continue;
        rows.push({kind,expected:item.expected,linked:item.linked??0,
            missing:item.missing??0,duplicate:item.duplicate??0,unconfirmed:(item.unconfirmed??0)+(item.uneditable??0),
            unexpected:item.unexpected??0});
    }
    const items=candidate.review?.inventory?.items;
    const identity=items?JSON.stringify(items.map(i=>[i.itemId,i.kind,i.facts?.expectedOwnerId??i.ownerId])):null;
    const errors=rows.reduce((total,row)=>total+row.missing+row.duplicate+row.unconfirmed+row.unexpected,0);
    const locked=!!identity&&rows.length>0&&rows.every(row=>row.expected===row.linked&&
        row.missing===0&&row.duplicate===0&&row.unconfirmed===0&&row.unexpected===0);
    return {rows,identity,errors,locked};
}

export function bodyBoundaryFit(source,candidate,flowing=true){
    const measurement=candidate.measurement;
    const visual=candidate.review?.harness?.visual?.find(report=>report.renderer.startsWith('RHWP'));
    const items=new Map(candidate.review?.inventory?.items?.map(item=>[item.itemId,item]));
    const locations=(candidate.bodyLocations??visual?.locations??[])
        .filter(row=>anchors.has(row.kind)&&row.status==='located'&&!items.get(row.id)?.facts?.area);
    const pages=Map.groupBy(measurement.pages?.filter(page=>page.printedNumber!=null)??[],page=>page.printedNumber);
    const evidence=(source.pages??[]).filter(page=>page.bodyEdges? page.bodyEdges.status==='body':
        Number.isFinite(page.bodyMarginTop)).map(page=>{
        const matches=pages.get(page.printedNumber);
        const print=matches?.length===1?matches[0]:null;
        const from=locations.filter(row=>row.source.page===page.page);
        const destinations=row=>row.output.fragments?.map(fragment=>fragment.page)??[row.output.page];
        const out=from.some(row=>destinations(row).some(number=>number!==print?.page));
        const incoming=locations.some(row=>row.source.page!==page.page&&destinations(row).includes(print?.page));
        const alignment=!print?'unverified':out||incoming?'reflow':from.length>=3||!flowing?'same':'unverified';
        const matched=compareBodyLineEdges(page,print,alignment==='same');
        const top=matched?matched.top:Number.isFinite(page.bodyMarginTop)&&Number.isFinite(print?.bodyMarginTop)
            ? round(print.bodyMarginTop-page.bodyMarginTop):null;
        const bottom=matched?matched.bottom:alignment==='same'&&page.bodyEnvelope&&print?.bodyEnvelope
            ? round(print.bodyEnvelope.bottom-page.bodyEnvelope.bottom):null;
        return {page:page.page,draftPage:print?.page??null,alignment,top,bottom,
            sourceEdges:page.bodyEdges,draftEdges:print?.bodyEdges};
    });
    const topMissing=evidence.filter(row=>row.top===null).length;
    const bottomMissing=evidence.filter(row=>row.alignment==='same'&&row.bottom===null).length;
    const unverified=evidence.filter(row=>row.alignment==='unverified').length;
    const misses=evidence.reduce((n,row)=>n+Number(row.top!==null&&Math.abs(row.top)>2)+
        Number(row.bottom!==null&&Math.abs(row.bottom)>2),0);
    const error=evidence.reduce((n,row)=>n+Math.abs(row.top??0)+Math.abs(row.bottom??0),0);
    return {evidence,topMissing,bottomMissing,unverified,misses,error};
}

export function compareBodyBoundaryChanges(before, after){
    const nextPages=new Map(after.evidence.map(row=>[row.page,row]));
    let lost=0,previousError=0,nextError=0;
    for(const row of before.evidence){
        const next=nextPages.get(row.page);
        for(const side of ['top','bottom']){
            if(!Number.isFinite(row[side]))continue;
            if(!Number.isFinite(next?.[side])){lost++;continue;}
            previousError+=Math.abs(row[side]);
            nextError+=Math.abs(next[side]);
        }
    }
    // Reflow can make previously ineligible bottom edges measurable. Keep their
    // own ±2 pt results, but compare distance on the same measured edges.
    const totalError=[round(previousError),round(nextError)];
    return {lost,totalError,preserved:lost===0&&after.misses<=before.misses&&totalError[1]<=totalError[0]};
}

function lockTypography(record,source,candidate,reference,upstream,flowing){
    record.boundaries=bodyBoundaryFit(source,candidate,flowing);
    record.pageCount=candidate.measurement.pageCount;
    const {topMissing,bottomMissing,unverified,misses}=record.boundaries;
    record.locked=upstream&&record.pageCount===reference&&topMissing+bottomMissing+unverified+misses===0;
    record.status=record.locked?'locked':'held';
    record.reason=record.locked?null:'typographyRequiresVerification';
}

function frameCandidateEligible(geometry,stages,typography,reference){
    if(!geometry.continuing||!stages.slice(0,4).every(stage=>stage.locked)||typography.pageCount!==reference)return false;
    const measured=new Map(typography.boundaries.evidence.map(row=>[row.page,row.top]));
    return geometry.continuing.topEvidence.every(row=>Number.isFinite(measured.get(row.page))&&Math.abs(measured.get(row.page))<=2);
}

function boundarySpacing(source,current,boundaries,fixed){
    const draft=new Map(current.measurement.pages.map(page=>[page.page,page]));
    const originals=new Map(source.pages.map(page=>[page.page,page]));
    const pairs=new Map();
    for(const row of boundaries.evidence.filter(row=>row.alignment==='same')){
        const original=originals.get(row.page),candidate=draft.get(row.draftPage);
        for(const {role,side,source,draft,delta} of pairedFlowGaps(original,candidate)){
            if(Math.abs(delta)>12)continue;
            const key=`${role}.${side}`;
            if(!pairs.has(key))pairs.set(key,[]);
            pairs.get(key).push({page:row.page,source,draft,delta});
        }
        for(const role of ['caption','tableCaption']){
            const key=`${role}.objectGap`,a=original?.features[key]?.value,b=candidate?.features[key]?.value;
            if(!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a-b)>12)continue;
            if(!pairs.has(key))pairs.set(key,[]);
            pairs.get(key).push({page:row.page,source:a,draft:b,delta:round(a-b)});
        }
    }
    const choices=[...pairs].flatMap(([key,rows])=>{
        const delta=median(rows.map(row=>row.delta));
        if(Math.abs(delta)<=2)return [];
        const evidence=rows.filter(row=>Math.sign(row.delta)===Math.sign(delta)&&Math.abs(row.delta-delta)<=3);
        if(new Set(evidence.map(row=>row.page)).size<3||evidence.length*2<rows.length)return [];
        const [role,side]=key.split('.');
        if(side==='after'&&delta<0)return [];
        if(side!=='objectGap'&&fixed.roles?.[role]?.[side==='before'?'spaceBefore':'spaceAfter']!=null)return [];
        const knob={before:'gapBeforeAdjustment',after:'gapAfterAdjustment',objectGap:'captionGap'}[side];
        const before=current.applied.roles?.[role]?.[knob]??(side==='objectGap'?null:0);
        if(before===null)return [];
        const after=round(Math.min(side==='objectGap'?72:4,Math.max(side==='objectGap'?0:-4,before+Math.max(-4,Math.min(4,delta)))));
        return before===after?[]:[{key,field:`roles.${role}.${knob}`,before,after,evidence,delta}];
    }).sort((a,b)=>b.evidence.length-a.evidence.length||Math.abs(b.delta)-Math.abs(a.delta));
    const leading=['majorHeading','subheading'].flatMap(role=>{
        const evidence=boundaries.evidence.flatMap(row=>{
            const a=row.sourceEdges?.firstBlock,b=row.draftEdges?.firstBlock;
            const delta=a?.y-b?.y;
            return row.alignment==='same'&&a?.role===role&&b?.role===role&&delta>2&&delta<=16?
                [{page:row.page,source:a.y,draft:b.y,delta:round(delta),
                    corroborated:Number.isFinite(row.top)&&Math.abs(row.top+delta)<=2&&
                        matchingFirstHeading(originals.get(row.page),draft.get(row.draftPage))}]:[];
        });
        return (evidence.length>=3||evidence.some(row=>row.corroborated))&&!fixed.roles?.[role]?.preserveLeadingAtPageStart?
            [{key:`${role}.pageStart`,field:`roles.${role}.preserveLeadingAtPageStart`,before:false,after:true,evidence}]:[];
    });
    const change=choices[0]??leading[0];
    if(!change)return {profile:fixed,changes:[]};
    const profile=structuredClone(fixed);
    writePath(profile,change.field,change.after);
    return {profile,changes:[change]};
}

const measuredRoleFields=[
    ['tableBody.trackingHangul','spacing'],
    ['body.trackingHangul','spacing'],
    ['caption.trackingHangul','spacing'],
    ['body.paragraphGap','gapBeforeAdjustment'],
    ['body.rightInset','ratio'],
    ['tableBody.widthdigit','ratio']
];

function compareRolePlacement(source,current,trial){
    if(!current.bodyLocations||!trial.bodyLocations)return null;
    const originalPages=new Map(source.pages.map((page,index)=>[page.page,index+1]));
    const placed=candidate=>new Map(candidate.bodyLocations.flatMap(row=>{
        const point=row.output.placement;
        if(!point?.every(Number.isFinite)||!row.source.bbox?.every(Number.isFinite)||
            row.output.page!==originalPages.get(row.source.page))return [];
        return [[row.id,Math.hypot(point[0]-row.source.bbox[0],point[1]-row.source.bbox[1])]];
    }));
    const before=placed(current),after=placed(trial);
    const common=[...before.keys()].filter(id=>after.has(id));
    if(before.size<8)return null;
    const mean=values=>common.reduce((total,id)=>total+values.get(id),0)/common.length;
    const previous=common.length?round(mean(before)):null,next=common.length?round(mean(after)):null;
    return {samples:common.length,matchedBefore:before.size,matchedAfter:after.size,before:previous,after:next,
        worsened:common.length<before.size||next>previous+.05};
}

function measuredRoleTrial(source, current, fixed, key,field) {
    const residuals=styleFitResiduals(source,current.measurement);
    const row=residuals.find(item=>item.key===key);
    if(row?.residual==null)return {reason:'unmeasuredRole'};
    if(Math.abs(row.residual)<=row.tolerance)return {reason:'roleWithinTolerance'};
    if(Math.min(row.sourceSamples,row.draftSamples)<(key==='body.rightInset'?3:5))return {reason:'unmeasuredRole'};
    const role=key.split('.')[0], styles=current.applied.roles?.[role];
    let before=styles?.[field],after;
    if(field==='spacing'){
        const target=Math.round(row.draft+row.residual);
        after=Math.max(-50,Math.min(50,before+Math.max(-8,Math.min(8,target-before))));
    }else if(key==='body.paragraphGap'){
        if(fixed.roles?.body?.spaceBefore!=null||fixed.roles?.body?.spaceAfter!=null)return {reason:'explicitParagraphSpacing'};
        before??=0;
        after=round(Math.max(-4,Math.min(4,before+row.residual)));
    }else{
        const width=current.measurement.features?.['page.width']?.value;
        if(!Number.isFinite(width))return {reason:'unmeasuredRole'};
        const difference=key==='body.rightInset'?-100*row.residual/(width*.65):100*row.residual/row.draft;
        after=Math.round(Math.max(50,Math.min(200,before+Math.max(-2,Math.min(2,difference)))));
    }
    if(!Number.isFinite(before)||!Number.isFinite(after)||before===after)return {reason:'noRoleAdjustment'};
    const change={key,field:`roles.${role}.${field}`,before,after};
    const profile=structuredClone(fixed);
    writePath(profile,change.field,change.after);
    return {profile,change,before:row};
}

function measuredOcrTrackingRetry(source,current,role){
    if(role.profile.keepOcrRowBreaks||role.change.after>=role.change.before||
        !current.review?.inventory?.items?.some(item=>item.facts?.readingOrigin?.kind==='ocr'))return null;
    const residuals=styleFitResiduals(source,current.measurement);
    const gap=residuals.find(row=>row.key==='body.paragraphGap');
    const right=residuals.find(row=>row.key==='body.rightInset');
    const fitRight=(right?.sourceSamples??0)>=3&&Math.abs(right.residual)>right.tolerance;
    const fixedStartsWithoutRight=role.profile.preserveSourcePageStarts&&right?.residual==null;
    if(Math.abs(gap?.residual)>gap?.tolerance||!fitRight&&!fixedStartsWithoutRight)return null;
    // Avoid moving OCR words to the preceding line when the paragraph spacing is already right.
    const keep={key:'body.rowBreaks',field:'keepOcrRowBreaks',before:false,after:true};
    const before=fitRight?{...role.before,related:[right]}:role.before;
    return {profile:{...role.profile,keepOcrRowBreaks:true},changes:[role.change,keep],before};
}

function measuredOcrBodyTrial(source,current,fixed,adjustFlow=false){
    const style=current.applied.roles?.body;
    if(!style||fixed.keepOcrRowBreaks||fixed.roles?.body?.spaceBefore!=null||fixed.roles?.body?.spaceAfter!=null||
        !Number.isFinite(style.spacing)||!(style.lineSpacing>0)||
        !current.review?.inventory?.items?.some(item=>item.facts?.readingOrigin?.kind==='ocr'))return null;
    const residuals=styleFitResiduals(source,current.measurement);
    const rows=['body.trackingHangul','body.paragraphGap','body.rightInset'].map(key=>residuals.find(row=>row.key===key));
    if(rows.some(row=>row?.residual==null||row.sourceSamples<5||Math.abs(row.residual)<=row.tolerance))return null;
    const [tracking,gap,right]=rows;
    if(tracking.residual>=0||gap.residual>=0)return null;
    // Use the nearest tracking value within tolerance and a half-point step for
    // the measured paragraph gap. Restore one pitch percentage point after tightening.
    const spacing=style.spacing-Math.ceil(-tracking.residual-tracking.tolerance);
    const gapBefore=style.gapBeforeAdjustment??0;
    const spacingScale=style.flowSpacingScale??1;
    const extraGap=adjustFlow?gap.tolerance*3/8:0;
    const pitchPoints=adjustFlow?1.5:1;
    const gapAfter=Math.max(-4,gapBefore-Math.round(2*(-gap.residual-.75*gap.tolerance))/2-extraGap);
    const scaleAfter=Math.ceil(1000*spacingScale*(1+pitchPoints/style.lineSpacing))/1000;
    if(spacing< -50||scaleAfter>1.1||gapAfter===gapBefore)return null;
    const profile=structuredClone(fixed);
    const changes=[
        {key:tracking.key,field:'roles.body.spacing',before:style.spacing,after:spacing},
        {key:gap.key,field:'roles.body.gapBeforeAdjustment',before:gapBefore,after:gapAfter},
        {key:'body.pitch',field:'roles.body.flowSpacingScale',before:spacingScale,after:scaleAfter},
        {key:'body.rowBreaks',field:'keepOcrRowBreaks',before:false,after:true}
    ];
    for(const change of changes)writePath(profile,change.field,change.after);
    return {profile,changes,before:{...tracking,related:[gap,right]}};
}

function preservedOcrBodyEdges(current,fixed,gap,right){
    if(fixed.keepOcrRowBreaks||!gap.change||!right.change||
        !current.review?.inventory?.items?.some(item=>item.facts?.readingOrigin?.kind==='ocr'))return null;
    const gapNearest=Math.max(0,Math.abs(gap.before.residual)-gap.before.tolerance+.5);
    const afterGap=round(gap.change.before+Math.sign(gap.before.residual)*Math.min(gapNearest,
        Math.abs(gap.change.after-gap.change.before)));
    const changes=[{...gap.change,after:afterGap},right.change,
        {key:'body.rowBreaks',field:'keepOcrRowBreaks',before:false,after:true}];
    const profile=structuredClone(fixed);
    for(const change of changes)writePath(profile,change.field,change.after);
    return {profile,changes,before:{...right.before,related:[gap.before]}};
}

function judgeFitScore(baseline,candidate){
    if(!candidate?.score)return null;
    const verdict=compare(baseline.score,candidate.score);
    return {verdict,better:verdict.verdict==='better'&&candidate.score.total>baseline.score.total&&
        !(candidate.score.metrics.position?.quality<baseline.score.metrics.position?.quality)};
}

export function compareVerifiedFit(prior,candidate,expectedPages){
    if(!prior||!candidate||typeof prior.total!=='number'||prior.metrics?.pagination?.pageCount!==expectedPages||
        candidate.metrics?.pagination?.pageCount!==expectedPages||!Array.isArray(prior.pages)||
        !prior.critical||!prior.preservation)return null;
    const result=judgeFitScore({score:prior},{score:candidate});
    return result.better||result.verdict.verdict==='same'&&prior.draftSha256===candidate.draftSha256&&prior.total===candidate.total
        ?result.verdict:null;
}

async function compareEquivalentBodyFit(prior,candidate,reference,source,attempts,measurePriorTypography,priorPrintCompatible){
    const preserved=attempts.find(attempt=>attempt.relatedRoleResiduals?.some(row=>row.key==='body.rightInset')&&
        attempt.changes.some(change=>change.field==='keepOcrRowBreaks')&&
        attempt.changes.every(change=>['roles.body.spacing','keepOcrRowBreaks','roles.body.printCompatibleTracking'].includes(change.field)));
    const printCompatible=!priorPrintCompatible&&preserved?.changes.some(change=>change.field==='roles.body.printCompatibleTracking');
    if(!measurePriorTypography||prior?.total!==candidate.score.total||prior?.draftSha256===candidate.score.draftSha256||
        prior?.metrics?.pagination?.pageCount!==reference||candidate.score.metrics.pagination?.pageCount!==reference||
        !preserved)return null;
    const verdict=compare(prior,candidate.score);
    if(verdict.verdict!=='same'||Object.entries(prior.metrics).some(([key,metric])=>
        Number.isFinite(metric?.quality)&&!(candidate.score.metrics[key]?.quality>=metric.quality)))return null;
    const priorRows=styleFitResiduals(source,await measurePriorTypography());
    const nextRows=styleFitResiduals(source,candidate.measurement);
    const keys=['body.trackingHangul','body.rightInset'];
    const improvements=[];
    for(const key of keys){
        const before=priorRows.find(row=>row.key===key),after=nextRows.find(row=>row.key===key);
        const minimum=key==='body.rightInset'?3:6;
        if(!Number.isFinite(before?.residual)||!Number.isFinite(after?.residual)||before.sourceSamples<minimum||
            after.sourceSamples<Math.max(minimum,Math.ceil(before.sourceSamples*.8))||
            (!printCompatible&&Math.abs(before.residual)<=before.tolerance)||Math.abs(after.residual)>after.tolerance||
            (printCompatible&&Math.abs(after.residual)>Math.abs(before.residual)+.05))return null;
        improvements.push({key,before:before.residual,after:after.residual});
    }
    return {previousSha256:prior.draftSha256,candidateSha256:candidate.score.draftSha256,improvements,
        ...(printCompatible?{printCompatible:true}:{})};
}

export async function runLockedStyleFit({source,baseline,startingDraft=baseline,requested,probe,verifyObjects,measureTypography,score,verifyPrint,
    priorVerifiedScore,measurePriorTypography,priorPrintCompatible,countEquivalentUnitRepairs,diagnosticStages=false,flowing,signal,onProgress}){
    const fixed=requested?structuredClone(requested):{schema:STYLE_FIT_SCHEMA};
    const geometry=sourceStyleGeometry(source), reports=[];
    geometry.continuing=continuingBodyFrame(source,startingDraft);
    let started=performance.now();
    const begin=stage=>{
        signal?.throwIfAborted();
        if(reports.length)reports.at(-1).elapsedMs=Math.round(performance.now()-started);
        started=performance.now();
        onProgress?.({stage:`style-fit-${stage}`,current:stages.indexOf(stage)+1,total:stages.length});
        const record={stage,status:'held',locked:false,attempts:[]};
        reports.push(record);return record;
    };
    let work=startingDraft, geometryChanged=false;
    for(const stage of stages.slice(0,3)){
        const record=begin(stage),targets=changesFor(stage,geometry,work);
        const preceding=reports.slice(0,-1).every(row=>row.locked);
        const runningMargins=stage==='margins'&&geometry.continuing;
        const tolerance=runningMargins ? .005 : stage==='sheet' ? 1 : .12;
        const changes=targets.filter(change=>!Number.isFinite(change.before)||Math.abs(change.after-change.before)>tolerance);
        record.residuals=targets;
        measuredResiduals(record,work.measurement);
        const required=runningMargins?2+Number(geometry.continuing.openingHeaderOffset!==null):stage==='margins'?4:2;
        if(targets.length!==required){record.reason='sourceGeometryUnavailable';continue;}
        if(!changes.length){
            const known=runningMargins?(printedFrameResiduals(record,work.measurement)?[]:null):
                stage==='margins'?[]:markError(work.measurement,targets);
            record.locked=preceding&&known!==null&&known.every(error=>error<=2);
            record.status=record.locked?'withinTolerance':'held';
            record.reason=record.locked?null:!preceding?'stageUnconfirmed':'sourceGeometryUnconfirmed';
            if(record.locked)for(const change of targets){
                change.after=change.before;
                writePath(fixed,change.field,change.after);
            }
            continue;
        }
        const profile=structuredClone(fixed);
        const overrides=runningMargins?changes:targets;
        for(const change of overrides)writePath(profile,change.field,change.after);
        try{validateStyleFitProfile(profile);}
        catch{record.reason='invalidGeometry';continue;}
        const candidate=await probe(profile);
        const attempt={accepted:false,reason:'profileNotApplied',beforeScore:null,afterScore:null,changes};
        record.attempts.push(attempt);
        if(!candidate||!applied(targets,candidate)||runningMargins&&targets.some(change=>
            Math.abs(readPath(candidate.applied,change.field)-change.after)>.005)||!applied(reports.slice(0,-1)
            .filter(row=>row.locked&&row.residuals).flatMap(row=>row.residuals),candidate)){
            record.reason=attempt.reason;continue;
        }
        measuredResiduals(record,candidate.measurement);
        if(runningMargins&&!printedFrameResiduals(record,candidate.measurement)){
            record.reason=attempt.reason='sourceGeometryUnconfirmed';continue;
        }
        if(stage==='sheet'&&(!markError(candidate.measurement,targets)||
            markError(candidate.measurement,targets).some(error=>error>2))){
            record.reason=attempt.reason='sourceGeometryUnconfirmed';continue;
        }
        if(stage==='furniture'){
            const before=markError(work.measurement,targets),after=markError(candidate.measurement,targets);
            record.geometryErrors={before,after};
            if(!after||after.some(value=>value>2)){
                record.reason=attempt.reason='noGeometryImprovement';continue;
            }
        }
        for(const change of overrides)writePath(fixed,change.field,change.after);
        Object.assign(attempt,{accepted:preceding,reason:preceding?'geometryLocked':'stageUnconfirmed'});
        Object.assign(record,{locked:preceding,status:preceding?'locked':'held',reason:preceding?null:'stageUnconfirmed'});
        work=candidate;
        geometryChanged=true;
    }
    const objects=begin('objects');
    const needsRewrite=geometryChanged||!startingDraft.review?.inventory;
    let working=needsRewrite?await (verifyObjects??score)(fixed):startingDraft;
    const objectMatch=working?inventoryOf(working):null;
    Object.assign(objects,{locked:objectMatch?.locked===true,status:objectMatch?.locked?'locked':'held',
        reason:objectMatch?.locked?null:'objectCorrespondencePending',inventory:objectMatch?.rows??[]});
    const typography=begin('typography');
    const reference=baseline.score.pages.length;
    const measureBody=measureTypography??score;
    let appliedProfile=fixed;
    if(working&&!working.measurement&&(diagnosticStages||reports.slice(0,4).every(stage=>stage.locked)))working=await measureBody(fixed,working);
    if(!working?.measurement){
        typography.reason='stageUnconfirmed';
        typography.boundaries=bodyBoundaryFit(source,baseline,flowing);
        typography.pageCount=baseline.measurement.pageCount;
        working=null;
    }
    let current=working;
    const frameDraft=geometry.continuing?working:null;
    if(current){
        const inventory=inventoryOf(current);
        if(objects.locked&&(!inventory.locked||inventory.identity!==objectMatch.identity)){
            Object.assign(objects,{locked:false,status:'held',reason:'objectCorrespondencePending',inventory:inventory.rows});
        }
        let measured=bodyBoundaryFit(source,current,flowing);
        let proposal=structuredClone(fixed), changes=[];
        if(geometry.continuing){
            ({profile:proposal,changes}=boundarySpacing(source,current,measured,fixed));
        }else{
            const residuals=styleFitResiduals(source,current.measurement);
            for(const role of ['headings','body','table','figures']){
                const next=planStyleFit(role,residuals,current.applied,proposal);
                proposal=next.profile;changes.push(...next.changes);
            }
        }
        const spacingProbe=(base,current)=>{
            const profile=structuredClone(base),field='roles.body.flowSpacingScale';
            const before=current.applied.roles?.body?.flowSpacingScale??1;
            const after=Math.min(1.1,Math.max(.9,round(before*reference/current.measurement.pageCount)));
            if(after===before)return null;
            writePath(profile,field,after);
            return {profile,changes:[{key:'body.pitch',field,before,after}]};
        };
        if(geometry.continuing&&current.measurement.pageCount!==reference){
            const next=spacingProbe(fixed,current);
            if(next)({profile:proposal,changes}=next);
        }else if(current.measurement.pageCount>reference&&Number.isFinite(current.applied.roles?.body?.lineSpacing)){
            const before=current.applied.roles.body.lineSpacing;
            const after=Math.max(50,Math.floor(before*reference/current.measurement.pageCount));
            if(after<before){
                writePath(proposal,'roles.body.lineSpacing',after);
                changes=changes.filter(change=>change.field!=='roles.body.lineSpacing');
                changes.push({key:'body.pitch',field:'roles.body.lineSpacing',before,after});
            }
        }
        async function tryTypography(profile,adjustments,roleEvidence=null,expectedPageCount=roleEvidence?reference:undefined){
            const requested=geometry.continuing?profile:{...profile,pageStartClearance:true};
            const trial=await measureBody(requested,undefined,expectedPageCount);
            const attempt={accepted:false,reason:'writerUnavailable',beforeScore:current.score?.total??null,
                afterScore:trial?.score?.total??null,changes:adjustments,beforePages:current.measurement.pageCount,
                afterPages:trial?.measurement?.pageCount??trial?.rejectedPageCount??null,beforeBoundaryMisses:measured.misses};
            typography.attempts.push(attempt);
            if(!trial)return false;
            if(trial.rejectedPageCount!=null){attempt.reason='pagination';return false;}
            const result=bodyBoundaryFit(source,trial,flowing), nextInventory=inventoryOf(trial);
            attempt.afterBoundaryMisses=result.misses;
            const distance=candidate=>Math.abs(candidate.measurement.pageCount-reference);
            const frozen=reports.slice(0,3).filter(row=>row.locked).flatMap(row=>row.residuals);
            const markResiduals=markError(trial.measurement,frozen.filter(row=>lockedMarkKeys.includes(row.key)));
            const preservesFrame=!geometry.continuing||printedFrameResiduals(
                {residuals:structuredClone(reports[1].residuals)},trial.measurement);
            const preservesGeometry=preservesFrame&&applied(frozen,trial)&&markResiduals?.every(residual=>residual<=2);
            const appliedStyles=applied(adjustments,trial);
            const previousRoles=roleEvidence?[roleEvidence,...(roleEvidence.related??[])]:[];
            const postFitRoles=roleEvidence?styleFitResiduals(source,trial.measurement):[];
            const nextRoles=previousRoles.map(row=>postFitRoles.find(next=>next.key===row.key));
            const improvesRole=previousRoles.every((row,index)=>{
                const next=nextRoles[index];
                const minimum=row.key==='body.rightInset'?3:6;
                return next?.residual!=null&&next.sourceSamples>=Math.max(minimum,Math.ceil(row.sourceSamples*.8))&&
                    Math.abs(next.residual)<Math.abs(row.residual)-row.tolerance/4&&
                    (!roleEvidence.related||Math.abs(next.residual)<=row.tolerance);
            });
            const missing=result.topMissing+result.bottomMissing, previousMissing=measured.topMissing+measured.bottomMissing;
            const pairedBoundaries=roleEvidence?.related?compareBodyBoundaryChanges(measured,result):null;
            const preservesBoundaries=pairedBoundaries?.preserved??(missing<=previousMissing&&result.misses<=measured.misses&&result.error<=measured.error);
            const placement=roleEvidence?compareRolePlacement(source,current,trial):null;
            if(roleEvidence){
                attempt.roleResidual={before:roleEvidence.residual,after:nextRoles[0]?.residual??null};
                attempt.boundaryComparison={missing:[previousMissing,missing],misses:[measured.misses,result.misses],
                    totalError:[round(measured.error),round(result.error)],...(pairedBoundaries?{paired:pairedBoundaries}:{})};
            }
            if(roleEvidence?.related)attempt.relatedRoleResiduals=roleEvidence.related.map((row,index)=>({
                key:row.key,before:row.residual,after:nextRoles[index+1]?.residual??null}));
            if(placement)attempt.placement=placement;
            if(appliedStyles&&preservesGeometry&&nextInventory.identity===inventory.identity&&nextInventory.errors<=inventory.errors&&
                (roleEvidence ? distance(trial)===0&&preservesBoundaries&&improvesRole&&!placement?.worsened :
                    distance(trial)<distance(current)||distance(trial)===distance(current)&&
                        (missing<previousMissing||missing===previousMissing&&
                            (result.misses<measured.misses||result.misses===measured.misses&&result.error<measured.error)))){
                current=trial;
                Object.assign(attempt,{accepted:true,reason:'typographyImproved'});
                working=trial;
                appliedProfile=requested;
                measured=result;
                return true;
            }
            attempt.reason=!appliedStyles?'profileNotApplied':distance(trial)>distance(current)?'pagination':
                roleEvidence&&!improvesRole?'noResidualImprovement':placement?.worsened?'positionRegression':
                roleEvidence&&!preservesBoundaries?'boundaryRegression':'typographyNotImproved';
            return false;
        }
        const beforePages=current.measurement.pageCount;
        // On substantial underflow let native page starts preserve the measured
        // source structure before stretching the role's line pitch. This trial
        // keeps the locked sheet geometry and must restore the exact page count.
        let restoredSourceStarts=false;
        if(flowing&&geometry.continuing&&!diagnosticStages&&objects.locked&&reference-beforePages>=2){
            onProgress?.({stage:'fit-source-starts'});
            const profile={...fixed,preserveSourcePageStarts:true};
            restoredSourceStarts=await tryTypography(profile,[{key:'page.count',field:'preserveSourcePageStarts',before:false,after:true}],null,reference);
        }
        if(!restoredSourceStarts&&changes.length&&await tryTypography(proposal,changes)&&!diagnosticStages&&
            current.measurement.pageCount!==reference&&current.measurement.pageCount!==beforePages){
            if(geometry.continuing){
                const next=spacingProbe(appliedProfile,current);
                if(next)await tryTypography(next.profile,next.changes);
            }else if(Number.isFinite(current.applied.roles?.body?.lineSpacing)){
                const before=current.applied.roles.body.lineSpacing;
                const ratio=reference/current.measurement.pageCount;
                const after=Math.max(50,Math.min(400,Math.round(before*ratio)));
                if(after!==before){
                    const followup=structuredClone(appliedProfile),field='roles.body.lineSpacing';
                    writePath(followup,field,after);
                    await tryTypography(followup,[{key:'body.pitch',field,before,after}]);
                }
            }
        }
        if(geometry.continuing&&!diagnosticStages&&current.measurement.pageCount===reference){
            const roleFields=appliedProfile.preserveSourcePageStarts?
                [...measuredRoleFields,['tableCaption.trackingHangul','spacing']]:measuredRoleFields;
            let rejectedBodyGap;
            for(const [index,[key,field]] of roleFields.entries()){
                onProgress?.({stage:'fit-role-trial',current:index+1,total:roleFields.length});
                // The combined reflow changes several role values at once. Prove it
                // against this chapter's saved scorecard before offering a replacement.
                if(key==='body.paragraphGap'&&priorVerifiedScore?.sourceSha256===baseline.score.sourceSha256&&
                    priorVerifiedScore.pages?.join(',')===baseline.score.pages.join(',')&&
                    priorVerifiedScore.metrics?.pagination?.pageCount===reference){
                    const balanced=measuredOcrBodyTrial(source,current,appliedProfile);
                    if(balanced&&!await tryTypography(balanced.profile,balanced.changes,balanced.before)&&
                        ['boundaryRegression','positionRegression'].includes(typography.attempts.at(-1).reason)){
                        const retry=measuredOcrBodyTrial(source,current,appliedProfile,true);
                        if(retry)await tryTypography(retry.profile,retry.changes,retry.before);
                    }
                }
                const role=measuredRoleTrial(source,current,appliedProfile,key,field);
                if(!role.change){typography.attempts.push({accepted:false,reason:role.reason,changes:[],target:key});continue;}
                const withSourceRows=key==='body.trackingHangul'&&role.profile.preserveSourcePageStarts?
                    measuredOcrTrackingRetry(source,current,role):null;
                const sourceRowsFirst=withSourceRows&&!withSourceRows.before.related?withSourceRows:null;
                if(sourceRowsFirst&&await tryTypography(sourceRowsFirst.profile,sourceRowsFirst.changes,sourceRowsFirst.before))continue;
                const adopted=await tryTypography(role.profile,[role.change],role.before);
                const moved=!adopted&&['positionRegression','boundaryRegression'].includes(typography.attempts.at(-1).reason);
                if(moved&&key==='body.paragraphGap')rejectedBodyGap=role;
                if(moved&&key==='body.rightInset'&&rejectedBodyGap){
                    const retry=preservedOcrBodyEdges(current,appliedProfile,rejectedBodyGap,role);
                    if(retry)await tryTypography(retry.profile,retry.changes,retry.before);
                }
                if(moved&&key==='body.trackingHangul'){
                    const retry=sourceRowsFirst?null:withSourceRows??measuredOcrTrackingRetry(source,current,role);
                    if(retry){
                        const printProfile=structuredClone(retry.profile),field='roles.body.printCompatibleTracking';
                        writePath(printProfile,field,true);
                        const printChange={key:'body.trackingHangul',field,before:false,after:true};
                        if(!retry.before.related||!await tryTypography(printProfile,[...retry.changes,printChange],retry.before))
                            await tryTypography(retry.profile,retry.changes,retry.before);
                    }
                }
            }
        }
        lockTypography(typography,source,current,reference,reports.slice(0,4).every(row=>row.locked),flowing);
    }
    const final=begin('final');
    const mayScore=()=>reports.slice(0,5).every(row=>row.locked)||frameCandidateEligible(geometry,reports,typography,reference);
    if(working&&!working.score&&mayScore()){
        working=await score(appliedProfile,appliedProfile===fixed?'frame':'role');
        if(working){
            const checked=inventoryOf(working);
            lockTypography(typography,source,working,reference,checked.locked&&checked.identity===objectMatch.identity,flowing);
        }
    }
    const improvedFit=frameDraft&&appliedProfile!==fixed&&mayScore()&&judgeFitScore(baseline,working)?.better;
    const knownFit=improvedFit?compareVerifiedFit(priorVerifiedScore,working.score,reference):null;
    const accepted=typography.attempts.filter(attempt=>attempt.accepted);
    let unitRepairFit;
    if(improvedFit&&!knownFit&&countEquivalentUnitRepairs&&priorVerifiedScore?.total===working.score.total&&
        priorVerifiedScore.metrics?.pagination?.pageCount===reference&&working.score.metrics?.pagination?.pageCount===reference&&
        compare(priorVerifiedScore,working.score).verdict==='same'&&Object.entries(priorVerifiedScore.metrics).every(([key,metric])=>
            !Number.isFinite(metric?.quality)||working.score.metrics[key]?.quality>=metric.quality)){
        const count=await countEquivalentUnitRepairs(working.bytes);
        if(count)unitRepairFit={previousSha256:priorVerifiedScore.draftSha256,candidateSha256:working.score.draftSha256,count};
    }
    const equivalentFit=improvedFit&&!knownFit&&!unitRepairFit?await compareEquivalentBodyFit(priorVerifiedScore,working,reference,
        source,accepted,measurePriorTypography,priorPrintCompatible):null;
    const measuredFirstFit=improvedFit&&!priorVerifiedScore&&!verifyPrint&&accepted.length>0&&
        accepted.every(attempt=>attempt.roleResidual);
    if(knownFit){
        final.priorVerifiedComparison=knownFit;
        onProgress?.({stage:'fit-prior-compare'});
    }else if(equivalentFit||unitRepairFit){
        onProgress?.({stage:'fit-prior-compare'});
    }else if(measuredFirstFit){
        // Only the baseline has been scored for a fresh run. Each accepted role
        // change has already preserved the locked geometry, inventory and body
        // boundaries, and the complete scorecard improved on the baseline.
        final.frameComparison='measuredRoleFitImprovedBaseline';
    }else if(frameDraft&&appliedProfile!==fixed){
        const typeResult={...typography},fitted=working;
        const fittedEligible=mayScore()&&judgeFitScore(baseline,fitted)?.better;
        lockTypography(typography,source,frameDraft,reference,reports.slice(0,4).every(row=>row.locked),flowing);
        let frame=null;
        if(mayScore()){
            frame=frameDraft.score?frameDraft:await score(fixed,'frame');
            if(frame){
                const checked=inventoryOf(frame);
                lockTypography(typography,source,frame,reference,checked.locked&&checked.identity===objectMatch.identity,flowing);
            }
        }
        if(frame&&mayScore()&&!(fittedEligible&&judgeFitScore(frame,fitted)?.better)){
            working=frame;
            typography.retainedFrame=true;
        }else Object.assign(typography,typeResult);
    }
    let best=baseline;
    const validated=working?.score&&working.score.draftSha256!==baseline.score.draftSha256?working:null;
    const baselineHeader=assessHeaderRight(source,baseline.measurement);
    if(validated){
        const {better,verdict}=judgeFitScore(baseline,validated);
        const frameEligible=frameCandidateEligible(geometry,reports,typography,reference);
        const candidateHeader=assessHeaderRight(source,validated.measurement);
        const needsPriorScore=validated.applied?.keepOcrRowBreaks&&accepted.some(attempt=>
            attempt.changes.some(change=>change.field==='keepOcrRowBreaks')&&
            (priorVerifiedScore||attempt.changes.some(change=>change.field==='roles.body.flowSpacingScale')));
        let reason=!better?'scorecard':
            headerRightRegresses(baselineHeader,candidateHeader)?'headerRightRegression':
            !mayScore()?'stageUnconfirmed':needsPriorScore&&!equivalentFit&&!unitRepairFit&&!compareVerifiedFit(priorVerifiedScore,validated.score,reference)?
                'priorVerifiedRegression':null;
        let selected=false;
        if(!reason){
            if(verifyPrint)onProgress?.({stage:'fit-print'});
            const proof=await verifyPrint?.(validated);
            if(!proof||proof.draftSha256!==validated.score.draftSha256||proof.sourceSha256!==validated.score.sourceSha256){
                reason='printPending';
                selected=frameEligible&&!verifyPrint;
            }else if(proof.header?.passed!==true){
                reason='printHeaderFailed';
            }else if(proof.printedPages!==reference||!proof.passed&&!(frameEligible&&proof.geometryPassed===true)){
                reason='printRegression';
            }else{
                final.printProof=proof;
                selected=true;
                if(!proof.passed)reason='boundaryReviewPending';
            }
        }
        final.attempts.push({accepted:selected,beforeScore:baseline.score.total,afterScore:validated.score.total,
            candidateSha256:validated.score.draftSha256,reason:reason??'accepted',verdict,changes:[]});
        final.reason=reason;
        if(selected){
            best=validated;final.locked=!reason;
            if(equivalentFit)final.equivalentBodyFit=equivalentFit;
            if(unitRepairFit)final.equivalentRasterUnitRepair=unitRepairFit;
        }
    }else final.reason=reports.slice(0,5).every(row=>row.locked)?'noFinalCandidate':'stageUnconfirmed';
    final.status=final.locked?'locked':best!==baseline?'selectedForReview':'held';
    final.elapsedMs=Math.round(performance.now()-started);
    reports.find(report=>report.stage==='furniture').headerRight=best===baseline?baselineHeader:assessHeaderRight(source,best.measurement);
    const receipt={schema:'style-fit-run/1',pipeline:'locked-stages/1',sourceSha256:baseline.score.sourceSha256,
        baseSha256:baseline.score.draftSha256,bestSha256:best.score.draftSha256,sourcePages:source.pageCount,
        baselinePages:baseline.measurement.pageCount,draftPages:best.measurement.pageCount,
        baselineScore:baseline.score.total,bestScore:best.score.total,
        initial:styleFitResiduals(source,baseline.measurement,null,bodyBoundaryFit(source,baseline,flowing)),
        residuals:styleFitResiduals(source,best.measurement,null,bodyBoundaryFit(source,best,flowing)),stages:reports,
        profile:(best.review?.harnessOptions?best.review.harnessOptions.styleFitProfile:requested)??{schema:STYLE_FIT_SCHEMA},
        sourceGeometry:geometry,writerVersion:best.review?.engineVersion??baseline.review?.engineVersion,
        reportReady:false,supervisorAccepted:false};
    return {best,receipt,validationDraft:validated};
}
