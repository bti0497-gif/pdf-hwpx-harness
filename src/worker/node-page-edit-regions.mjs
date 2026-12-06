import {strFromU8} from 'fflate';
import {indexHwpxSection} from '../engine/hwpxPackage.js';
import {nativeTypographyRole} from '../engine/paragraphRole.js';

const localName = node => node?.name.split(':').at(-1);
const compact = text => text.replace(/\s/gu,'');
const ancestor = (node,kinds) => {
    for(let parent=node.parent;parent;parent=parent.parent)if(kinds.includes(localName(parent)))return parent;
    return null;
};
const box = (left,top,right,bottom,width,height) => ({left:left/width,top:top/height,right:right/width,bottom:bottom/height});

function visibleTextRange(runs,raw,nativeText) {
    const ordered=[...runs].sort((a,b)=>a.charStart-b.charStart);
    const visible=ordered.map(run=>run.text).join('');
    const whole=raw.trim();
    if(compact(visible)===compact(whole))return whole.length<=4000?{}:null;

    // For a continued paragraph, prove each renderer offset against native text
    // before exposing the page's fragment. Reject offsets through inline controls.
    if(nativeText!==raw&&nativeText!==whole)return null;
    const offset=nativeText===raw?raw.length-raw.trimStart().length:0;
    const start=ordered[0].charStart;
    let end=start;
    for(const run of ordered){
        if(!Number.isInteger(run.charStart)||run.charStart<end||
            nativeText.slice(end,run.charStart).trim()||
            nativeText.slice(run.charStart,run.charStart+run.text.length)!==run.text)return null;
        end=run.charStart+run.text.length;
    }
    // RHWP includes a final space in a continued line; the editor's display
    // string trims it. Only exclude proven outer whitespace, never characters.
    const lo=Math.max(offset,start),hi=Math.min(offset+whole.length,end);
    if(hi<=lo||hi-lo>4000)return null;
    return {fragmentStart:lo-offset,fragmentLength:hi-lo};
}

function nativeSection(entries, section) {
    const native=indexHwpxSection(strFromU8(entries[section]),section);
    const children=Map.groupBy(native.nodes,node=>node.parent);
    const body=native.nodes.filter(node=>node.paragraph&&localName(node.parent)==='sec');
    return {...native,children,body,cellsByTable:new Map()};
}

function tableParagraph(document,native,run,cellBoxes) {
    const {secIdx,parentParaIdx,controlIdx,cellIdx,cellParaIdx,cellPath}=run;
    const parent=native.body[parentParaIdx];
    if(!parent||!cellPath?.length||cellPath.length>8||
        !cellPath.every(part=>[part.controlIndex,part.cellIndex,part.cellParaIndex].every(n=>Number.isInteger(n)&&n>=0)))return null;
    const children=(node,type)=>(native.children.get(node)||[]).filter(child=>localName(child)===type);
    let owner=parent;
    for(const [depth,step] of cellPath.entries()){
        // Match the native renderer's control order only when the paragraph uses
        // simple table controls. Unknown controls cannot shift a table binding.
        const runs=children(owner,'run');
        const content=runs.flatMap(item=>native.children.get(item)||[]);
        if(content.some(node=>!['t','tbl','lineBreak','tab'].includes(localName(node))))return null;
        const table=content.filter(node=>localName(node)==='tbl')[step.controlIndex];
        if(!table)return null;
        const path=JSON.stringify(cellPath.slice(0,depth+1));
        const info=JSON.parse(document.getCellInfoByPath(secIdx,parentParaIdx,path));
        if(!native.cellsByTable.has(table)){
            const cells=new Map();
            for(const row of children(table,'tr'))for(const candidate of children(row,'tc')){
                for(const address of children(candidate,'cellAddr')){
                    const key=`${Number(address.attrs.rowAddr)}:${Number(address.attrs.colAddr)}`;
                    if(!cells.has(key))cells.set(key,candidate);
                }
            }
            native.cellsByTable.set(table,cells);
        }
        const cell=native.cellsByTable.get(table).get(`${info.row}:${info.col}`);
        const paragraphs=cell?children(cell,'subList').flatMap(list=>children(list,'p')):[];
        if(paragraphs.length!==document.getCellParagraphCountByPath(secIdx,parentParaIdx,path))return null;
        owner=paragraphs[step.cellParaIndex];
        if(!owner)return null;
    }
    const path=JSON.stringify(cellPath);
    const length=document.getCellParagraphLengthByPath(secIdx,parentParaIdx,path);
    const text=document.getTextInCellByPath(secIdx,parentParaIdx,path,0,length);
    const tableKey=`${secIdx}:${parentParaIdx}:${controlIdx}`;
    if(cellPath.length===1&&!cellBoxes.has(tableKey))
        cellBoxes.set(tableKey,new Map(JSON.parse(document.getTableCellBboxes(secIdx,parentParaIdx,controlIdx,run.pageIndex))
            .map(cell=>[cell.cellIdx,cell])));
    const bounds=cellPath.length===1?cellBoxes.get(tableKey).get(cellIdx):null;
    if(cellPath.length===1&&cellPath[0].cellParaIndex!==cellParaIdx)return null;
    return {owner,text,bounds};
}

function positionFor(paragraph,section,text,regions,catalog,extra) {
    const roles=catalog.styleNames;
    const shapes=new Set(paragraph.textSlots.filter(slot=>slot.text.trim()).map(slot=>slot.charShapeId));
    const typography=[...shapes].map(id=>catalog.chars.get(id)).filter(Boolean);
    const common=key=>{
        const values=new Set(typography.map(item=>item[key]));
        return values.size===1 ? typography[0][key] : null;
    };
    return {section,paragraphIndex:paragraph.index,text,regions,styleId:paragraph.styleId,
        role:nativeTypographyRole(paragraph,roles.get(paragraph.styleId),text),fontFamily:catalog.fonts.get(common('fontId')),
        fontSizePt:common('fontSizePt'),widthPercent:common('widthPercent'),spacingPercent:common('spacingPercent'),
        paragraphAlign:catalog.alignments.get(paragraph.paragraphShapeId),...extra};
}

export function pageStyleCatalog(entries) {
    const data = entries['Contents/header.xml'];
    if (!data) return {styles:[],alignments:new Map(),chars:new Map(),fonts:new Map(),styleNames:new Map()};
    const {nodes} = indexHwpxSection(strFromU8(data),'Contents/header.xml');
    const alignments = new Map(), chars = new Map(), fonts = new Map(),styleNames=new Map();
    for (const node of nodes) {
        const type = localName(node);
        if (type === 'align' && localName(node.parent)==='paraPr') alignments.set(node.parent.attrs.id,node.attrs.horizontal);
        if (type === 'font' && node.parent?.attrs.lang==='HANGUL') fonts.set(node.attrs.id,node.attrs.face);
        if(type==='charPr')chars.set(node.attrs.id,{fontSizePt:Number(node.attrs.height)/100,widthPercent:100,spacingPercent:0});
        const shape=localName(node.parent)==='charPr'?chars.get(node.parent.attrs.id):null;
        if(shape&&type==='fontRef')shape.fontId=node.attrs.hangul;
        if(shape&&type==='ratio')shape.widthPercent=Number(node.attrs.hangul??100);
        if(shape&&type==='spacing')shape.spacingPercent=Number(node.attrs.hangul??0);
        if(type==='style')styleNames.set(node.attrs.id,node.attrs.name||'');
    }
    const styles = nodes.filter(node => localName(node)==='style' && node.attrs.type==='PARA' &&
        /^\d+$/.test(node.attrs.id) && node.attrs.name && alignments.has(node.attrs.paraPrIDRef) && chars.has(node.attrs.charPrIDRef))
        .slice(0,256).map(({attrs}) => {
            const char = chars.get(attrs.charPrIDRef);
            return {id:attrs.id,name:attrs.name.slice(0,150),fontFamily:fonts.get(char.fontId),
                fontSizePt:Number.isFinite(char.fontSizePt)?char.fontSizePt:null,paragraphAlign:alignments.get(attrs.paraPrIDRef),
                widthPercent:char.widthPercent,spacingPercent:char.spacingPercent};
        });
    return {styles,alignments,chars,fonts,styleNames};
}

export function pageEditRegions(document, entries, pageIndex, info, catalog = pageStyleCatalog(entries), svg = null, sections = new Map(), includeRuns = false) {
    const {width,height}=info;
    const layout = document.getPageTextLayout(pageIndex);
    if (layout.length > 8 * 1024 * 1024) return [];
    const groups = new Map();
    const glyphRuns=JSON.parse(layout).runs;
    // RHWP emits a painted outline number immediately before the editable runs.
    // It has no paragraph address or character offset. Keep it out of caret
    // geometry, but include it in the verification witness and crop.
    const labels=new Map();
    if(includeRuns)for(let i=1;i<glyphRuns.length;i++){
        const first=glyphRuns[i],label=glyphRuns[i-1];
        if(first.charStart!==0||first.cellPath||!Number.isInteger(first.paraIdx)||
            label.paraIdx!=null||label.secIdx!=null||!label.text?.trim())continue;
        const gap=first.x-(label.x+label.w);
        if(Math.abs(first.y-label.y)<=1 && gap>=-1 && gap<=Math.max(first.h,label.h))
            labels.set(first,label);
    }
    for (const run of glyphRuns) {
        if (typeof run.text!=='string'||(!run.text.trim()&&!(run.text===''&&run.cellPath?.length))||
            ![run.secIdx,run.paraIdx].every(value => Number.isInteger(value) && value >= 0) ||
            ![run.x,run.y,run.w,run.h].every(Number.isFinite) || run.x < 0 || run.y < 0 ||
            run.w <= 0 || run.h <= 0 || run.x+run.w>width+1 || run.y+run.h>height+1) continue;
        const inControl=run.parentParaIdx!=null||run.controlIdx!=null||run.cellIdx!=null;
        if(inControl&&(!run.cellPath?.length||!Number.isInteger(run.parentParaIdx)||run.secIdx!==info.sectionIndex))continue;
        const key = inControl?JSON.stringify([run.secIdx,run.parentParaIdx,run.cellPath]):`${run.secIdx}:${run.paraIdx}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(run);
    }
    const cellBoxes=new Map(), positions = [];
    const getSection=section=>{
        if(!sections.has(section)&&entries[section])sections.set(section,nativeSection(entries,section));
        return sections.get(section);
    };
    for (const runs of groups.values()) {
        const {secIdx,paraIdx} = runs[0], section = `Contents/section${secIdx}.xml`;
        const native=getSection(section);
        if(!native)continue;
        native.verifiedBodyCount??=native.body.length===document.getParagraphCount(secIdx);
        if(!native.verifiedBodyCount)continue;
        let target;
        try {
            if(runs[0].cellPath)target=tableParagraph(document,native,{...runs[0],pageIndex},cellBoxes);
            else if(native.body[paraIdx]){
                const length=document.getParagraphLength(secIdx,paraIdx);
                target={owner:native.body[paraIdx],text:document.getTextRange(secIdx,paraIdx,0,length)};
            }
        }catch{continue;}
        const paragraph=target?.owner?.paragraph;
        if (!paragraph?.textSlots.length || paragraph.textSlots.some(slot => !slot.plain && !slot.textOnly)) continue;
        const raw=paragraph.textSlots.map(slot=>slot.text).join(''),text=raw.trim();
        const bounds=target.bounds;
        const blank=text===''&&raw===''&&paragraph.inTableCell&&bounds&&
            (native.children.get(target.owner)||[]).filter(node=>localName(node)==='run')
                .every(node=>(native.children.get(node)||[]).every(child=>localName(child)==='t'));
        if((!text&&!blank)||text.length>12000||compact(target.text)!==compact(text))continue;
        const range=blank?{}:visibleTextRange(runs,raw,target.text);
        if(!range)continue;
        if(bounds&&(bounds.pageIndex!==pageIndex||!runs.every(run=>run.x>=bounds.x-3&&run.y>=bounds.y-3&&
            run.x+run.w<=bounds.x+bounds.w+3&&run.y+run.h<=bounds.y+bounds.h+3)))continue;
        const lines = Map.groupBy(runs,run => Math.round(run.y));
        const regions = blank?[box(bounds.x,bounds.y,bounds.x+bounds.w,bounds.y+bounds.h,width,height)]:[...lines.values()].map(line => {
            const left = Math.min(...line.map(run => run.x)), top = Math.min(...line.map(run => run.y));
            const right = Math.max(...line.map(run => run.x+run.w)), bottom = Math.max(...line.map(run => run.y+run.h));
            return box(left,top,right,bottom,width,height);
        });
        // Browser editing can only use logical addresses proven against the
        // original RHWP text model. Offset-only fragments use the existing editor.
        const liveTarget=range.fragmentLength==null&&target.text===text&&!paragraph.pageFieldCharIds&&!paragraph.sharedPageFields?
            {sectionIndex:secIdx,paragraphIndex:runs[0].cellPath?runs[0].parentParaIdx:paraIdx,cellPath:runs[0].cellPath}:null;
        positions.push(positionFor(paragraph,section,text,regions,catalog,{...range,liveTarget,...(includeRuns?{runs,renderedLabel:labels.get(runs[0])}:{}),kind:paragraph.inTableCell?'cell':'paragraph',
            ...(bounds?{container:box(bounds.x,bounds.y,bounds.x+bounds.w,bounds.y+bounds.h,width,height)}:{})}));
        if (positions.length >= 500) break;
    }
    if(svg)try{positions.push(...svgPositions(document,pageIndex,info,getSection,catalog,svg,positions));}catch{/* Native body and table remain available. */}
    return positions;
}

// The native text-layout API reports furniture coordinates relative to its
// container. Use the actual preview SVG for those positions after translation.
function svgPositions(document,pageIndex,info,getSection,catalog,svg,existing) {
    if(svg.length>12*1024*1024)return [];
    const {width,height}=info;
    const section=`Contents/section${info.sectionIndex}.xml`,current=getSection(section);
    const candidates=[];
    for(const kind of ['header','footer']){
        const header=kind==='header';
        const target=JSON.parse(document.getHeaderFooterEditTarget(pageIndex,header));
        if(!target.ok)continue;
        const areaSection=`Contents/section${target.sectionIndex}.xml`,native=getSection(areaSection);
        if(!native)continue;
        const detail=JSON.parse(document.getHeaderFooter(target.sectionIndex,header,target.applyTo));
        const scope=['BOTH','EVEN','ODD'][target.applyTo];
        const areas=native.nodes.filter(node=>localName(node)===kind&&
            (!scope||node.attrs.applyPageType===scope)&&ancestor(node,['p'])===native.body[detail.paraIndex]);
        if(areas.length===1){
            const direct=native.nodes.filter(node=>node.paragraph&&node.parent?.parent===areas[0]&&localName(node.parent)==='subList');
            candidates.push(...native.nodes.filter(node=>node.paragraph&&ancestor(node,[kind])===areas[0])
                .map(node=>{
                    const index=direct.indexOf(node);
                    const liveTarget=index>=0?{sectionIndex:target.sectionIndex,paragraphIndex:index,isHeader:header,applyTo:target.applyTo}:null;
                    return {node,section:areaSection,kind,liveTarget};
                }));
        }
    }
    if(current)candidates.push(...current.nodes.filter(node=>node.paragraph&&!node.paragraph.furnitureArea&&
        !node.paragraph.inTableCell&&(node.paragraph.captionKind||ancestor(node,['drawText'])))
        .map(node=>({node,section,kind:'object'})));
    if(!candidates.length||candidates.length>600)return [];

    const visible=[];
    for(const node of indexHwpxSection(svg,'preview').nodes){
        if(node.name!=='text'||node.closeStart==null)continue;
        const raw=svg.slice(node.openEnd,node.closeStart);
        if(raw.includes('<'))continue;
        const text=raw.replace(/&(?:amp|lt|gt|quot|apos);/g,match=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"}[match]));
        if(!compact(text))continue;
        let x=Number(node.attrs.x),y=Number(node.attrs.y),size=Number(node.attrs['font-size']);
        if(![x,y,size].every(Number.isFinite)||size<=0)continue;
        let valid=true;
        for(let owner=node;owner;owner=owner.parent){
            const transform=owner.attrs.transform;
            if(!transform)continue;
            const match=/^translate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*\)$/.exec(transform);
            if(!match){valid=false;break;}
            x+=Number(match[1]);y+=Number(match[2]);
        }
        if(!valid||x<0||x>width||y<0||y>height)continue;
        const w=Number(node.attrs.textLength)||[...text].length*size;
        visible.push({parent:node.parent,x,y,w,size,text:compact(text)});
        if(visible.length>24000)return [];
    }
    const lines=new Map();
    for(const group of Map.groupBy(visible,item=>item.parent).values()){
        let line=[];
        const endLine=()=>{
            if(!line.length)return;
            const text=line.map(glyph=>glyph.text).join('');
            if(!lines.has(text))lines.set(text,[]);
            lines.get(text).push(line);
            line=[];
        };
        for(const glyph of group){
            const previous=line.at(-1);
            if(previous&&(Math.abs(line[0].y-glyph.y)>=0.7||glyph.x<previous.x||
                glyph.x-previous.x-previous.w>Math.max(glyph.size,previous.size)*1.4))endLine();
            line.push(glyph);
        }
        endLine();
    }
    const positions=[];
    const keyed=Map.groupBy(candidates,({node,kind})=>`${kind}:${compact(node.paragraph.textSlots.map(s=>s.text).join(''))}`);
    for(const [{node,section,kind,liveTarget},...duplicates] of keyed.values()){
        if(duplicates.length)continue;
        const paragraph=node.paragraph,slots=paragraph.textSlots;
        if(!slots.length||slots.some(slot=>!slot.plain&&!slot.textOnly))continue;
        const text=slots.map(slot=>slot.text).join('').trim(),needle=compact(text);
        if(!needle||needle.length>4000)continue;
        const matches=(lines.get(needle)||[]).filter(([first])=>kind==='header'?first.y<=info.headerArea?.y+info.headerArea?.height+10:
            kind==='footer'?first.y>=info.footerArea?.y-10:true);
        if(matches.length!==1)continue;
        const [line]=matches,first=line[0],last=line.at(-1);
        const region=box(first.x,Math.max(0,first.y-first.size),Math.min(width,last.x+last.w),
            Math.min(height,first.y+first.size*.24),width,height);
        const x=(region.left+region.right)/2,y=(region.top+region.bottom)/2;
        if(existing.some(item=>item.regions.some(r=>r.left<=x&&x<=r.right&&r.top<=y&&y<=r.bottom)))continue;
        let nativeAddress=null;
        if(liveTarget&&!paragraph.pageFieldCharIds&&!paragraph.sharedPageFields){
            const {sectionIndex,isHeader,applyTo,paragraphIndex}=liveTarget;
            const details=JSON.parse(document.getHeaderFooterParaInfo(sectionIndex,isHeader,applyTo,paragraphIndex));
            if(details.ok&&details.text===text)nativeAddress=liveTarget;
        }
        positions.push(positionFor(paragraph,section,text,[region],catalog,{kind,liveTarget:nativeAddress,shared:kind!=='object'}));
    }
    return positions;
}
