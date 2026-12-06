import {strFromU8} from 'fflate';
import {readHwpxPackage,indexHwpxSection} from './hwpxPackage.js';
import {engineHash} from './engineContract.js';
import {nativeTypographyRole} from './paragraphRole.js';
import {decodePngRgba} from './pdfTypesetting/rasterRowComposite.js';

export const compact=text=>String(text??'').normalize('NFC').replace(/\s/gu,'');
const local=node=>node.name.split(':').at(-1);
const tags={tbl:'table',tc:'cell',pic:'picture',caption:'caption',header:'header',footer:'footer',pageNum:'pageNumber',pageHiding:'visibility',visibility:'visibility'};
const heading=new Set(['chapterTitle','majorHeading','subheading']);
const unsupported=new Set(['ole','equation','video','chart','unknown','formObject']);
const decodeJson=bytes=>bytes?JSON.parse(strFromU8(bytes)): null;

export async function indexCandidate(bytes,{pixelHash}={}){
    const entries=readHwpxPackage(bytes);
    const source=decodeJson(entries['Contents/harness-source.json'])||{};
    const detail=source.layoutEvidence?decodeJson(entries[source.layoutEvidence]):source;
    const bindings=detail?.harnessBindings||source.harnessBindings||{};
    const weights=new Map(),sizes=new Map(),outlines=new Map(),styleShapes=new Map(),bodyPaper=[];
    const fontFamilies=new Map(),fontRefs=new Map();
    const fills=new Map(),manifest=new Map(),styles=new Map(),assets=new Map();
    for(const name of ['Contents/content.hpf','Contents/header.xml']){
        if(!entries[name])continue;
        for(const n of indexHwpxSection(strFromU8(entries[name]),name).nodes){
            if(local(n)==='borderFill')fills.set(n.attrs.id,{});
            if(/^(left|right|top|bottom)Border$/.test(local(n))&&local(n.parent)==='borderFill')
                fills.get(n.parent.attrs.id)[local(n).replace('Border','')]=n.attrs;
            if(local(n)==='winBrush'&&n.parent?.parent&&local(n.parent.parent)==='borderFill')
                fills.get(n.parent.parent.attrs.id).background=n.attrs.faceColor;
            if(local(n)==='item')manifest.set(n.attrs.id,n.attrs.href);
            if(local(n)==='style'){styles.set(n.attrs.id,n.attrs.name);styleShapes.set(n.attrs.id,n.attrs.paraPrIDRef);}
            if(local(n)==='charPr'){weights.set(n.attrs.id,false);sizes.set(n.attrs.id,Number(n.attrs.height)/100);}
            if(local(n)==='font'&&n.parent?.attrs.lang)fontFamilies.set(n.parent.attrs.lang+':'+n.attrs.id,n.attrs.face);
            if(local(n)==='fontRef'&&n.parent?.attrs.id!=null)fontRefs.set(n.parent.attrs.id,n.attrs);
            if(local(n)==='bold'&&n.parent&&local(n.parent)==='charPr')weights.set(n.parent.attrs.id,true);
            if(local(n)==='heading' && n.attrs.type==='OUTLINE')outlines.set(n.parent?.attrs.id,Number(n.attrs.level));
        }
    }
    const markers=new Map((bindings.pages||[]).map(m=>[m.section+'/'+m.first,m.page]));
    const tables=new Map((bindings.tables||[]).map(t=>[String(t.object),t.source]));
    const pictureSources=Map.groupBy(source.assets||[],p=>p.binaryItemId);
    const shapeCounts={},policies={},positions=new Map((bindings.paragraphs||[]).map(p=>[String(p.object),p]));
    const items=[],sections=Object.keys(entries).filter(n=>/^Contents\/section\d+\.xml$/.test(n)).sort((a,b)=>parseInt(a.match(/\d+/))-parseInt(b.match(/\d+/)));
    for(const section of sections){
        const index=indexHwpxSection(strFromU8(entries[section]),section);
        // Some native editors serialize tabs and forced breaks beside hp:t instead of inside it.
        const breaks=new Map();
        for(const node of index.nodes){
            const tag=local(node);
            const captionDigit=source.mode==='reference'&&tag==='autoNum'&&
                ['TABLE','PICTURE'].includes(node.attrs.numType)&&/^\d+$/.test(node.attrs.num);
            if(tag!=='lineBreak'&&tag!=='tab'&&!captionDigit)continue;
            let owner=node.parent;
            while(owner&&!owner.paragraph&&local(owner)!=='t')owner=owner.parent;
            if(!owner?.paragraph)continue;
            if(!breaks.has(owner))breaks.set(owner,[]);
            breaks.get(owner).push({begin:node.start,text:captionDigit?node.attrs.num:tag==='tab'?'\t':'\n'});
        }
        let page=null;
        // Propagate the nearest content owner in XML order. Child shape text belongs only to its own paragraph.
        const counts=new Map();
        for(const n of index.nodes){
            const tag=local(n),a=n.attrs,parent=n.parent?.owner;
            n.owner=parent;
            n.inTextBox=tag==='drawText'||n.parent?.inTextBox;
            if(n.paragraph&&n.paragraph.rootParagraphIndex==null && markers.has(section+'/'+a.id))page=markers.get(section+'/'+a.id);
            let kind=tags[tag],text='',role,problem;
            if(['line','rect','ellipse','curve','polygon','arc'].includes(tag))shapeCounts[page]=(shapeCounts[page]||0)+1;
            if(tag==='visibility'||tag==='startNum') (policies[section]??={})[tag]=a;
            if(tag==='p'){
                const slots=breaks.has(n)?[...n.paragraph.textSlots,...breaks.get(n)].sort((a,b)=>a.begin-b.begin):n.paragraph.textSlots;
                text=slots.map(s=>s.text).join('');
                role=nativeTypographyRole(n.paragraph,styles.get(a.styleIDRef),text);
                kind=heading.has(role)?'heading':/^(목차|차례)$/.test(compact(text))?'toc':'paragraph';
                if(n.paragraph.textSlots.some(s=>!s.textOnly&&!s.selfClosing))problem='complexText';
                else if(kind==='heading'&&(!a.styleIDRef||a.styleIDRef==='0'))problem='headingWithoutStyle';
            }
            if(tag==='startNum'&&Number(a.page)>0)kind='numberRestart';
            if(tag==='pageNumCtrl')kind='visibility';
            if(tag==='fieldBegin'&&/TOC/i.test(a.type||''))kind='tocField';
            if(tag==='autoNum'&&a.numType==='PAGE')kind='pageNumber';
            if(tag==='newNum'&&a.numType==='PAGE')kind='numberRestart';
            if(unsupported.has(tag)){kind='unsupported';problem='unsupportedControl';}
            if(kind){
                const prefix=(parent?.key||section)+'/'+kind;
                const seq=counts.get(prefix)||0;counts.set(prefix,seq+1);
                const item={kind,textBox:n.inTextBox||undefined,key:prefix+'['+seq+']',parent:parent?.key,page,text,role,problem,
                    address:{section,offset:n.start,objectId:a.id,paragraph:n.paragraph?.index},area:n.paragraph?.furnitureArea||parent?.area,
                    container:parent?.container};
                if(tag==='p'){
                    const pointSizes=n.paragraph.textSlots.filter(s=>s.text.trim()).map(s=>sizes.get(s.charShapeId));
                    if(pointSizes.length&&pointSizes.every(v=>v===pointSizes[0]))item.sizePt=pointSizes[0];
                    const flags=n.paragraph.textSlots.filter(s=>s.text.trim()).map(s=>weights.get(s.charShapeId));
                    if(flags.length&&flags.every(v=>v===flags[0]))item.characterBold=flags[0];
                    const families=n.paragraph.textSlots.filter(s=>s.text.trim()).map(s=>{
                        const script=/\p{Script=Hangul}/u.test(s.text)?'hangul':'latin';
                        return fontFamilies.get(script.toUpperCase()+':'+fontRefs.get(s.charShapeId)?.[script]);
                    });
                    if(families.length&&families.every(v=>v===families[0]))item.fontFamily=families[0];
                }
                if(tag==='p'){item.styleId=a.styleIDRef;item.styleName=styles.get(a.styleIDRef);
                    item.outline=outlines.get(a.paraPrIDRef??styleShapes.get(a.styleIDRef));}
                if(kind==='cell'||kind==='caption'||kind==='header'||kind==='footer')item.container=item.key;
                if(kind==='header'||kind==='footer'){item.area=kind;item.side=a.applyPageType||'BOTH';}
                if(kind==='cell')item.fill=fills.get(a.borderFillIDRef);
                if(kind==='table'){
                    item.rows=+a.rowCnt;item.columns=+a.colCnt;item.sourceTable=tables.get(a.id);
                    if(source.mode==='reference'&&!item.sourceTable&&a.numberingType==='NONE')item.figureLayout=true;
                }
                if(kind==='pageNumber'&&parent&&n.parent){
                    let owner=n.parent;while(owner&&!owner.paragraph)owner=owner.parent;
                    item.textOffset=owner?.paragraph.textSlots.filter(s=>s.begin<n.start).reduce((len,s)=>len+s.text.length,0)??0;
                }
                if(kind==='pageNumber'||kind==='numberRestart'||kind==='visibility')item.field={tag,...a};
                if(kind==='toc')item.problem='manualToc';
                if(n.inTextBox&&kind==='paragraph'&&text.trim())item.problem='textBoxFlowReview';
                if(tag==='p'&&positions.has(a.id))item.hint=positions.get(a.id);
                n.owner=item;items.push(item);
            }
            if(!parent)continue;
            if(tag==='pos' && !parent.area){
                if(a.vertRelTo==='PAPER'||a.horzRelTo==='PAPER')bodyPaper.push({address:{section,offset:n.start},owner:parent.address,shape:local(n.parent),objectId:n.parent.attrs.id,behindText:n.parent.attrs.textWrap==='BEHIND_TEXT',page});
                if(['table','picture'].includes(parent.kind)&&['tbl','pic'].includes(local(n.parent)))parent.followsText=a.treatAsChar==='1'||a.flowWithText==='1';
            }
            if(tag==='cellSz'){parent.widthPt=+a.width/100;parent.heightPt=+a.height/100;}
            if(tag==='cellAddr'){parent.row=+a.rowAddr;parent.column=+a.colAddr;}
            if(tag==='cellSpan'){parent.rowSpan=+a.rowSpan;parent.colSpan=+a.colSpan;}
            if(tag==='autoNum'&&['TABLE','PICTURE','EQUATION'].includes(a.numType)){
                for(let up=n.parent;up;up=up.parent)if(local(up)==='caption'){up.owner.number={type:a.numType,value:a.num};break;}
            }
            if(tag==='autoNumFormat'&&parent.kind==='pageNumber')parent.format=a;
            if(tag==='img'&&source.mode==='reference'&&/^headerBand\d+$/.test(a.binaryItemIDRef)&&parent.area==='header'){
                const href=manifest.get(a.binaryItemIDRef),data=entries[href];
                items.push({kind:'decoration',key:parent.key+'/band['+n.start+']',parent:parent.key,
                    area:parent.area,page,address:{section,offset:n.start},resource:a.binaryItemIDRef,
                    bandResource:data?await engineHash(data):null});
            }
            if(tag==='img'&&parent.kind==='picture'){
                parent.resource=a.binaryItemIDRef;
                const hints=pictureSources.get(parent.resource)??[],hint=hints.at(-1);
                parent.sourceImage=hint?.sourceImageId;
                if(hints.length>1&&Number.isInteger(hint.sourcePage)&&hints.every(part=>part.kind==='text-raster'&&part.method==='source-pixels'&&
                    part.sourcePage===hint.sourcePage))parent.compositedTextStrips=hints.map(part=>part.sourceImageId);
                if(hints.length>1&&Number.isInteger(hint.sourcePage)&&hints.every(part=>part.kind==='figure'&&part.method==='pdf-tiled-figure'&&
                    part.sourcePage===hint.sourcePage))parent.compositedFigureTiles=hints.map(part=>part.sourceImageId);
                const href=manifest.get(parent.resource)?.replace(/^\.\//,'');
                const data=entries[href]||entries['Contents/'+href];
                if(data&&!assets.has(href)){
                    const hashes={fileHash:await engineHash(data)};
                    if(pixelHash){try{hashes.hash=await pixelHash(data);}catch{hashes.hashError=true;}}
                    assets.set(href,hashes);
                }
                Object.assign(parent,assets.get(href));
                if(hints.length===1&&hint.kind==='text-raster'&&hint.method==='pdf-image-object'&&
                    hint.bbox?.[2]-hint.bbox?.[0]<2&&data?.length>=24&&data.length<=16*1024){
                    const header=new DataView(data.buffer,data.byteOffset,data.byteLength);
                    const png=header.getUint32(16)<=32&&header.getUint32(20)<=256?decodePngRgba(data):null;
                    if(png&&png.rgba.every((value,index)=>index%4!==3||value===0))parent.transparentRasterTile=true;
                }
                if(data)parent.assetPath=entries[href]?href:'Contents/'+href;
            }
        }
    }
    const byKey=new Map(items.map(i=>[i.key,i]));
    const grids=new Map();
    for(const cell of items.filter(i=>i.kind==='cell')){
        const table=byKey.get(cell.parent);
        Object.assign(cell.address,{row:cell.row,column:cell.column,table:table?.address?.objectId});
        if(table?.kind!=='table'){cell.problem='noTableOwner';continue;}
        if(!grids.has(table.key))grids.set(table.key,new Set());
        const occupied=grids.get(table.key),{row,column,rowSpan,colSpan}=cell;
        if(![row,column,rowSpan,colSpan,table.rows,table.columns].every(Number.isSafeInteger)||
            row<0||column<0||rowSpan<1||colSpan<1||row+rowSpan>table.rows||column+colSpan>table.columns||
            table.rows*table.columns>1000000){cell.problem='invalidOrUnverifiedGrid';continue;}
        for(let r=row;r<row+rowSpan;r++)for(let c=column;c<column+colSpan;c++){
            const key=r*table.columns+c;
            if(occupied.has(key)){table.problem='overlappingGrid';break;}
            occupied.add(key);
        }
    }
    for(const t of items.filter(i=>i.kind==='table')){
        if((grids.get(t.key)?.size||0)!==t.rows*t.columns)t.problem='incompleteGrid';
    }
    for(const item of items){
        if(item.kind==='picture'&&!item.fileHash)item.problem='missingResource';
        if(item.kind==='paragraph'&&item.container){
            const owner=byKey.get(item.container);
            if(owner)owner.text+=(owner.text?'\n':'')+item.text;
        }
    }
    const cellParagraphs=Map.groupBy(items.filter(i=>i.container&&i.address.paragraph!=null&&i.text.trim()),i=>i.container);
    for(const [key,paras] of cellParagraphs){
        const cell=byKey.get(key);if(cell?.kind!=='cell')continue;
        for(const attr of ['characterBold','sizePt'])if(paras.every(p=>p[attr]===paras[0][attr]))cell[attr]=paras[0][attr];
    }
    const numberEvidence=new Map((detail?.captionNumbers||[]).map(c=>[JSON.stringify([c.section,c.object,c.text]),c.reason]));
    for(const caption of items.filter(i=>i.kind==='caption'&&!i.number)){
        const key=JSON.stringify([caption.address.section,byKey.get(caption.parent)?.address.objectId,caption.text]);
        const reason=numberEvidence.get(key);
        if(reason&&reason!=='automatic')caption.literalNumberReason=reason;
        else caption.problem='manualCaption';
    }
    return {items,bodyPaper,bindings,shapeCounts,policies,source,details:detail,candidateSha256:await engineHash(bytes)};
}
