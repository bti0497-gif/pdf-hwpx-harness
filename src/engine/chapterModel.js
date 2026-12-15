import {paragraphRole} from './paragraphRole.js';
import {engineHash} from './engineContract.js';

const levels={chapterTitle:0,majorHeading:1,subheading:2};
const bodyRoles=['body','analysis','boilerplate','bodyMajor','bodySubheading'];
const evidence=b=>b.flowLines?.map(line=>line.source)??[b.source];
const roleOf=b=>b.role??b.source?.roleEvidence?.role??(b.table?'table':b.kind==='picture'?'picture':paragraphRole(b.text));
const plain=b=>b?.kind==='paragraph'&&roleOf(b)==='body'&&!b.source?.titleOwner&&!b.pairedParagraph&&
    !b.fractionLine&&!b.vertical&&!b.protected&&!b.source?.ocr&&b.text?.trim();
export function chapterHint(objectId,stage,reason,observed,expected,severity='검토 권장'){
    return {objectId,stage,reason,observed,expected,severity,status:'open'};
}

function joinAcross(previous,next,pages){
    if(!plain(previous)||!plain(next)||/[.?!。:;]$/.test(previous.text.trimEnd())||
        /^\s*(?:[●○※•▪-]|\d+\)|[가-힣]\))/.test(next.text))return false;
    const end=evidence(previous).at(-1),start=evidence(next)[0];
    const a=pages.get(end.page),b=pages.get(start.page);
    if(!a||!b||a.number+1!==b.number||a.kind!=='body'||b.kind!=='body'||a.chapter!==b.chapter||
        a.widthPt!==b.widthPt||a.heightPt!==b.heightPt||!end.bbox||!start.bbox)return false;
    return end.bbox[3]>a.heightPt*.75&&end.bbox[2]>a.widthPt*.8&&start.bbox[1]<b.heightPt*.25&&
        Math.abs(end.bbox[0]-start.bbox[0])<4&&Math.abs(previous.size-next.size)<1;
}

export function linkChapter(plan,skill){
    const pages=new Map(plan.sourcePages.map(p=>[p.number,p]));
    const objects=[],blocks=[],hints=[],parents=[],mapping=[],used=new Set();
    let priorTable;
    const add=(id,kind,role,parentId,sources,locked)=>{
        if(used.has(id))throw new Error('중복된 장 객체 ID '+id);
        used.add(id);
        const object={id,kind,role,parentId,order:objects.length,sources,protected:!!locked,styleVersion:skill.version};
        objects.push(object);
        return object;
    };
    for(const original of plan.blocks){
        const source=original.source??{};
        const protectedBlock=original.protected||plan.editedLocations?.some(edit=>edit.page===source.page&&
            (edit.tableId?edit.tableId===source.tableId:(source.lines??[source.line]).includes(edit.lineIndex)));
        const block={...original,protected:protectedBlock,source:{...source}};
        const last=blocks.at(-1);
        if(joinAcross(last,block,pages)){
            const separator=/[-‐‑]$/.test(last.text)||/^[,.;:!?、。)]/.test(block.text)?'':' ';
            last.flowLines=[...(last.flowLines??[{...last}]),...(block.flowLines??[block])];
            const texts=[...(block.flowText??[block.text])];
            texts[0]=separator+texts[0];
            last.flowText=[...(last.flowText??[last.text]),...texts];
            last.text=last.flowText.join('');
            last.joined=true;
        }else blocks.push(block);
    }
    for(const b of blocks){
        const s=b.source;
        const sources=evidence(b).map(src=>({...src,sha256:plan.source.sha256}));
        const role=roleOf(b),level=levels[role];
        if(level!=null)parents.length=level;
        const parent=parents.filter(Boolean).at(-1);
        const key=s.inputId??JSON.stringify([s.page,s.tableId,s.line,s.bbox,b.kind,b.image?.id,b.images?.map(i=>i.id),s.titleOwner]);
        const id=s.inputId?'input/'+key:plan.source.sha256+'/'+key;
        const obj=add(id,b.kind,role,parent?.id??null,sources,b.protected);
        if(level!=null)parents[level]=obj;
        obj.style=role==='body'?({majorHeading:'bodyMajor',subheading:'bodySubheading'}[parent?.role]??role):role;
        if(s.titleOwner)obj.owner=s.titleOwner;
        b.id=id;
        b.source={...s,objectId:id,...(b.joined?{sourcePages:[...new Set(sources.map(x=>x.page))]}:{}),styleRole:obj.style,styleException:b.styleException,protected:obj.protected};
        for(const src of sources)mapping.push({...src,blockId:id});
        if(b.joined)hints.push(chapterHint(id,'C','쪽 경계 문장 연결',sources.map(x=>x.page),'문장 경계 확인'));
        if(/개선빙한|빙족\}|[가-힣]\}[가-힣]|�|[ㄱ-ㅎㅏ-ㅣ]{2,}/u.test(b.text))
            hints.push(chapterHint(id,'B','원문 오탈자 의심',b.text,'원문 대조 후 교정'));
        if(b.fractionLine||s.formula)hints.push(chapterHint(id,'J','수식 구조 확인','원문 분수','분자·분모와 겹침 확인','확인 필요'));
        if(b.kind==='picture'&&!b.caption&&!blocks.some(x=>x.source?.titleOwner?.imageIds?.includes(b.image?.id)))
            hints.push(chapterHint(id,'I','그림 설명 연결 확인',s.page,'독립 설명'));
        if(b.table){
            b.table={...b.table,objectId:id};
            obj.style='tableBody';
            const prior=priorTable?.block;
            if(prior&&s.page===prior.source.page+1&&pages.get(s.page)?.chapter===pages.get(prior.source.page)?.chapter&&
                prior.table.columns===b.table.columns&&prior.source.bbox&&s.bbox&&
                prior.source.bbox[3]>pages.get(prior.source.page).heightPt*.72&&s.bbox[1]<pages.get(s.page).heightPt*.28){
                const row=(table,n)=>table.cells.filter(c=>c.row===n).map(c=>[c.column,c.colSpan,c.rowSpan,c.text?.trim()]);
                const first=row(b.table,0);
                const repeats=first.length>0&&first.some(c=>c[3])&&JSON.stringify(first)===JSON.stringify(row(prior.table,0));
                if(repeats||/계속/u.test(b.caption??'')){
                    obj.continuationOf=priorTable.id;
                    obj.repeatedHeader=repeats;
                    // Keep each independently sourced row until a user confirms the merge.
                    hints.push(chapterHint(id,'C','분할표 연결 확인',priorTable.id,repeats?'반복 머리행과 열 대응':'머리행과 열 대응'));
                }
            }
            priorTable={block:b,id};
            for(const cell of b.table.cells)add(id+'/cell/'+(cell.id??[cell.row,cell.column].join('-')),'cell','tableBody',id,
                [{...sources[0],cellId:cell.id,row:cell.row,column:cell.column,bbox:cell.bbox}],true);
        }
    }
    for(const area of plan.furniture??[]){
        const id=plan.source.sha256+'/furniture/'+area.sourcePage+'/'+area.kind;
        if(!used.has(id))add(id,'furniture',area.kind,null,[{sha256:plan.source.sha256,page:area.sourcePage,bbox:area.bbox}],true);
    }
    if(plan.origin==='input')for(const {part,field} of skill.pendingFields??[]){
        if(['header','footer'].includes(part))
            hints.push(chapterHint(objects[0].id,'E','사업 정보 입력 대기',field,part));
    }
    const chapter={version:1,objects,hints,skill,origin:plan.origin??'pdf',reportReady:false,supervisorAccepted:false};
    return {...plan,blocks,mapping,chapter};
}

export function chapterParagraph(source,skill,layout){
    const role=source.styleRole,ordinary=bodyRoles.includes(role);
    const style=skill.roles[role]??(ordinary?skill.roles.body:null);
    const align=source.styleException?.align??style?.align??(ordinary?'JUSTIFY':layout?.align);
    return {...layout,align,left:style?.leftPt??layout?.left??0,indent:style?.indentPt??layout?.indent??0,
        before:style?.beforePt??0,after:style?.afterPt??0,height:180,spacing:'PERCENT'};
}

function inputTable(id,rows){
    const columns=rows[0]?.length;
    if(!columns||columns>40||rows.length>150||rows.some(r=>!Array.isArray(r)||r.length!==columns))throw new Error('새 표의 행과 열을 확인하세요.');
    return {id,rows:rows.length,columns,headerRows:[0],columnWidths:Array(columns).fill(400/columns),rowHeights:Array(rows.length).fill(26),
        cells:rows.flatMap((r,row)=>r.map((text,column)=>({id:id+'-'+row+'-'+column,row,column,rowSpan:1,colSpan:1,text:text??'',size:10})))};
}

// An input ID belongs to the author, independent of order and page layout.
export async function newChapterPlan({projectId,items,skill}){
    if(!Array.isArray(items)||!items.length||items.length>20000)throw new Error('장 내용을 확인하세요.');
    const sha256=await engineHash(new TextEncoder().encode(JSON.stringify(items)));
    const blocks=items.map(({id,text,rows,role='body',protected:locked,styleException})=>{
        if(!/^[\w.-]{1,80}$/.test(id??'')||![...Object.keys(levels),...bodyRoles,'table','caption','tableCaption'].includes(role))
            throw new Error('입력 ID와 역할을 확인하세요.');
        const source={inputId:id};
        if(role==='table')return {kind:'table',role,source,table:inputTable(id,rows),protected:locked};
        if(typeof text!=='string'||text.length>50000)throw new Error('입력 문장을 확인하세요.');
        return {kind:levels[role]!=null?'heading':'paragraph',source,text,role,protected:locked,styleException,
            size:role==='chapterTitle'?18:levels[role]!=null?14:11,bold:levels[role]!=null};
    });
    return linkChapter({schema:'hwpx-harness-pdf-authoring/1',origin:'input',projectId,mode:'reference',source:{sha256},
        sourcePages:[],positionedPages:[],firstPageKind:'body',warnings:[],blocks,reportReady:false},skill);
}
