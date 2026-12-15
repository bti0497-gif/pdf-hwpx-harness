// HWPX-01. Work on the owning paragraph, never descendant cell/header text.
// UTF-16 offsets count surrogate pairs twice. A tab or extended control spans
// eight positions. Unknown content is never a reason to edit a cache.
const type=node=>node.name.split(':').at(-1);
const extended=new Set(['tbl','pic','ole','equation','rect','ellipse','line','polygon','curve','arc','container','secPr','shape','connectLine','video','textart']);
export function inspectLinePositions(tree,section){
    const children=new Map();
    for(const node of tree.nodes){
        if(!node.parent)continue;
        if(!children.has(node.parent))children.set(node.parent,[]);
        children.get(node.parent).push(node);
    }
    const inside=node=>children.get(node)??[];
    const issues=[];
    for(const root of tree.nodes){
        if(!root.paragraph?.layoutCaches.length)continue;
        const paragraph=root.paragraph;
        let length=0,uncertain=false;
        for(const run of inside(root)){
            if(type(run)==='linesegarray')continue;
            if(type(run)!=='run'){uncertain=true;continue;}
            for(const item of inside(run)){
                if(type(item)==='t'){
                    if(item.slot?.logicalLength==null&&!item.slot?.selfClosing)uncertain=true;
                    length+=item.slot?.logicalLength??0;
                }else if(type(item)==='tab')length+=8;
                else if(['lineBreak','fwSpace','nbSpace','hyphen'].includes(type(item)))length++;
                else if(type(item)==='ctrl'){
                    length+=8*Math.max(1,inside(item).length);
                }else if(extended.has(type(item)))length+=8;
                else uncertain=true;
            }
        }
        for(const array of inside(root).filter(n=>type(n)==='linesegarray')){
            const segments=inside(array).filter(n=>type(n)==='lineseg');
            let previous=-1;
            for(const node of segments){
                const raw=node.attrs.textpos;
                if(raw===undefined)continue; // No persisted position.
                const position=Number(raw);
                const invalid=!/^\d+$/.test(raw)||!Number.isSafeInteger(position)||position<previous;
                if(invalid||position>length){
                    const issue={code:'HWPX-01',section,paragraph:paragraph.index,objectId:root.attrs.id,
                        stage:'save',position:raw,length,severity:'확인 필요',begin:node.start,end:node.end};
                    if(invalid||uncertain||inside(node).length||previous<0)
                        throw Object.assign(new Error('HWPX-01 확인 필요 '+section+' 문단 '+paragraph.index+' 줄 위치 '+raw+' / '+length),{issue});
                    issues.push(issue);
                }else previous=position;
            }
        }
    }
    return issues;
}

export function repairLinePositions(xml,section,index){
    const issues=inspectLinePositions(index(xml,section),section);
    let end=xml.length;
    const parts=[];
    for(const issue of issues.sort((a,b)=>b.begin-a.begin)){
        parts.push(xml.slice(issue.end,end));
        end=issue.begin;
    }
    parts.push(xml.slice(0,end));
    return parts.reverse().join('');
}
