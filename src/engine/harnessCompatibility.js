// A divider frame can stretch between its two ends to fit a chapter title.
// Keep the side, every corner point, height and paint. Only the straight
// horizontal span between two corner clusters may change.
function dividerSignature(vector){
    const [left,top,right,bottom]=vector.bbox,width=right-left,height=bottom-top;
    const fixedEnds=width>height&&height>0&&vector.points.every(([x])=>
        Math.min(x-left,right-x)<=Math.min(width/4,height/2));
    const tenths=value=>Math.round(value*10);
    const points=vector.points.map(([x,y])=>{
        if(!fixedEnds)return [tenths(x-left),tenths(y-top)];
        const fromRight=x>(left+right)/2;
        return [fromRight,tenths(fromRight?right-x:x-left),tenths(y-top)];
    });
    return JSON.stringify([vector.fill,vector.line,tenths(height),points]);
}
export function compatibilityAudit(index,inventory,links){
    const issues=[],paragraphs=index.items.filter(i=>['paragraph','heading','toc'].includes(i.kind));
    const styleUsage=Object.create(null),roles=Object.create(null),zero=paragraphs.filter(i=>i.styleId==='0').length;
    const byAddress=new Map(index.items.map(i=>[i.address.section+':'+i.address.offset,i]));
    const observed=new Map(inventory.items.map(i=>[i.id,i]));
    const sourceByAddress=new Map();
    for(const link of links){
        const item=observed.get(link.id),key=link.address.section+':'+link.address.offset;
        sourceByAddress.set(key,item);
        if(item?.area&&item.text&&byAddress.get(key)?.area!==item.area)issues.push({code:'furnitureTextOutside',id:item.id,source:item.source,address:link.address});
    }
    const note=(code,item)=>{
        const owner=item.owner||item.address;
        const source=sourceByAddress.get(owner.section+':'+owner.offset);
        issues.push({code,address:item.address,id:source?.id,source:source?.source});
    };
    for(const p of paragraphs){
        const name=p.styleName||'(unknown)',role=p.role||'body';
        styleUsage[name]=(styleUsage[name]||0)+1;
        const usage=roles[role]??=Object.create(null);usage[name]=(usage[name]||0)+1;
        if(p.text&&(!p.styleName||p.styleId==='0'))note('paragraphWithoutRoleStyle',p);
        if(p.kind==='heading' && p.outline!==({chapterTitle:0,majorHeading:1,subheading:2})[p.role])note('headingWithoutOutline',p);
        if(p.textBox&&p.area&&p.text)note('furnitureTextInShape',p);
    }
    for(const i of index.items){
        if(['table','picture'].includes(i.kind)&&!i.area&&!i.followsText)note('bodyObjectFlowReview',i);
        if(i.kind==='caption'&&!i.number&&!i.literalNumberReason)note('manualCaption',i);
    }
    for(const item of inventory.items.filter(i=>i.kind==='caption')){
        const link=links.find(l=>l.id===item.id);
        if(!link||byAddress.get(link.address.section+':'+link.address.offset)?.kind!=='caption')
            issues.push({code:'captionWithoutNativeOwner',id:item.id,source:item.source});
    }
    const dividers=new Set((index.source.sourcePages||[]).filter(p=>p.kind==='divider').map(p=>p.number));
    const vectors=(index.details.vectorPaths||[]).filter(v=>v.sourceSha256===index.source.source?.sha256&&
        v.kind==='closed-polygon'&&v.points?.length);
    const signatures=Map.groupBy(vectors,dividerSignature);
    const repeated=new Map();
    for(const group of signatures.values()){
        const known=group.filter(v=>dividers.has(v.sourcePage));
        if(new Set(known.map(v=>v.sourcePage)).size<2)continue;
        for(const v of group){
            // A chapter divider can be classified as body. For such a page
            // require a background at the same printed position on two dividers.
            const peers=dividers.has(v.sourcePage)?known:known.filter(p=>
                Math.abs((p.bbox[0]+p.bbox[2]-v.bbox[0]-v.bbox[2])/2)<=1.5&&Math.abs(p.bbox[1]-v.bbox[1])<=1);
            const pages=[...new Set(peers.map(p=>p.sourcePage))];
            if(pages.length>=2)repeated.set(v.objectId,{v,pages});
        }
    }
    const paperObjects=index.bodyPaper.map(shape=>{
        const evidence=shape.shape==='polygon'&&repeated.get(shape.objectId);
        const evidenced=evidence&&evidence.v.sourcePage===shape.page&&(dividers.has(shape.page)||shape.behindText);
        if(!evidenced)note('bodyPaperAnchor',shape);
        return {...shape,classification:evidenced?'repeatedDividerArtwork':'requiresReview',
            sourceBbox:evidenced?evidence.v.bbox:undefined,repeatEvidencePages:evidenced?evidence.pages:undefined};
    });
    return {paragraphs:paragraphs.length,defaultStyle:zero,defaultStyleRatio:zero/Math.max(1,paragraphs.length),
        styleUsage,roles,paperObjects,bodyPaper:index.bodyPaper.length,issues};
}
