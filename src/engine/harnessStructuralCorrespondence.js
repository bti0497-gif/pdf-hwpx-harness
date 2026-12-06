import {compact} from './harnessNative.js';

const addressKey=(page,address)=>[page,address?.section,address?.offset].join('/');

export function confirmedSourceObjects({rows,counts,issues,sourceItems}){
    const pending=new Set(issues.filter(issue=>issue.code==='unexpected')
        .map(issue=>addressKey(issue.source?.page,issue.address)));
    const sources=new Map(sourceItems.map(item=>[item.id,item]));
    const objects=structuredClone(counts),evidence=[];
    const unexpected=row=>pending.has(addressKey(row.page,row.address));
    const removeUnexpected=(row,reason,sourceId)=>{
        if(!pending.delete(addressKey(row.page,row.address)))return;
        objects[row.kind].unexpected--;
        evidence.push({reason,sourceId,page:row.page,address:row.address});
    };
    const pictures=rows.filter(row=>row.kind==='picture'&&row.sourceImage&&!unexpected(row));
    const wrappers=rows.filter(row=>row.figureLayout&&pictures.some(picture=>picture.page===row.page&&
        picture.key.startsWith(row.key+'/')));
    const wrapperKeys=new Set(wrappers.map(row=>row.key));
    for(const wrapper of wrappers)removeUnexpected(wrapper,'figureLayoutContainer');
    for(const row of rows)if(row.kind==='cell'&&wrapperKeys.has(row.parent))removeUnexpected(row,'figureLayoutCell');

    const missing=issues.filter(issue=>issue.code==='missing'&&issue.kind==='paragraph');
    for(const issue of missing){
        const item=sources.get(issue.id), origin=item?.source?.bbox;
        if(!origin||!item.text||item.area)continue;
        const matches=rows.filter(row=>row.kind==='paragraph'&&row.page===item.source.page&&unexpected(row)&&
            wrappers.some(wrapper=>row.key.startsWith(wrapper.key+'/'))&&
            row.hint?.bbox&&Math.abs(row.hint.bbox[0]-origin[0])<=1&&Math.abs(row.hint.bbox[1]-origin[1])<=1&&
            compact(row.text)===compact(item.text));
        if(matches.length!==1)continue;
        const competing=missing.some(other=>{
            if(other===issue)return false;
            const source=sources.get(other.id);
            return source?.source.page===item.source.page&&source.source.bbox&&
                Math.abs(source.source.bbox[0]-origin[0])<=2&&Math.abs(source.source.bbox[1]-origin[1])<=2&&
                compact(source.text)===compact(item.text);
        });
        if(competing)continue;
        removeUnexpected(matches[0],'figureLayoutParagraph',issue.id);
        objects.paragraph.missing--;
        objects.paragraph.linked++;
    }

    for(const caption of rows.filter(row=>row.kind==='caption'&&!row.number&&unexpected(row))){
        const paragraphs=rows.filter(row=>row.page===caption.page&&row.kind==='paragraph'&&
            row.key.startsWith(caption.key+'/')&&compact(row.text));
        if(paragraphs.length&&paragraphs.every(row=>!unexpected(row)))removeUnexpected(caption,'boundCaptionContainer');
    }
    return {counts:objects,evidence};
}
