import {pairedParagraphStyle} from './pairedParagraphStyle.js';
import {validateGeneratedHwpx} from './generatedHwpxValidation.js';
import base from './assets/hwpxBase.json' with {type:'json'};
import {strToU8} from 'fflate';
import {packHwpxPackage} from './hwpxPackage.js';
import {repairReportNumbering} from './reportNumbering.js';
import {pdfFurniture,pdfFurnitureRegion,pdfPrintedPageNumber,isPdfPageNumber} from './pdfRestoration.js';
import {pdfFontFamily} from './pdfFonts.js';
import {pdfColor,hwpxBorderWidth,restoreDoublePdfBorders} from './pdfAppearance.js';
import {pdfHwpxShape} from './pdfHwpxShapes.js';
import {MAX_HWPX_PNG_BYTES,MAX_PDF_PICTURES_BYTES} from './pdfImageLimits.js';
import {verifiedCellMargins} from './pairedTableMargins.js';
import {verifiedCellTextFormat} from './pairedCellFormatting.js';
import {localizePdfFurniture,pdfFurnitureRule,pdfGraphPartition,pdfGraphPartitionShape} from './pdfFurnitureCoordinates.js';
import {literalPageNumberDecoration} from './pageNumberDecoration.js';
import {verifiedPdfCellLines,pdfRunTypography} from './pdfCellLayout.js';
import {editableFontEmbeddingFlags,missingFontGlyphs} from './sfntFonts.js';
import {pdfEmbeddedFontProfile,sourceWeight} from './pdfFonts.js';
import {pdfBodyParagraphs,pdfBodyRuns,hasHangingListContinuation} from './pdfBodyFlow.js';
import {enclosingPdfTextContainer} from './pdfTextFrame.js';
import {groupPdfFigureGrid} from './pdfFigureGrid.js';
import {paragraphRole,typographyRoles} from './paragraphRole.js';
import {STYLE_FIT_SCHEMA,validateStyleFitProfile} from './styleFitProfile.js';
import {splitCaptionLine,assignTableCaptions,literalObjectParagraphs,precedesOwnedTable,openingTableBoundary,isPdfReproduction,recoverPageSources} from './pdfCaptionLines.js';
import {numberPdfCaptions} from './pdfCaptionNumbers.js';
import {fractionFrames,markFractionLines,recoverFractionPanels} from './pdfTypesetting/formulaPanels.js';
import {reproductionLineSpacing,reproductionPitch,reproductionSpec} from './pdfTypesetting/reproductionStyle.js';
import {adjacentPdfTableBands,pdfChartGridRule,pdfContentRegions} from './pdfReferenceLayout.js';
import {classifyFurnitureScope,printedSideCharacter,simpleFurnitureLine} from './pdfTypesetting/furnitureScope.js';
import {printedPaper,printedTextMargins,printedChapterTitleTop,nominalPrintSize,measuredBodyOrigins} from './pdfTypesetting/printedGeometry.js';
import {linkChapter,chapterParagraph} from './chapterModel.js';
import {resolveChapterSkill} from './chapterSkills.js';
import {documentRoleStyles} from './pdfTypesetting/roleStyles.js';
import {isolatedBodyPicture} from './pdfTypesetting/isolatedBodyPicture.js';
import {mergeHangingListParagraphs} from './pdfTypesetting/hangingParagraphs.js';
import {printedTextRoles} from './pdfTypesetting/textRole.js';
import {restoreTableRulings,rulingBox,flowingCellParagraphs,cellHasNumericScale} from './pdfTableFlow.js';
import {keptHeadingBreak,observedBodyBottoms,sourceHeadingBreak,sourceHeadingClearance,linkedHeadingBoundary} from './pdfTypesetting/sourceHeadingBreak.js';
import {headerTileBand} from './pdfTypesetting/headerTileBand.js';
import {normalizeBodyRunTracking} from './pdfTypesetting/bodyTracking.js';
import {compositeRasterRow} from './pdfTypesetting/rasterRowComposite.js';
import {tiledFigureBands} from './pdfPictureInventory.js';
import {hasFlowingParagraphs,learnParagraphSpacing,significantParagraphGap} from './pdfTypesetting/paragraphSpacing.js';
import {anchorToParagraph,bindCellPictures,bodyFigureBands,overlapBodyBoxes} from './pdfTypesetting/bodyFigures.js';
import versions from './reconstructionVersions.json' with {type:'json'};
export const PDF_HWPX_WRITER_VERSION=versions.writer;

const composedTiles=new WeakMap();
function tiledPicture(image,pictures){
    let groups=composedTiles.get(pictures);
    if(!groups){groups=new Map();composedTiles.set(pictures,groups);}
    const key=image.tileParts.map(tile=>tile.id).join(',');
    if(!groups.has(key)){
        const picture=compositeRasterRow(image.tileParts,pictures,image.bbox,{maxHeight:4096});
        groups.set(key,picture?{...picture,method:'pdf-tiled-figure'}:null);
    }
    return groups.get(key);
}

// The section owns the outline numbering definition. PDF headings already carry
// the printed label as editable text. Preserve all ten outline levels, including
// their navigation semantics, with an empty label and no number-to-text gap.
const literalOutlineId=2; // The bundled base has the standard numbering at id 1.
const literalOutlineLevels=Array.from({length:10},(_,i)=>
    `<hh:paraHead start="1" level="${i+1}" align="LEFT" useInstWidth="0" autoIndent="0" widthAdjust="0" textOffsetType="PERCENT" textOffset="0" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"></hh:paraHead>`).join('');

function furnitureSignature(areas, override) {
    if (override) return override;
    return JSON.stringify(areas.map(area => [
        area.lines.map(line => [isPdfPageNumber(line.text) ? line.text.replace(/\d+/,'#') : line.text,
            line.size, line.fonts, line.color, line.bbox, line.bold, line.runs?.map(run=>run.style)]),
        ...['rules','fills','paths','images','tables'].map(key => (area[key] || []).map(item =>
            key==='images'||key==='tables'||key==='paths' ? item : [item.bbox,item.axis,item.at,item.start,
                item.end,item.color,item.widthPt,item.width,item.dash,item.style]))
    ]));
}

// XML 1.0 forbids these control characters.
// eslint-disable-next-line no-control-regex
const escape=value=>String(value??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const pt=value=>Math.round(value*100),mm=value=>Math.round(value*7200/25.4);
const validHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const inBox=(a,b)=>a[0]>=b[0]-2&&a[1]>=b[1]-2&&a[2]<=b[2]+2&&a[3]<=b[3]+2;
const furniture=(line,page)=>!!pdfFurnitureRegion(line.bbox,page,line.text);
export function pdfPageDiscipline(page,settings={}){return settings.disciplines?.[page.number]||page.discipline;}
export function pdfElectricalChapterNumber(analysis){
    const chapter=analysis?.pages?.filter(p=>p.discipline==='electrical').map(p=>p.chapter||p.headings?.[0]?.text||'').find(text=>/제\s*\d+\s*장/.test(text));
    return Number(chapter?.match(/제\s*(\d+)\s*장/)?.[1])||5;
}

export function pdfAuthoringPlan(analysis,settings,projectId,mode='draft') {
    if(analysis?.schema!=='hwpx-harness-pdf-analysis/1'||analysis.projectId!==projectId||!/^project:/.test(projectId)||!validHash(analysis.source?.sha256))throw new Error('현재 프로젝트에 귀속된 PDF 분석 결과를 선택하세요.');
    if(!['draft','reference'].includes(mode))throw new Error('한글 작성 모드를 확인하세요.');
    const selected=new Set(settings?.pages||[]);
    if(!selected.size||selected.size>300||[...selected].some(n=>!analysis.pages.some(p=>p.number===n)))throw new Error('작성할 PDF 쪽을 1~300개 선택하세요.');
    const pages=analysis.pages.filter(p=>selected.has(p.number)).map(page=>{
        if(mode!=='reference')return page;
        const working={...page,...pdfContentRegions(page)};
        const resolved=restoreTableRulings(working);
        return {...working,tables:resolved.tables,remainingRules:resolved.rules,rulingDecisions:resolved.decisions};
    });
    if(mode==='draft'&&pages.some(p=>!['electrical','common'].includes(pdfPageDiscipline(p,settings))))throw new Error('금회 전기 양식에는 전기 또는 검토한 공통 쪽만 선택하세요.');
    if(mode==='draft'&&!settings.labelsReviewed)throw new Error('유지할 표 항목 열과 금회 입력 칸을 먼저 검토하세요.');
    const blocks=[],warnings=[],mapping=[],editedLocations=[],furnitureAreas=[],pageDecorations=[];let tableNumber=0,pictureNumber=0,lastTableCaption='';
    // Restore the observed pages with editable body flow and positioned page decorations.
    const positionedPages=mode==='reference'?pages.filter(p=>p.kind!=='blank').map(p=>p.number):[];
    const chapterNumber=Number(settings.chapterNumber??pdfElectricalChapterNumber(analysis));
    if(!Number.isInteger(chapterNumber)||chapterNumber<1||chapterNumber>999)throw new Error('전기 장 번호는 1~999로 입력하세요.');
    if(mode==='draft')blocks.push({kind:'heading',text:`제${chapterNumber}장 전기 및 계측제어 설비 분야`,size:18});
    for(const page of pages){
        if(mode==='reference')warnings.push(...(page.warnings||[]).filter(w=>/글자 좌표|해독하지 못한 글자/.test(w)));
        if(mode==='reference')for(const area of pdfFurniture(page))if(area.lines.length||area.tables.length||area.images.length||area.rules?.length||area.fills?.length||area.paths?.length)furnitureAreas.push(area);
        if(mode==='reference'){
            const used=new Set(pdfFurniture(page).flatMap(a=>[...a.rules,...a.fills,...a.paths]));
            pageDecorations.push({sourcePage:page.number,charts:page.charts,rulingDecisions:page.rulingDecisions,paths:(page.vectorPaths||[]).filter(p=>!used.has(p)&&!page.tables.some(t=>inBox(p.bbox,t.bbox))),graphPartitions:(page.decorationLines||[]).map((rule,ruleIndex)=>({rule,evidence:pdfGraphPartition(rule,page.images),ruleIndex})).filter(e=>e.evidence),rules:page.remainingRules.filter(r=>!used.has(r)),fills:(page.decorationFills||[]).filter(f=>!used.has(f)&&!page.tables.some(t=>inBox(f.bbox,t.bbox)))});
        }
        for(const [lineIndex,line]of page.lines.entries())if(line.editedByUser)editedLocations.push({page:page.number,lineIndex,bbox:line.bbox});
        for(const table of page.tables)for(const cell of table.cells)if(cell.editedByUser)editedLocations.push({page:page.number,tableId:table.id,cellId:cell.id});
        for(const [lineIndex,line]of(page.ocr?.mergedLines||[]).entries())if(line.editedByUser)editedLocations.push({page:page.number,lineIndex,bbox:line.bbox});
        if(page.kind==='blank'){if(mode==='reference')blocks.push({kind:'paragraph',text:'',pageBreak:blocks.length>0,source:{page:page.number},blankPage:true});continue;}
        if(page.kind==='scan'||page.images.some(i=>i.kind==='text-raster'))warnings.push(`PDF ${page.number}쪽: 편집 글자가 없는 이미지 영역을 원본 그림으로 보존합니다. 텍스트와 쪽 배치를 확인하세요.`);
        const entries=[];
        const observedLines=page.ocr?.mergedLines||page.lines;
        const sourceOrdinals=new Map();
        const lines=mode==='reference'?observedLines.flatMap((line,ordinal)=>{
            const parts=splitCaptionLine(line);
            for(const part of parts)sourceOrdinals.set(part,ordinal);
            return parts;
        }):observedLines;
        const captionOwners=mode==='reference'?assignTableCaptions(lines,page.tables):null;
        const classifyRole=printedTextRoles(lines);
        for(const [order,line]of lines.entries()){
            const index=sourceOrdinals.get(line)??order;
            if(furniture(line,page)||page.tables.some(table=>inBox(line.bbox,table.bbox)))continue;
            if(mode==='draft'&&(/^제\s*\d+\s*장/.test(line.text)||/^\s*[<〈[]?\s*(?:표|그림)\s*\d/.test(line.text)))continue;
            const roleEvidence=classifyRole(line);
            const heading=(['chapterTitle','majorHeading','subheading'].includes(roleEvidence.role)||/^[가-힣]\s*\./.test(line.text))&&line.text.length<180;
            const pairedTypography=mode==='reference'&&analysis.pairedLearning?.pdfSourceSha256===analysis.source.sha256&&line.pairedEmphasisSource?.referenceSha256===analysis.pairedLearning?.referenceSha256?line.pairedTypography:undefined;
            const chartCaption=page.charts?.some(chart=>chart.captionBox.every((value,i)=>Math.abs(value-line.bbox[i])<.05));
            const chartLabel=page.charts?.some(chart=>inBox(line.bbox,chart.bbox));
            if(mode==='reference'||heading)entries.push({y:line.bbox[1],kind:chartCaption?'chart-caption':chartLabel?'chart-label':heading?'heading':'paragraph',text:line.text,runs:line.runs,pairedTypography,pairedTypographySource:pairedTypography?line.pairedTypographySource:undefined,size:Math.max(5,Math.min(72,line.size||10)),fontFamily:pairedTypography?.font||line.fonts?.map(pdfFontFamily).find(Boolean)||'',color:line.color,paintOrder:line.paintOrder,vertical:line.vertical,bold:line.bold??(Boolean(line.runs?.some(r=>r.style?.fontInfo?.weight?.bold||/bold|heavy|black/i.test(r.style?.font||'')))||Boolean(line.fonts?.some(f=>/bold|heavy|black/i.test(f)||sourceWeight(pdfFontFamily(f)).bold))),source:{page:page.number,line:index,roleEvidence,bbox:line.bbox,baseline:line.baseline,ocr:!!line.ocr}});
        }
        for(const originalTable of page.tables){
            const table=mode==='reference'?restoreDoublePdfBorders(originalTable,page.decorationLines):originalTable;
            if(mode==='reference'&&pdfFurnitureRegion(table.bbox,page))continue;
            const keep=settings.labelColumns?.[table.id]||[0];
            if(!Array.isArray(keep)||keep.some(c=>!Number.isInteger(c)||c<0||c>=table.columns))throw new Error('표에서 유지할 항목 열을 확인하세요.');
            const headerRows=settings.headerRows?.[table.id]??table.headerRows??[],roles=settings.cellRoles?.[table.id]||{};
            if(!Array.isArray(headerRows)||headerRows.some(r=>!Number.isInteger(r)||r<0||r>=table.rows)||new Set(headerRows).size!==headerRows.length||Object.entries(roles).some(([id,role])=>!table.cells.some(c=>c.id===id)||!['label','header','input'].includes(role)))throw new Error('검토한 표 머리행·셀 역할을 확인하세요.');
            const captionPattern=mode==='reference'?/^[<〈[(]?\s*표\s*(?:\d|계속)/:/표/;
            const captionSource=captionOwners?captionOwners.get(table.id):page.lines.filter(l=>captionPattern.test(l.text)&&l.bbox[3]<=table.bbox[1]+3&&table.bbox[1]-l.bbox[3]<45&&
                (mode!=='reference'||Math.min(l.bbox[2],table.bbox[2])-Math.max(l.bbox[0],table.bbox[0])>=Math.min(15,(l.bbox[2]-l.bbox[0])*.5))).at(-1);
            const caption=captionSource?.text||(mode==='reference'?'':'전기 분야 조사표');
            const continued=/표\s*계속/.test(caption)&&lastTableCaption;
            const generated=continued?`${lastTableCaption} (계속)`:`<표 ${chapterNumber}-${++tableNumber}> ${caption.replace(/^[<〈[]?\s*표\s*(?:계속|\d+(?:\s*[-.]\s*\d+)*)?\s*[>〉\]]?\s*/,'')||'전기 분야 조사표'}`;
            if(!continued)lastTableCaption=generated;
            entries.push({y:table.bbox[1],kind:'table',table:{...table,headerRows:settings.headerRows?.[table.id]??table.headerRows,cells:table.cells.map(cell=>({...cell,text:mode==='reference'||roles[cell.id]!=='input'&&(['label','header'].includes(roles[cell.id])||Array.from({length:cell.rowSpan},(_,i)=>cell.row+i).every(r=>headerRows.includes(r))||Array.from({length:cell.colSpan},(_,i)=>cell.column+i).every(c=>keep.includes(c)))?cell.text:''}))},caption:mode==='reference'?caption:generated,captionSource,source:{page:page.number,tableId:table.id,bbox:table.bbox}});
        }
        const groups=[];
        const tileBands=mode==='reference'?tiledFigureBands(page.images.filter(im=>!furniture({bbox:im.bbox},page))):[];
        const tileIds=new Set(tileBands.flatMap(band=>band.tileParts.map(im=>im.id)));
        const pictureImages=[...page.images.filter(im=>!tileIds.has(im.id)),...tileBands];
        const overlap=(a,b)=>Math.min(a[2],b[2])-Math.max(a[0],b[0])>1&&Math.min(a[3],b[3])-Math.max(a[1],b[1])>1;
        const captions=lines.filter(line=>/^[<〈[]?\s*그림\s*\d/.test(line.text));
        const near=(image,line)=>line.bbox[1]>=image.bbox[3]-2&&line.bbox[1]-image.bbox[3]<60&&
            line.bbox[0]<image.bbox[2]&&line.bbox[2]>image.bbox[0];
        const singleCaptions=new Map();
        for(const image of pictureImages){
            const matches=captions.filter(line=>near(image,line));
            if(matches.length===1 && pictureImages.filter(other=>near(other,matches[0])).length===1)
                singleCaptions.set(image,matches[0]);
        }
        const underlays=new Set(mode==='reference'?pictureImages.filter(image=>
            positionedPages.includes(page.number)&&!singleCaptions.has(image)||lines.some(line=>overlap(line.bbox,image.bbox))):[]);

        // Hancom exports a large decoration as adjacent tiles; keep the whole grid together.
        for(let changed=true;changed;){changed=false;for(const image of pictureImages)if(!underlays.has(image)&&[...underlays].some(other=>{const a=image.bbox,b=other.bbox;return ((Math.abs(a[0]-b[2])<1||Math.abs(a[2]-b[0])<1)&&Math.min(a[3],b[3])-Math.max(a[1],b[1])>8)||((Math.abs(a[1]-b[3])<1||Math.abs(a[3]-b[1])<1)&&Math.min(a[2],b[2])-Math.max(a[0],b[0])>8);})){underlays.add(image);changed=true;}}
        for(const image of pictureImages.filter(i=>mode==='reference'||i.kind!=='text-raster').sort((a,b)=>positionedPages.includes(page.number)?a.operator-b.operator:a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0])){
            if(furniture({bbox:image.bbox},page))continue;
            // A decoration/photo underneath live PDF text must remain behind that text.
            if(underlays.has(image)){entries.push({y:-1,kind:'picture',images:[image],background:true,source:{page:page.number,imageIds:[image.id],bbox:image.bbox}});continue;}
            const previous=groups.at(-1);
            if(previous&&Math.abs(previous[0].bbox[1]-image.bbox[1])<4&&Math.abs(previous[0].bbox[3]-image.bbox[3])<8)previous.push(image);else groups.push([image]);
        }
        for(const images of groups){
            const top=Math.min(...images.map(i=>i.bbox[1])),bottom=Math.max(...images.map(i=>i.bbox[3]));
            const captionLine=images.length===1?singleCaptions.get(images[0]):
                captions.find(line=>images.some(image=>near(image,line)));
            const originalCaption=captionLine?.text;
            const labelLines=mode==='draft'&&captionLine?page.lines.filter(l=>l.bbox[1]>=bottom-1&&l.bbox[3]<captionLine.bbox[1]&&!/^(?:제\s*\d+\s*장|\d+(?:\.\d+){1,4})/.test(l.text)):[];
            if(mode==='draft')for(let i=entries.length-1;i>=0;i--)if(captionLine&&entries[i].source?.bbox===captionLine.bbox||labelLines.some(l=>entries[i].text===l.text&&Math.abs(entries[i].y-l.bbox[1])<1))entries.splice(i,1);
            const label=`그림 ${chapterNumber}-${++pictureNumber}`;
            entries.push({y:top,kind:'picture',images,labels:labelLines.map(l=>l.text).join('\n'),captionSource:captionLine,caption:mode==='reference'?(originalCaption||''):`<${label}> ${originalCaption?.replace(/^[<〈[]?\s*그림\s*\d+(?:\s*[-.]\s*\d+)*\s*[>〉\]]?\s*/,'')||'전기 분야 사진·그래프'}`,source:{page:page.number,imageIds:images.map(i=>i.id)},placeholder:mode==='draft'?'금회 사진·그래프를 등록하고 검토하세요.':'원문 그림을 확인하세요.'});
        }
        const sourceEntries=mode==='reference'?literalObjectParagraphs(entries,{restoreMissing:false}):entries;
        if(mode==='reference'&&analysis.pairedLearning?.pdfSourceSha256===analysis.source.sha256){
            const compact=s=>String(s||'').normalize('NFKC').replace(/\s+/g,'');
            for(const learned of analysis.pairedLearning.paragraphs.filter(p=>p.page===page.number)){
                const matched=learned.lineIndices.map(i=>sourceEntries.find(b=>!b.source?.titleOwner&&b.source?.line===i&&['paragraph','heading'].includes(b.kind)));
                if(!matched.length||matched.some(b=>!b)||compact(matched.map(b=>b.text).join(''))!==compact(learned.text)||learned.runs&&compact(learned.runs.map(r=>r.text).join(''))!==compact(learned.text))continue;
                if(new Set(learned.lineIndices).size!==learned.lineIndices.length)throw new Error('원본 문단 대응 줄이 중복되었습니다.');
                const first=matched[0],last=matched.at(-1),bbox=[Math.min(...matched.map(b=>b.source.bbox[0])),first.source.bbox[1],Math.max(...matched.map(b=>b.source.bbox[2])),last.source.bbox[3]];
                for(const row of matched)sourceEntries.splice(sourceEntries.indexOf(row),1);
                sourceEntries.push({...first,text:learned.text,pairedParagraph:learned,size:learned.typography.sizePt,fontFamily:learned.typography.font,source:{...first.source,bbox,lines:learned.lineIndices}});
            }
        }
        const ordered=mode==='reference'?groupPdfFigureGrid(sourceEntries,page):entries;
        ordered.sort((a,b)=>a.y-b.y);
        if(mode==='reference')markFractionLines(ordered,fractionFrames(page.decorationFills,page.remainingRules,page.tables));
        const bodyRight=page.widthPt-15;
        const planned=mode==='reference'?mergeHangingListParagraphs(pdfBodyParagraphs(ordered,bodyRight),bodyRight):ordered;
        if(mode==='draft'&&!planned.some(e=>e.kind==='paragraph'))planned.push({kind:'paragraph',text:'[금회 조사 결과·요약·진단·관리요점 및 개선사항 입력]',size:10});
        if(!planned.length&&page.kind!=='divider')planned.push({kind:'paragraph',text:mode==='reference'?'':`[PDF ${page.number}쪽의 내용을 원문과 대조하여 입력하세요.]`,size:10,source:{page:page.number}});
        if(mode==='reference'&&planned.length)planned[0].pageBreak=blocks.length>0;
        for(const entry of planned){const id=`block:${blocks.length}`;blocks.push({...entry,id});if(entry.source)mapping.push({blockId:id,...entry.source});}
    }
    if(blocks.length>20000)throw new Error('작성 내용이 한도를 넘습니다. PDF 쪽 범위를 나누세요.');
    if(mode==='reference'){
        const outside=analysis.pages.filter(p=>!selected.has(p.number)).flatMap(p=>pdfFurniture(p));
        classifyFurnitureScope([...furnitureAreas,...outside],analysis.pages);
    }
    if(mode==='reference'&&furnitureAreas.length)warnings.push('머리말·꼬리말은 원문 위치로 추정했습니다. 쪽별 내용과 개체 배치를 검토하세요.');
    if(mode==='reference'&&blocks.some(b=>b.text&&!b.fontFamily&&!b.blankPage))warnings.push('일부 PDF 글꼴을 특정하지 못했습니다. 글꼴 정보가 없는 이전 분석은 다시 분석하고, 해독하지 못한 글꼴은 원본 한글과 대조하세요.');
    if(mode==='reference'&&pages.some(p=>p.tables.some(t=>t.cells.some(c=>!c.fonts?.map(pdfFontFamily).find(Boolean)))))warnings.push('글꼴을 특정하지 못한 표 셀에는 기본 글꼴을 사용했습니다. 원본 한글의 표 서체를 확인해 지정하세요.');
    if(mode==='reference'&&blocks.some(b=>b.pairedParagraph))warnings.push('원본 쌍의 일치 문단은 원래 들여쓰기·글자 서식으로 묶었습니다. 문단 사이 흐름과 길이 변경 후 쪽 재배치는 한글에서 확인해야 합니다.');
    if(mode==='reference')warnings.push('PDF의 연속 줄을 위치와 글자 크기로 판단해 한글 문단으로 묶었습니다. 원래 문단 경계와 글자가 없는 그림 영역은 원본과 대조하세요.');
    if(mode==='reference'&&pages.some(p=>p.fontEvidence?.length))warnings.push('원본 PDF의 내장 글꼴명과 스트림 SHA를 연결했습니다. 한글의 실제 설치·대체 글꼴 및 표시 폭은 별도 검증해야 합니다.');
    const plan={schema:'hwpx-harness-pdf-authoring/1',projectId,mode,source:analysis.source,blocks,mapping,editedLocations,pageDecorations,fontEvidence:pages.flatMap(p=>(p.fontEvidence||[]).map(f=>({sourcePage:p.number,...f}))),furniture:furnitureAreas,positionedPages,imageSources:Object.fromEntries(pages.flatMap(p=>p.images.map(i=>[i.id,p.number]))),sourcePages:pages.map(p=>({number:p.number,kind:p.kind,chapter:p.chapter,widthPt:p.widthPt,heightPt:p.heightPt,printedPageNumber:pdfPrintedPageNumber(p),bodyTextRightPt:Math.max(0,...p.lines.filter(l=>!furniture(l,p)).map(l=>l.bbox[2]),...p.tables.map(t=>t.bbox[2]))})),dividerPages:pages.filter(p=>p.kind==='divider').map(p=>p.number),firstPageKind:pages[0].kind,sourcePageSize:{widthPt:pages[0].widthPt,heightPt:pages[0].heightPt},firstPrintedPageNumber:pdfPrintedPageNumber(pages[0]),reviewedReferenceText:analysis.pairedTextReviews||null,styleReference:settings.styleReference||null,pairedReference:analysis.pairedLearning?{referenceMaterialId:analysis.pairedLearning.referenceMaterialId,referenceSha256:analysis.pairedLearning.referenceSha256,pdfSourceSha256:analysis.source.sha256,matchedParagraphs:blocks.filter(b=>b.pairedParagraph).length,emphasisBindings:(analysis.pairedLearning.emphasis||[]).filter(e=>selected.has(e.page)),tableMarginBindings:blocks.filter(b=>b.kind==='table').flatMap(b=>b.table.cells.filter(c=>c.pairedMarginSource).map(c=>({pdfTableId:b.table.id,...c.pairedMarginSource,marginsHwpUnit:c.pairedMargins})))}:null,warnings,status:'review-required',reportReady:false};
    return settings.harnessVersion===1?linkChapter(plan,settings.skill??resolveChapterSkill()):plan;
}

export function writePdfHwpx(plan,{spec={},pictures={},fonts={assets:[],warnings:[]},installedFamilies,numberingAudit=true}={}) {
    if(plan?.schema!=='hwpx-harness-pdf-authoring/1'||!validHash(plan.source?.sha256)||!/^project:/.test(plan.projectId))throw new Error('PDF 작성 계획을 확인하세요.');
    if(plan.blocks.length>20000)throw new Error('작성 내용이 한도를 넘습니다.');
    const natural=plan.chapter?.version===1;
    const skill=plan.chapter?.skill;
    if(natural){
        spec={...spec,flowBodyPages:true,headingPagination:'paragraph',lineSpacingPercent:180};
        delete spec.styleFitProfile;
        for(const name of ['header','footer'])if((plan.origin==='input'||plan.useSkillParts)&&skill.parts?.[name])spec[name]=skill.parts[name];
    }
    const reproduce=isPdfReproduction(plan);
    if(reproduce){
        const blocks=recoverPageSources(plan);
        plan={...plan,blocks:blocks.some(b=>b.caption)?literalObjectParagraphs(blocks):blocks};
    }
    const hasStyleFitProfile=Object.hasOwn(spec,'styleFitProfile')&&spec.styleFitProfile!==undefined;
    if(hasStyleFitProfile)validateStyleFitProfile(spec.styleFitProfile);
    const requestedSize=spec.fontSizePt??10;
    if(!Number.isFinite(requestedSize)||requestedSize<5||requestedSize>24)throw new Error('본문 글자 크기는 5~24pt로 입력하세요.');
    for(const [key,min,max]of[['widthPercent',50,200],['spacingPercent',-50,50],['lineSpacingPercent',50,400]])if(spec[key]!=null&&(!Number.isFinite(spec[key])||spec[key]<min||spec[key]>max))throw new Error('출력 장평·자간·줄간격을 확인하세요.');
    if(reproduce)spec=reproductionSpec(spec);
    const styleProfile=hasStyleFitProfile?spec.styleFitProfile:null;
    let keptOcrRowBreaks=0;
    const roleFit=role=>styleProfile?.roles?.[role]||null;
    let id=100,header=base.header,totalPictureBytes=0;const chars=new Map(),extraChars=[],layoutParas=[],entries={},binaryItems=[],missingPictures=[],cellBorders=new Map(),assetMapping=[],cellLineEvidence=[],unresolvedCellLayout=[],vectorPathEvidence=[],chartWarnings=[];
    const roleStyles=documentRoleStyles(header),paraFormats=new Map();
    const bodyFont=String(spec.fontFamily||'함초롬바탕').slice(0,100);
    const bodySize=spec.fontSizePt??10;
    // Enter inherits the object run's character size. Use normal body text
    // for generated PDF anchors without changing any measured text runs.
    const anchorSize=natural?skill.roles.body?.sizePt??bodySize:reproduce?bodySize:5;
    if(spec.pageNumberFormat&&!['DIGIT','ROMAN_CAPITAL','ROMAN_SMALL'].includes(spec.pageNumberFormat))throw new Error('쪽 번호 형식을 확인하세요.');
    if(spec.pageNumberPosition&&!['TOP_LEFT','TOP_CENTER','TOP_RIGHT','BOTTOM_LEFT','BOTTOM_CENTER','BOTTOM_RIGHT','OUTSIDE_TOP','OUTSIDE_BOTTOM','INSIDE_TOP','INSIDE_BOTTOM'].includes(spec.pageNumberPosition))throw new Error('쪽 번호 위치를 확인하세요.');
    const charBase=header.match(/<hh:charPr\b[^>]*id="0"[^>]*>[\s\S]*?<\/hh:charPr>/)?.[0];
    const paraBase=header.match(/<hh:paraPr\b[^>]*id="0"[^>]*>[\s\S]*?<\/hh:paraPr>/)?.[0];
    if(!charBase||!paraBase)throw new Error('한글 기본 서식이 없습니다.');
    const charStart=Number(header.match(/<hh:charProperties itemCnt="(\d+)"/)?.[1]),paraStart=Number(header.match(/<hh:paraProperties itemCnt="(\d+)"/)?.[1]),borderId=Number(header.match(/<hh:borderFills itemCnt="(\d+)"/)?.[1])+1;
    const sourceFonts=new Map(),sourceTabs=new Map(),tabStart=Math.max(...[...header.matchAll(/<hh:tabPr\b[^>]*id="(\d+)"/g)].map(m=>Number(m[1])))+1,fontStart=Math.max(...[...header.matchAll(/<hh:font\b[^>]*id="(\d+)"/g)].map(m=>Number(m[1])))+1;
    const languages=['hangul','latin','hanja','japanese','other','symbol','user'];
    const installed=installedFamilies && new Set(installedFamilies.map(f=>f.toLowerCase()));
    const embeddable=new Set((fonts?.assets||[]).map(f=>String(f.family||'').toLowerCase()).filter(Boolean));
    const fontSubstitutions=new Map();
    const printFallbacks=new Map();
    const printSansFallback=installed&&['돋움','Dotum'].find(name=>installed.has(name.toLowerCase()));
    if(installed&&styleProfile?.roles){
        for(const [role,cfg]of Object.entries(styleProfile.roles)){
            if(cfg?.fontFamily){
                const key=cfg.fontFamily.toLowerCase();
                if(!installed.has(key)&&!embeddable.has(key))throw new Error(`프로파일(${role})에 지정한 서체 "${cfg.fontFamily}"를 설치 목록이나 문서 내장 서체에서 찾을 수 없습니다.`);
            }
        }
    }
    const pageFit=styleProfile?.page||null;
    const marginFit=pageFit?.margins||null;
    const appliedPageSamples=[];
    const appliedRoleSamples=new Map();
    const recordAppliedRole=(role,sample)=>{
        if(!role||!typographyRoles.includes(role)||!sample)return;
        if(!appliedRoleSamples.has(role))appliedRoleSamples.set(role,[]);
        appliedRoleSamples.get(role).push(sample);
    };
    const resolveCharFamily=family=>{
        if(installed && family && !installed.has(family.toLowerCase()) && !embeddable.has(family.toLowerCase())){
            if(!fontSubstitutions.has(family)){
                const sans=sourceWeight(family).sans || plan.fontEvidence?.some(f=>f.family===family&&f.weight?.sans);
                const candidates=sans?['함초롬돋움','HCR Dotum','맑은 고딕','Malgun Gothic','돋움','Dotum']:
                    ['함초롬바탕','HCR Batang','한컴바탕','바탕','Batang'];
                fontSubstitutions.set(family,candidates.find(f=>installed.has(f.toLowerCase()))||null);
            }
            // Keep the measured face in fontRef. A host-dependent fallback
            // belongs in substFont and must not replace the source family.
            return reproduce?family:fontSubstitutions.get(family)||family;
        }
        return family;
    };
    const charMeta=new Map();
    const char=(size,bold=false,family=bodyFont,color,typography)=>{
        family=resolveCharFamily(family);
        color=pdfColor(color)||'#000000';
        const charHeight=pt(size);
        // PDF horizontal transforms can be fractional. OWPML stores whole
        // percentages, and a fractional attribute can be read as default width.
        const ratio=Math.round(typography?.widthPercent??spec.widthPercent??100);
        const spacing=Math.round(typography?.spacingPercent??spec.spacingPercent??0);
        const key=JSON.stringify([charHeight,bold,family,color,ratio,spacing,typography?.italic,typography?.useFontSpace,typography?.underline]);
        if(chars.has(key))return chars.get(key);
        const next=charStart+chars.size;
        chars.set(key,next);
        charMeta.set(next,{fontSize:charHeight/100,bold:Boolean(bold),fontFamily:family,ratio,spacing});
        let xml=charBase.replace('id="0"',`id="${next}"`).replace(/height="\d+"/,`height="${charHeight}"`)
            .replace(/textColor="[^"]*"/,`textColor="${color}"`).replace(/<hh:bold\s*\/>/g,'');
        if(typography?.useFontSpace!==undefined){
            if(typeof typography.useFontSpace!=='boolean')throw new Error('글꼴 공백 사용 설정을 확인하세요.');
            xml=xml.replace(/useFontSpace="[01]"/,`useFontSpace="${typography.useFontSpace?1:0}"`);
        }
        for(const [tag,value]of [['ratio',ratio],['spacing',spacing]])
            xml=xml.replace(new RegExp(`<hh:${tag}\\b[^>]*\\/>`),`<hh:${tag} ${languages.map(lang=>`${lang}="${value}"`).join(' ')}/>`);
        if(family){
            if(!sourceFonts.has(family))sourceFonts.set(family,fontStart+sourceFonts.size);
            xml=xml.replace(/<hh:fontRef\b[^>]*\/>/,
                `<hh:fontRef ${languages.map(lang=>`${lang}="${sourceFonts.get(family)}"`).join(' ')}/>`);
        }
        if(typography?.italic||bold)xml=xml.replace('<hh:underline',
            `${typography?.italic?'<hh:italic/>':''}${bold?'<hh:bold/>':''}<hh:underline`);
        if(typography?.underline)xml=xml.replace(/<hh:underline\b[^>]*\/>/,`<hh:underline type="BOTTOM" shape="SOLID" color="${pdfColor(typography.underline)||color}"/>`);
        extraChars.push(xml);
        return next;
    };
    const widthMm=spec.widthMm??(plan.mode==='reference'&&plan.sourcePageSize?plan.sourcePageSize.widthPt*25.4/72:210),heightMm=spec.heightMm??(plan.mode==='reference'&&plan.sourcePageSize?plan.sourcePageSize.heightPt*25.4/72:297);
    if(!Number.isFinite(widthMm)||widthMm<100||widthMm>420||!Number.isFinite(heightMm)||heightMm<100||heightMm>594)throw new Error('출력 용지 크기를 확인하세요.');
    let width=pageFit?.width!=null?pt(pageFit.width):mm(widthMm),height=pageFit?.height!=null?pt(pageFit.height):mm(heightMm);
    const margins={left:marginFit?.left!=null?pt(marginFit.left):mm(spec.margins?.left??20),right:marginFit?.right!=null?pt(marginFit.right):mm(spec.margins?.right??20),top:marginFit?.top!=null?pt(marginFit.top):mm(spec.margins?.top??20),bottom:marginFit?.bottom!=null?pt(marginFit.bottom):mm(spec.margins?.bottom??20)};
    let usable=width-margins.left-margins.right;
    if(![width,height,...Object.values(margins)].every(Number.isFinite)||Object.values(margins).some(n=>n<0)||usable<mm(30)||height-margins.top-margins.bottom<mm(40))throw new Error('한글 용지 여백을 확인하세요.');
    const harnessBindings={pages:[],tables:[],paragraphs:[],formulaPanels:[]};
    const paragraph=(text,{size=10,bold=false,fontFamily=bodyFont,color,pageBreak=false,content='',tableCell=false,align,layout,pairedStyle,typography,runs,role,source,keepNext=false,keepLines=false,styleSpacing,preserveNativeMargins=false,reportedRole,skipBeforeOverride=false,effectiveSpaceBefore=null,preserveInkRatio=false,coalesceRuns=false}={})=>{
        const semanticRole=role||(tableCell?'tableBody':paragraphRole(text));
        const namedRole=natural&&source?.styleRole&&!tableCell&&!pairedStyle&&!source.formula?source.styleRole:semanticRole;
        if(natural&&source?.styleRole&&!tableCell&&!pairedStyle&&!source.formula&&!source.protected){
            layout=chapterParagraph(source,skill,layout);
            styleSpacing=null;
            const chosen=(!reproduce||plan.useSkillParts)&&skill.roles[namedRole]?.sizePt;
            if(chosen){
                size=chosen;
                if(runs)runs=runs.map(r=>r.typography?.sizePt<8?r:{...r,typography:{...r.typography,sizePt:chosen}});
            }
        }
        const metricRole=reportedRole||semanticRole;
        const cfg=source?.formula?null:roleFit(metricRole)||roleFit(semanticRole);
        const isContentPara=Boolean((text!=null&&String(text).trim().length>0)||runs?.some(r=>r.text&&r.text.trim().length>0)||reportedRole==='pageNumber');
        const flowSpacingScale=!pairedStyle&&layout?.spacing==='PERCENT'&&!layout.preservePitch&&isContentPara?cfg?.flowSpacingScale:null;
        const applyCfgRatio=cfg?.ratio!=null&&!preserveInkRatio;
        if(cfg&&isContentPara){
            if(cfg.fontSize!=null)size=cfg.fontSize;
            if(cfg.fontFamily!=null)fontFamily=cfg.fontFamily;
            if(cfg.bold!==undefined)bold=cfg.bold;
            if(applyCfgRatio||cfg.spacing!=null)typography={...typography,...(applyCfgRatio?{widthPercent:cfg.ratio}:{}),...(cfg.spacing!=null?{spacingPercent:cfg.spacing}:{})};
            if(runs?.length){
                const runBolds=runs.map(r=>Boolean(r.typography?.bold));
                const mixedBold=runBolds.some(b=>b!==runBolds[0]);
                const baseBold=runBolds.filter(Boolean).length*2>=runBolds.length;
                runs=runs.map(r=>{
                    const nextTypo={...r.typography};
                    if(cfg.fontSize!=null)nextTypo.sizePt=cfg.fontSize;
                    if(cfg.fontFamily!=null)nextTypo.font=cfg.fontFamily;
                    if(cfg.bold!==undefined)nextTypo.bold=mixedBold?(Boolean(nextTypo.bold)===baseBold?cfg.bold:Boolean(nextTypo.bold)):cfg.bold;
                    if(applyCfgRatio&&!r.preserveWidthRatio)nextTypo.widthPercent=cfg.ratio;
                    if(cfg.spacing!=null&&!r.sourceTrackingPreserved)nextTypo.spacingPercent=cfg.spacing;
                    return {...r,typography:nextTypo};
                });
            }
            if(!pairedStyle){
                if(!layout&&(cfg.lineSpacing!=null||cfg.spaceBefore!=null||cfg.spaceAfter!=null||cfg.indent!=null)){
                    layout={align,height:cfg.lineSpacing??spec.lineSpacingPercent??120,spacing:'PERCENT'};
                }
                if(layout){
                    layout={...layout};
                    if(cfg.lineSpacing!=null&&!layout.preserveContainerSpacing){layout.height=cfg.lineSpacing;layout.spacing='PERCENT';}
                    if(cfg.spaceBefore!=null&&!skipBeforeOverride&&!layout.preserveContainerSpacing)layout.before=cfg.spaceBefore;
                    if(cfg.spaceAfter!=null&&!layout.preserveContainerSpacing)layout.after=cfg.spaceAfter;
                    if(cfg.indent!=null){layout.left=cfg.indent>=0?cfg.indent:0;layout.indent=cfg.indent<0?cfg.indent:0;}
                }
            }
            if(styleSpacing&&(cfg.spaceBefore!=null||cfg.spaceAfter!=null)){
                styleSpacing={before:cfg.spaceBefore??styleSpacing.before,after:cfg.spaceAfter??styleSpacing.after};
            }
        }
        if(flowSpacingScale!=null){
            const scaled=value=>Math.round((value??0)*flowSpacingScale*100)/100;
            layout={...layout,height:Math.max(50,Math.min(400,Math.round(layout.height*flowSpacingScale))),
                before:scaled(layout.before),after:scaled(layout.after)};
            if(styleSpacing)styleSpacing={before:scaled(styleSpacing.before),after:scaled(styleSpacing.after)};
        }
        const level=plan.mode==='reference'?({chapterTitle:0,majorHeading:1,subheading:2})[semanticRole]:undefined;
        if(level!=null&&!pairedStyle)layout??={align,height:cfg?.lineSpacing??spec.lineSpacingPercent??140,spacing:'PERCENT'};
        const alignment={LEFT:0,CENTER:1,RIGHT:2,JUSTIFY:3}[align];
        let para=alignment==null?paraStart+(tableCell?1:0):paraStart+2+alignment;
        if(keepNext||keepLines)layout??={align,height:cfg?.lineSpacing??spec.lineSpacingPercent??140,spacing:'PERCENT'};
        if(layout||pairedStyle){
            para=paraStart+6+layoutParas.length;
            let style=pairedStyle?pairedParagraphStyle(paraBase,para,pairedStyle):paraBase.replace('id="0"',`id="${para}"`).replace('snapToGrid="1"','snapToGrid="0"')
                .replace(/<hh:align\b[^>]*\/>/,`<hh:align horizontal="${['LEFT','CENTER','RIGHT','JUSTIFY'].includes(layout.align)?layout.align:'LEFT'}" vertical="BASELINE"/>`)
                .replace(/<hh:lineSpacing\b[^>]*\/>/g,`<hh:lineSpacing type="${layout.spacing||'FIXED'}" value="${layout.spacing==='PERCENT'?layout.height:pt(layout.height)}" unit="HWPUNIT"/>`);
            if(reproduce||natural)style=style.replace('snapToGrid="1"','snapToGrid="0"').replace(/<hh:lineSpacing\b[^>]*\/>/g,
                `<hh:lineSpacing type="PERCENT" value="${reproductionLineSpacing}" unit="HWPUNIT"/>`);
            if(pairedStyle&&cfg&&isContentPara){
                if(cfg.lineSpacing!=null)style=style.replace(/<hh:lineSpacing\b[^>]*\/>/g,`<hh:lineSpacing type="PERCENT" value="${cfg.lineSpacing}" unit="HWPUNIT"/>`);
                if(cfg.spaceBefore!=null&&!skipBeforeOverride)style=style.replace(/<hc:prev\b[^>]*\/>/g,`<hc:prev value="${pt(cfg.spaceBefore)}" unit="HWPUNIT"/>`);
                if(cfg.spaceAfter!=null)style=style.replace(/<hc:next\b[^>]*\/>/g,`<hc:next value="${pt(cfg.spaceAfter)}" unit="HWPUNIT"/>`);
                if(cfg.indent!=null)style=style.replace(/<hc:left\b[^>]*\/>/g,`<hc:left value="${pt(cfg.indent>=0?cfg.indent:0)}" unit="HWPUNIT"/>`).replace(/<hc:intent\b[^>]*\/>/g,`<hc:intent value="${pt(cfg.indent<0?cfg.indent:0)}" unit="HWPUNIT"/>`);
            }
            if(layout&&!preserveNativeMargins){
                const lengths=pairedStyle?{}:{intent:layout.indent||0,left:layout.left||0,right:layout.right||0};
                for(const [key,length]of Object.entries({...lengths,prev:layout.before||0,...(layout.after?{next:layout.after}:{})}))
                    style=style.replace(new RegExp(`<hc:${key}\\b[^>]*\\/>`,'g'),`<hc:${key} value="${pt(length)}" unit="HWPUNIT"/>`);
            }
            if(!pairedStyle){
                if(keepNext)style=style.replace(/keepWithNext="0"/,'keepWithNext="1"');
                if(keepLines)style=style.replace(/keepLines="0"/,'keepLines="1"');
            }
            if(level!=null)style=style.replace(/<hh:heading\b[^>]*\/>/, '<hh:heading type="OUTLINE" idRef="0" level="'+level+'"/>');
            layoutParas.push(style);
        }
        if(layout?.tabs?.length){const positions=[...new Set(layout.tabs.map(pt))].sort((a,b)=>a-b);if(positions.some(p=>!Number.isInteger(p)||p<0||p>200000)||positions.length>100)throw new Error('PDF 줄의 원본 탭 위치를 확인하세요.');const key=positions.join(':');if(!sourceTabs.has(key))sourceTabs.set(key,{id:tabStart+sourceTabs.size,positions});layoutParas[layoutParas.length-1]=layoutParas.at(-1).replace(/tabPrIDRef="\d+"/,`tabPrIDRef="${sourceTabs.get(key).id}"`);}
        if(layout||pairedStyle){
            const signature=layoutParas.at(-1).replace(/(<hh:paraPr id=")\d+/, '$1_');
            if(paraFormats.has(signature)){layoutParas.pop();para=paraFormats.get(signature);}
            else paraFormats.set(signature,para);
        }
        const textXml=value=>value===null?'':`<hp:t>${String(value).split('\n').map(escape).join('<hp:lineBreak/>')}</hp:t>`;
        const runCharIds=[];
        let runXml;
        if(runs?.length){
            const items=runs.map((r,i)=>{
                const t=r.typography;
                const family=reproduce?t.font||fontFamily:(cfg&&isContentPara?cfg.fontFamily:null)||spec.fontFamily||t.font;
                const cid=char(t.sizePt,t.bold,family,t.color,t);
                runCharIds.push(cid);
                return {cid,tabBeforePt:r.tabBeforePt,content:i===0?content:'',text:r.text};
            });
            const merged=[];
            for(const item of items){
                const prev=merged.at(-1);
                if((coalesceRuns||(hasStyleFitProfile&&cfg))&&isContentPara&&prev&&!item.content&&!item.tabBeforePt&&item.text!=null&&prev.text!=null&&prev.cid===item.cid){
                    prev.text+=item.text;
                }else merged.push({...item});
            }
            runXml=merged.map(r=>`<hp:run charPrIDRef="${r.cid}">${r.content}${r.tabBeforePt?`<hp:t><hp:tab width="${pt(r.tabBeforePt)}" leader="0" type="0"/>${escape(r.text)}</hp:t>`:textXml(r.text)}</hp:run>`).join('');
        }else{
            const cid=char(size,bold,fontFamily,color,typography);
            runCharIds.push(cid);
            runXml=`<hp:run charPrIDRef="${cid}">${content}${textXml(text)}</hp:run>`;
        }
        if(isContentPara){
            const paraXml=para>=paraStart+6?layoutParas[para-paraStart-6]:null;
            let effLineSpacing=reproduce?reproductionLineSpacing:layout?.spacing==='PERCENT'?layout.height:undefined;
            if(effLineSpacing===undefined&&paraXml){
                const lsMatch=/<hh:lineSpacing\b[^>]*type="([^"]+)"[^>]*value="(\d+)"/.exec(paraXml);
                if(lsMatch&&lsMatch[1]==='PERCENT')effLineSpacing=Number(lsMatch[2]);
            }
            if(effLineSpacing===undefined&&!layout&&!pairedStyle)effLineSpacing=tableCell?120:(spec.lineSpacingPercent??140);
            const effBefore=effectiveSpaceBefore!=null?effectiveSpaceBefore:(paraXml?Number(/<hc:prev\b[^>]*value="(-?\d+)"/.exec(paraXml)?.[1]||0)/100:(layout?.before??0));
            const effAfter=paraXml?Number(/<hc:next\b[^>]*value="(-?\d+)"/.exec(paraXml)?.[1]||0)/100:(layout?.after??0);
            const effLeftVal=paraXml?Number(/<hc:left\b[^>]*value="(-?\d+)"/.exec(paraXml)?.[1]||0)/100:(layout?.left??0);
            const effIntentVal=paraXml?Number(/<hc:intent\b[^>]*value="(-?\d+)"/.exec(paraXml)?.[1]||0)/100:(layout?.indent??0);
            const effIndent=effIntentVal<0&&effLeftVal===0?effIntentVal:effLeftVal;
            for(const [index,cid] of runCharIds.entries()){
                const meta=charMeta.get(cid);
                if(!meta)continue;
                const {ratio:metaRatio,spacing:metaSpacing,...metaRest}=meta;
                recordAppliedRole(metricRole,{
                    ...metaRest,
                    ...(!((preserveInkRatio||runs?.[index]?.preserveWidthRatio)&&cfg?.ratio!=null)?{ratio:metaRatio}:{}),
                    ...(runs?.[index]?.sourceTrackingPreserved?{printCompatibleTracking:true}:{spacing:metaSpacing}),
                    ...(effLineSpacing!=null?{lineSpacing:effLineSpacing}:{}),
                    ...(flowSpacingScale!=null?{flowSpacingScale}:{}),
                    spaceBefore:effBefore,
                    spaceAfter:effAfter,
                    indent:effIndent,
                });
            }
        }
        let stylePara=para;
        if(styleSpacing && layout && (styleSpacing.before!==layout.before || styleSpacing.after!==layout.after)){
            // The named style references the cluster, even when this particular
            // paragraph has a local exception or begins a source sheet.
            const shape=layoutParas[para-paraStart-6].replace(/<hc:(prev|next) value="-?\d+"/g,
                (_,tag)=>`<hc:${tag} value="${pt(tag==='prev'?styleSpacing.before:styleSpacing.after)}"`);
            const key=shape.replace(/(<hh:paraPr id=")\d+/,'$1_');
            if(!paraFormats.has(key)){
                const ref=paraStart+6+layoutParas.length;
                paraFormats.set(key,ref);
                layoutParas.push(shape.replace(/(<hh:paraPr id=")\d+/,(_,prefix)=>prefix+ref));
            }
            stylePara=paraFormats.get(key);
        }
        const style=plan.mode==='reference'?roleStyles.bind(namedRole,text,stylePara,runCharIds[0],source):0;
        if((source?.bbox||source?.objectId)&&!source.inferredTitleBox)harnessBindings.paragraphs.push({object:id,objectId:source.objectId,sourcePages:source.sourcePages,page:source.page,bbox:source.bbox,fragments:source.fragments,titleOwner:source.titleOwner,formula:source.formula});
        return `<hp:p id="${id++}" paraPrIDRef="${para}" styleIDRef="${style}" pageBreak="${pageBreak?1:0}" columnBreak="0" merged="0">${runXml}</hp:p>`;
    };
    const subList=(text,options,paragraphs)=>`<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${options?.vertAlign==='TOP'?'TOP':'CENTER'}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${options?.paragraphXml??(paragraphs?paragraphs.map(p=>paragraph(p.text,{...options,pairedStyle:p.style,layout:p.layout,runs:p.runs,content:p.content||''})).join(''):paragraph(text,options))}</hp:subList>`;
    const floatingText=(text,line,options={})=>{
        const {rightLimit,...paragraphOptions}=options;
        const typography=line.pairedTypography,size=options.size||typography?.sizePt||line.size||10,bbox=line.bbox||line.source?.bbox,baseline=line.baseline??line.source?.baseline??bbox[3]-size*.15;
        const x=bbox[0],y=Math.max(0,baseline-size*.85),bottom=Math.min(height/100,y+size*2),right=Math.max(bbox[2],rightLimit??width/100-5);
        const runs=!typography&&!options.content&&line.runs?.map(r=>r.text).join('').trim()===text?line.runs.map(r=>{const out=pdfRunTypography(r,{font:line.fontFamily||line.fonts?.map(pdfFontFamily).find(Boolean)||bodyFont,sizePt:size,bold:line.bold,color:line.color});delete out.typography.useFontSpace;return out;}):undefined;
        const content=paragraph(text,{size,fontFamily:typography?.font||line.fontFamily||line.fonts?.map(pdfFontFamily).find(Boolean)||bodyFont,color:typography?.color||line.color,bold:typography?.bold??(line.bold||line.fonts?.some(f=>/bold|heavy|black/i.test(f))||false),typography,...paragraphOptions,runs,layout:{left:bbox[0]-x,before:0,height:size*1.2}});
        return pdfHwpxShape({id:id++,bbox:[x,y,right,bottom],text:content,zOrder:1000000+(line.paintOrder||0)});
    };
    const cellBorder=cell=>{
        if(plan.mode!=='reference'||!cell.borders)return 'default-table';
        const key=JSON.stringify({borders:cell.borders,background:pdfColor(cell.background)});
        if(!cellBorders.has(key))cellBorders.set(key,{id:borderId+1+cellBorders.size,cell});
        return cellBorders.get(key).id;
    };
    const figureCell=(cell,width,frame)=>{
        if(cell.label){
            const size=spec.fontSizePt??cell.label.size;
            return paragraph(cell.text,{source:cell.label.source,runs:pdfBodyRuns(cell.label,bodyFont,spec.fontSizePt),
                ...(roleFit('caption')?{role:'caption'}:{}),reportedRole:'caption',
                layout:{align:'CENTER',height:size*1.25,spacing:'AT_LEAST'}});
        }
        if(!cell.image)return paragraph('',{size:anchorSize,layout:{height:1}});
        const fit={width:Math.min(width,pt(frame.width)),height:pt(frame.height)};
        const picture=pictureXml({image:cell.image,fit},pictures[cell.image.id]);
        return paragraph(picture?null:`[원문 그림 누락: ${cell.image.id}]`,{size:anchorSize,content:picture||'',
            layout:{align:'CENTER',height:.01,spacing:'AT_LEAST'}});
    };
    const tableCellXml=(cell,w,h,content,padding,border,header)=>`<hp:tc name="" header="${header?1:0}" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="${border}">${content}<hp:cellAddr colAddr="${cell.column}" rowAddr="${cell.row}"/><hp:cellSpan colSpan="${cell.colSpan}" rowSpan="${cell.rowSpan}"/><hp:cellSz width="${w}" height="${h}"/><hp:cellMargin left="${padding.left}" right="${padding.right}" top="${padding.top}" bottom="${padding.bottom}"/></hp:tc>`;

    const tableXml=(table,available=usable,anchor='draft',offset=0,caption='',outMarginBottom=0,extraTopLead=0)=>{
        if(!Number.isInteger(table.rows)||!Number.isInteger(table.columns)||table.rows<1||table.rows>150||table.columns<1||table.columns>40||table.columnWidths.length!==table.columns||table.rowHeights.length!==table.rows||![...table.columnWidths,...table.rowHeights].every(n=>Number.isFinite(n)&&n>0)||table.cells.length>6000)throw new Error('복원할 표의 행·열·크기를 확인하세요.');
        if(table.cells.some(c=>![c.row,c.column,c.rowSpan,c.colSpan].every(Number.isInteger)||c.row<0||c.column<0||c.rowSpan<1||c.colSpan<1||c.row+c.rowSpan>table.rows||c.column+c.colSpan>table.columns||typeof c.text!=='string'||c.text.length>100000))throw new Error('복원할 표의 셀 범위를 확인하세요.');
        const total=table.columnWidths.reduce((n,v)=>n+v,0),paper=anchor==='paper'||anchor==='parallel',tableWidth=plan.mode==='reference'?(paper?pt(total):Math.min(available,pt(total))):available,scale=tableWidth/Math.max(1,total);
        const occupied=new Set();for(const c of table.cells)for(let r=c.row;r<c.row+c.rowSpan;r++)for(let k=c.column;k<c.column+c.colSpan;k++){const slot=r*table.columns+k;if(occupied.has(slot))throw new Error('복원할 표의 병합 셀이 겹칩니다.');occupied.add(slot);}if(occupied.size!==table.rows*table.columns)throw new Error('복원할 표에 누락된 셀이 있습니다.');
        const figureGrid=table.figureGrid===true;
        const tableBodyCfg=!figureGrid?roleFit('tableBody'):null;
        const rowHeightScale=tableBodyCfg?.rowHeightScale??1;
        let consumed=0,totalWidth=0;const widths=table.columnWidths.map(w=>{consumed+=w;const edge=Math.round(consumed*scale),value=edge-totalWidth;totalWidth=edge;return value;}),heights=table.rowHeights.map(h=>Math.max(plan.mode==='reference'?1:1400,pt(h*rowHeightScale)));
        if(!figureGrid)recordAppliedRole('tableBody',{rowHeightScale});
        if(widths.some(w=>w<1))throw new Error('복원할 표의 열 너비가 너무 작습니다.');
        const gridBorder=figureGrid?cellBorder({borders:{}}):null;
        const gridPadding={left:0,right:0,top:0,bottom:0};
        let rows='';
        for(let row=0;row<table.rows;row++)rows+=`<hp:tr>${table.cells.filter(c=>c.row===row).sort((a,b)=>a.column-b.column).map(cell=>{
            const w=widths.slice(cell.column,cell.column+cell.colSpan).reduce((n,v)=>n+v,0),h=heights.slice(cell.row,cell.row+cell.rowSpan).reduce((n,v)=>n+v,0);
            if(figureGrid){
                const content=subList('',{vertAlign:table.panelGrid?'TOP':'CENTER',paragraphXml:table.panelGrid?cell.content:figureCell(cell,w,table.pictureFrame)});
                return tableCellXml(cell,w,h,content,cell.padding??gridPadding,gridBorder,false);
            }
            if(cell.bodyPicture){
                const image=cell.bodyPicture,box=image.bbox;
                const graphic=pictureXml({image,fit:{width:Math.min(w,pt(box[2]-box[0])),height:pt(box[3]-box[1])}},pictures[image.id]);
                const content=subList('',{vertAlign:'TOP',paragraphXml:paragraph('',{size:anchorSize,content:graphic,layout:{height:.01,spacing:'AT_LEAST'}})});
                const padding={left:Math.max(0,pt(box[0]-cell.bbox[0])),top:Math.max(0,pt(box[1]-cell.bbox[1])),right:0,bottom:0};
                return tableCellXml(cell,w,h,content,padding,cellBorder(cell),false);
            }
            const reference=plan.mode==='reference',family=(!reference&&spec.fontFamily)||cell.fonts?.map(pdfFontFamily).find(Boolean)||
                cell.runs?.map(r=>pdfFontFamily(r.style?.font)).find(Boolean)||
                cell.lines?.flatMap(l=>l.runs??[]).map(r=>pdfFontFamily(r.style?.font)).find(Boolean)||bodyFont;
            const nativePadding=verifiedCellMargins(cell,plan),pdfLayout=!nativePadding?verifiedPdfCellLines(cell,plan):null;
            const numericScale=reference&&anchor==='parallel'&&!nativePadding&&cellHasNumericScale(cell);
            const scalePadding=numericScale?{left:0,right:0,top:Math.max(0,pt(cell.lines[0].baseline-cell.bbox[1]-cell.lines[0].size*.85)),bottom:0}:null;
            const padding=nativePadding||scalePadding||pdfLayout?.padding||{left:Math.min(250,Math.floor(w/10)),right:Math.min(250,Math.floor(w/10)),top:Math.min(180,Math.floor(h/10)),bottom:Math.min(180,Math.floor(h/10))};
            const format=verifiedCellTextFormat(cell,plan);
            const isHeader=table.headerRows==null ? row===0 : Array.from({length:cell.rowSpan},(_,i)=>row+i).every(r=>table.headerRows.includes(r));
            const coverHeader=reference&&table.coverSummary&&row===0;
            const coverFill=reference&&table.coverSummary?(coverHeader?'#14324A':'#FFFFFF'):null;
            const foreground=coverHeader?'#FFFFFF':reference?cell.color:undefined;
            // Multiple observed source lines have individual x origins. A
            // nearly full-width line is not evidence of centred paragraphs.
            const linesForStyle=pdfLayout?.lines||((cell.underlines?.length||table.id?.includes(':frame')) &&
                cell.lines?.every(l=>l.runs?.length) && cell.lines.map(l=>l.text).join('\n')===cell.text ? cell.lines : null);
            const pdfParagraphs=linesForStyle?.map((l,i,all)=>{
                const tabs=l.runs.filter(r=>r.tabBeforePt).map(r=>r.bbox[0]-l.bbox[0]),positioned=all.length>1;
                const left=!positioned&&!tabs.length&&['CENTER','RIGHT'].includes(l.align)?0:Math.max(0,l.bbox[0]-cell.bbox[0]);
                const runs=l.runs.map(r=>{
                    const run=pdfRunTypography(r,{font:family,sizePt:l.size??cell.size});
                    const middle=(r.bbox[0]+r.bbox[2])/2;
                    const mark=cell.underlines?.find(u=>u.line===i && middle>=u.start-1 && middle<=u.end+1);
                    if(mark)run.typography.underline=mark.color||'#000000';
                    return run;
                });
                return {text:l.text,runs,layout:{align:tabs.length||positioned?'LEFT':l.align,left,tabs,before:0,
                    height:all[i+1]?all[i+1].baseline-l.baseline:l.size*1.2}};
            });
            if(pdfLayout)cellLineEvidence.push({source:cell.geometrySource,padding,lines:pdfLayout.lines.map(l=>({text:l.text,bbox:l.bbox,baseline:l.baseline,align:l.align,runs:l.runs})),nativeVerified:false});
            else if(!nativePadding&&cell.geometrySource&&cell.text.trim())unresolvedCellLayout.push({source:cell.geometrySource,reason:'Source line geometry did not satisfy supported complete/bounded cell layout; default layout retained for review.'});
            const scaleParagraphs=numericScale?cell.lines.map((line,i,all)=>({text:line.text,
                layout:{align:'CENTER',height:i+1<all.length?all[i+1].baseline-line.baseline:line.size}})):null;
            let paragraphs=format?.paragraphs||scaleParagraphs||(reference?flowingCellParagraphs(cell,pdfParagraphs,natural):pdfParagraphs);
            if(reference&&!format&&!pdfParagraphs&&cell.text.trim()){
                // Preserve measured run faces even without verified padding
                // or line placement. Only reuse a complete, exact text match.
                const sourceLines=cell.lines?.length?cell.lines:[cell];
                if(sourceLines.map(l=>l.text).join('\n')===cell.text&&sourceLines.every(l=>
                    l.runs?.length&&l.runs.map(r=>r.text).join('').trim()===l.text)){
                    const styled=sourceLines.map((l,i)=>({text:l.text,layout:scaleParagraphs?.[i]?.layout??{align:cell.align},
                        runs:l.runs.map(r=>pdfRunTypography(r,{font:family,sizePt:l.size??cell.size,bold:cell.bold,color:foreground}))}));
                    paragraphs=scaleParagraphs?styled:flowingCellParagraphs(cell,styled,natural);
                }
            }
            if(coverHeader&&paragraphs)paragraphs=paragraphs.map(p=>({...p,runs:p.runs?.map(r=>
                ({...r,typography:{...r.typography,color:foreground,bold:true}}))}));
            let cellRastersXml='',forceCellTop=false;
            if(cell.cellRasters?.length){
                const rasterGroups=[];
                for(const image of [...cell.cellRasters].sort((a,b)=>a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0])){
                    let grp=rasterGroups.at(-1);
                    if(!grp||Math.abs(grp.bbox[1]-image.bbox[1])>1.5){grp={bbox:[...image.bbox],images:[]};rasterGroups.push(grp);}
                    grp.bbox[0]=Math.min(grp.bbox[0],image.bbox[0]);grp.bbox[1]=Math.min(grp.bbox[1],image.bbox[1]);
                    grp.bbox[2]=Math.max(grp.bbox[2],image.bbox[2]);grp.bbox[3]=Math.max(grp.bbox[3],image.bbox[3]);
                    grp.images.push(image);
                }
                const cellTop=cell.bbox[1]+padding.top/100,cellLeft=cell.bbox[0]+padding.left/100;
                const innerW=Math.max(10,(w-padding.left-padding.right)/100);
                const inlineSingle=rasterGroups.length===1&&!pdfLayout&&!format&&cell.lines?.length===1&&
                    cell.text.trim().length<=4&&rasterGroups[0].bbox[0]>=cell.lines[0].bbox[0]-1&&
                    Math.abs(rasterGroups[0].bbox[1]-cell.lines[0].bbox[1])<=4;
                if(inlineSingle){
                    const grp=rasterGroups[0];
                    const picObj=grp.images.length===1?pictures[grp.images[0].id]:compositeRasterRow(grp.images,pictures,grp.bbox);
                    const fitW=Math.min(grp.bbox[2]-grp.bbox[0],Math.max(10,innerW-cell.text.trim().length*(cell.size||9)-4));
                    const fitH=(grp.bbox[3]-grp.bbox[1])*(fitW/Math.max(1,grp.bbox[2]-grp.bbox[0]));
                    const imgXml=picObj?pictureXml({
                        image:{id:grp.images[0].id,kind:'text-raster',bbox:grp.bbox,operator:grp.images[0].operator},
                        fit:{width:pt(fitW),height:pt(fitH)},
                        sourceAssets:grp.images.slice(1).map(im=>({id:im.id,sourcePage:cell.geometrySource?.page,bbox:im.bbox,kind:'text-raster'}))
                    },picObj):'';
                    if(imgXml){
                        const prefix=cell.text.trim()?`<hp:t>${escape(cell.text)} </hp:t>`:'';
                        paragraphs=[{...(paragraphs?.[0]||{}),text:null,content:prefix+imgXml,runs:undefined}];
                        cellRastersXml='';
                    }
                }else{
                    forceCellTop=true;
                    const firstLeft=paragraphs?.[0]?.layout?.left||0;
                    cellRastersXml=rasterGroups.map(grp=>{
                        const picObj=grp.images.length===1?pictures[grp.images[0].id]:compositeRasterRow(grp.images,pictures,grp.bbox);
                        if(!picObj)return '';
                        const fitW=Math.min(grp.bbox[2]-grp.bbox[0],Math.max(10,innerW-Math.max(0,grp.bbox[0]-cellLeft)));
                        const fitH=(grp.bbox[3]-grp.bbox[1])*(fitW/Math.max(1,grp.bbox[2]-grp.bbox[0]));
                        return pictureXml({
                            image:{id:grp.images[0].id,kind:'text-raster',bbox:grp.bbox,operator:grp.images[0].operator},
                            fit:{width:pt(fitW),height:pt(fitH)},
                            sourceAssets:grp.images.slice(1).map(im=>({id:im.id,sourcePage:cell.geometrySource?.page,bbox:im.bbox,kind:'text-raster'})),
                            relative:{vertRelTo:'PARA',horzRelTo:'PARA',vertOffset:pt(grp.bbox[1]-cellTop),horzOffset:pt(grp.bbox[0]-cellLeft-firstLeft),textWrap:'IN_FRONT_OF_TEXT'}
                        },picObj);
                    }).filter(Boolean).join('');
                    if(cellRastersXml&&paragraphs?.length)paragraphs=[{...paragraphs[0],content:cellRastersXml+(paragraphs[0].content||'')},...paragraphs.slice(1)];
                }
            }
            const content=subList(cell.text,{
                size:reference&&Number.isFinite(cell.size)?Math.max(5,Math.min(72,cell.size)):9,
                source:{page:cell.geometrySource?.page,bbox:cell.bbox,tableId:table.id,cellId:cell.id,
                    objectId:table.objectId?table.objectId+'/cell/'+(cell.id??[cell.row,cell.column].join('-')):undefined},
                fontFamily:family,color:foreground,align:format?.align||(reference?cell.align:undefined)||(plan.origin==='input'?skill.roles.tableBody?.align:undefined),
                vertAlign:(pdfLayout||numericScale||forceCellTop)?'TOP':undefined,tableCell:true,
                content:!paragraphs?.length?cellRastersXml:'',
                bold:reference?coverHeader||Boolean(cell.bold||cell.fonts?.some(f=>/bold|heavy|black/i.test(f)||unambiguousBoldFamily(pdfFontFamily(f)))||unambiguousBoldFamily(family)):isHeader
            },paragraphs);
            return tableCellXml(cell,w,h,content,padding,cellBorder(coverFill?{...cell,background:coverFill}:cell),isHeader);
        }).join('')}</hp:tr>`;
        // Hancom otherwise applies the paragraph's 180% pitch to the full
        // inline object height on reflow. Floating figure grids keep their offsets.
        const floatingGrid=figureGrid&&!table.panelGrid;
        const position=paper?`<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="${anchor==='parallel'?0:1}" allowOverlap="${anchor==='parallel'?1:0}" holdAnchorAndSO="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="${pt(table.bbox[1])}" horzOffset="${pt(table.bbox[0])}"/>`:
            `<hp:pos treatAsChar="${floatingGrid?0:1}" affectLSpacing="${floatingGrid&&anchor==='body'?1:0}" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${pt(offset)}" horzOffset="0"/>`;
        const outMargin=anchor==='draft'?283:0;
        const extraTop=(anchor==='body'?Math.max(0,pt(tableBodyCfg?.gapBeforeAdjustment??0)):0)+pt(extraTopLead);
        const extraBottom=anchor==='body'?Math.max(0,pt(tableBodyCfg?.gapAfterAdjustment??0)):0;
        if(anchor==='body'&&!figureGrid&&tableBodyCfg)recordAppliedRole('tableBody',{
            gapBeforeAdjustment:tableBodyCfg.gapBeforeAdjustment,gapAfterAdjustment:tableBodyCfg.gapAfterAdjustment});
        const border=gridBorder??(plan.mode==='reference'&&table.cells.every(c=>c.borders)?1:'default-table');
        const inMargin=figureGrid?'left="0" right="0" top="0" bottom="0"':'left="250" right="250" top="180" bottom="180"';
        if(table.id)harnessBindings.tables.push({source:table.id,object:id});
        return `<hp:tbl id="${id++}" zOrder="0" numberingType="${figureGrid?'NONE':'TABLE'}" textWrap="${anchor==='parallel'?'IN_FRONT_OF_TEXT':'TOP_AND_BOTTOM'}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="${figureGrid||anchor==='parallel'?'NONE':'CELL'}" repeatHeader="${figureGrid||table.headerRows?.length===0?0:1}" rowCnt="${table.rows}" colCnt="${table.columns}" cellSpacing="0" borderFillIDRef="${border}" noAdjust="0"><hp:sz width="${tableWidth}" widthRelTo="ABSOLUTE" height="${heights.reduce((n,h)=>n+h,0)}" heightRelTo="ABSOLUTE" protect="0"/>${position}<hp:outMargin left="0" right="0" top="${outMargin+extraTop}" bottom="${(outMarginBottom||outMargin)+extraBottom}"/>${caption}<hp:inMargin ${inMargin}/>${rows}</hp:tbl>`;
    };
    const pictureXml=(block,picture)=>{
        const tiles=block.image.tileParts;
        if(tiles)picture=tiledPicture(block.image,pictures);
        if(!picture?.bytes){missingPictures.push(block.image.id);return null;}
        if(picture.bytes.length>MAX_HWPX_PNG_BYTES||(totalPictureBytes+=picture.bytes.length)>MAX_PDF_PICTURES_BYTES)throw new Error(`원문 그림 ${block.image.id}의 크기 한도를 넘습니다. 그림이 빠진 작성본은 저장하지 않습니다. 범위를 나누어 변환하세요.`);
        if(![picture.width,picture.height].every(n=>Number.isInteger(n)&&n>0&&n<20000)||[137,80,78,71,13,10,26,10].some((n,i)=>picture.bytes[i]!==n))throw new Error('한글에 넣을 그림은 검증된 PNG여야 합니다.');
        const imageId=`image${binaryItems.length}`,ratio=picture.height/picture.width;
        const sourceWidth=pt(block.image.bbox[2]-block.image.bbox[0]),sourceHeight=pt(block.image.bbox[3]-block.image.bbox[1]);
        const fitScale=block.fit?Math.min(block.fit.width/picture.width,block.fit.height/picture.height):0;
        const w=block.fit?Math.max(1,Math.round(picture.width*fitScale)):block.background?sourceWidth:Math.min(usable,sourceWidth);
        const h=block.fit?Math.max(1,Math.round(picture.height*fitScale)):plan.mode==='reference'?Math.round(sourceHeight*w/sourceWidth):Math.round(w*ratio);
        if(block.rasterRow)block.rasterRow.inlineHeight=Math.max(block.rasterRow.inlineHeight??0,h/100);
        entries[`BinData/${imageId}.png`]=picture.bytes instanceof Uint8Array?picture.bytes:new Uint8Array(picture.bytes);binaryItems.push(imageId);
        assetMapping.push({binaryItemId:imageId,object:id,sourceImageId:block.image.id,sourcePage:block.sourcePage??plan.imageSources?.[block.image.id],kind:block.image.kind==='text-raster'?'text-raster':'figure',bbox:tiles?.[0].bbox??block.image.bbox,editableText:false,method:picture.method||'source-pixels'});
        for(const tile of tiles?.slice(1)??[])assetMapping.push({binaryItemId:imageId,sourceImageId:tile.id,
            sourcePage:block.sourcePage??plan.imageSources?.[tile.id],kind:'figure',bbox:tile.bbox,editableText:false,method:picture.method});
        for(const extra of block.sourceAssets||[])assetMapping.push({binaryItemId:imageId,sourceImageId:extra.id,sourcePage:extra.sourcePage??plan.imageSources?.[extra.id],kind:extra.kind||'text-raster',bbox:extra.bbox,editableText:false,method:picture.method||'source-pixels'});
        const matrix='<hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>';
        const position=block.relative
            ?`treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="${block.relative.vertRelTo||'PARA'}" horzRelTo="${block.relative.horzRelTo||'COLUMN'}" vertAlign="TOP" horzAlign="LEFT" vertOffset="${block.relative.vertOffset}" horzOffset="${block.relative.horzOffset}"`
            :block.background?`treatAsChar="0" affectLSpacing="0" flowWithText="0" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="${pt(block.image.bbox[1])}" horzOffset="${pt(block.image.bbox[0])}"`:
            `treatAsChar="1" affectLSpacing="${!reproduce&&block.fit?1:0}" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"`;
        const textWrap=block.relative?.textWrap||(block.background?'BEHIND_TEXT':'TOP_AND_BOTTOM');
        return `<hp:pic id="${id++}" zOrder="${Number.isInteger(block.image.operator)?block.image.operator:0}" numberingType="PICTURE" textWrap="${textWrap}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${id++}" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="${w}" height="${h}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.round(w/2)}" centerY="${Math.round(h/2)}" rotateimage="1"/><hp:renderingInfo>${matrix}</hp:renderingInfo><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:imgRect><hp:imgClip left="0" right="${w}" top="0" bottom="${h}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${w}" dimheight="${h}"/><hc:img binaryItemIDRef="${imageId}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:effects/><hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos ${position}/><hp:outMargin left="0" right="0" top="0" bottom="${block.outMarginBottom||0}"/>${block.captionXml||''}</hp:pic>`;
    };
    const startPageNumber=spec.startPageNumber??plan.firstPrintedPageNumber??1;
    if(!Number.isInteger(startPageNumber)||startPageNumber<1||startPageNumber>99999)throw new Error('시작 쪽 번호를 확인하세요.');
    const controlText=(name,text,applyPageType='BOTH',content='')=>{
        const controlId=id++,body=(text?paragraph(text,{role:name,size:9,align:spec[`${name}Align`]||'LEFT'}):'')+content;
        // Retain the empty control that blocks inheritance, but give its list a valid empty paragraph.
        return `<hp:ctrl><hp:${name} id="${controlId}" applyPageType="${applyPageType}"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${body||paragraph('',{role:name})}</hp:subList></hp:${name}></hp:ctrl>`;
    };
    const perPage=plan.mode==='reference'&&Array.isArray(plan.sourcePages)&&plan.sourcePages.length>0;
    const requestedFlow=spec.flowBodyPages??true;
    const preserveSourcePageStarts=perPage&&requestedFlow&&styleProfile?.preserveSourcePageStarts===true;
    const flowBodyPages=requestedFlow&&!preserveSourcePageStarts;
    const headingPagination=spec.headingPagination??'paragraph';
    if(!['paragraph','hybrid','measured'].includes(headingPagination))throw new Error('소제목 쪽 나눔 방식을 확인하세요.');
    // Linked titles request a keep only after flow determines the next object.
    const useKeeps=(perPage||natural) && requestedFlow && headingPagination!=='measured';
    const protection=block=>({
        keepNext:useKeeps && block.kind==='heading',
        keepLines:useKeeps && ['heading','paragraph'].includes(block.kind) && (block.flowLines?.length??1)<=3
    });
    if(perPage&&(plan.sourcePages.length>300||new Set(plan.sourcePages.map(p=>p.number)).size!==plan.sourcePages.length||plan.blocks.some(b=>!plan.sourcePages.some(p=>p.number===b.source?.page))))throw new Error('복원 페이지와 본문의 연결을 확인하세요.');
    const headerMargin=pageFit?.headerOffset!=null?pt(pageFit.headerOffset):(spec.margins?.header==null?2000:mm(spec.margins.header)),defaultFooter=pageFit?.footerOffset!=null?pt(pageFit.footerOffset):(spec.margins?.footer==null?2000:mm(spec.margins.footer)),gutter=mm(spec.margins?.gutter??0);
    if([headerMargin,defaultFooter,gutter].some(n=>!Number.isFinite(n)||n<0||n>mm(100)))throw new Error('머리말·꼬리말·제본 여백을 확인하세요.');
    const pageGroups=perPage?plan.sourcePages.map(page=>({page,blocks:plan.blocks.filter(b=>b.source?.page===page.number)})):[{page:{kind:plan.firstPageKind,printedPageNumber:plan.firstPrintedPageNumber},blocks:plan.blocks}];
    const paragraphSpacing=!natural&&useKeeps && headingPagination==='paragraph'?learnParagraphSpacing(pageGroups):null;
    const sectionBodies=[],sectionSources=[],furnitureCoordinateEvidence=[],furnitureRuleEvidence=[],furniturePageNumberEvidence=[],graphPartitionEvidence=[],sourceMarginEvidence=[],dividerTitleEvidence=[],adjacentTableEvidence=[];
    const titleBoundaries=[];
    const defaultMargins={...margins};
    const unambiguousBoldFamily=family=>{
        if(!family)return false;
        if(sourceWeight(family).bold)return true;
        const hits=(plan.fontEvidence||[]).filter(f=>pdfFontFamily(f.family)===family||f.family===family);
        return hits.length>0&&hits.every(f=>f.weight?.bold===true);
    };
    const lineSegment=(height,width,top=0,spacing=0,flags=393216)=>`<hp:linesegarray><hp:lineseg textpos="0" vertpos="${top}" vertsize="${height}" textheight="${height}" baseline="${Math.round(height*.85)}" spacing="${spacing}" horzpos="0" horzsize="${width}" flags="${flags}"/></hp:linesegarray>`;
    const captionStyle=block=>{
        if(plan.mode!=='reference'||!block.captionSource)return {size:10,bold:block.kind==='table'};
        const src=block.captionSource;
        const family=spec.fontFamily||src.fontFamily||src.fonts?.map(pdfFontFamily).find(Boolean)||src.runs?.map(r=>r.typography?.font||pdfFontFamily(r.style?.font)).find(Boolean)||bodyFont;
        const bold=Boolean(src.bold||src.runs?.some(r=>r.typography?.bold||r.style?.bold||r.style?.fontInfo?.weight?.bold)||src.fonts?.some(f=>/bold|heavy|black/i.test(f)||unambiguousBoldFamily(pdfFontFamily(f)))||unambiguousBoldFamily(family));
        return {sourceFontSpace:true,size:src.size||10,fontFamily:family,color:src.color,bold};
    };
    function objectCaption(block,side,bounds) {
        if(reproduce||!block.caption)return '';
        const role=side==='TOP'?'tableCaption':'caption';
        const capCfg=roleFit(role);
        const frame=block.captionSource?.bbox&&block.captionSource;
        const size=frame?.size||10;
        const baseline=frame?.baseline??(frame&&frame.bbox[3]-.15*size);
        const rawGap=frame&&bounds ? (side==='TOP'?bounds[1]-baseline-.15*size:baseline-.8*size-bounds[3]):3;
        const gap=capCfg?.captionGap??rawGap;
        const appliedGap=Math.max(0,gap);
        recordAppliedRole(role,{captionGap:appliedGap});
        const captionBox=block.captionSource?.bbox;
        const centered=side==='BOTTOM' && bounds && captionBox &&
            Math.abs(captionBox[0]+captionBox[2]-bounds[0]-bounds[2])<=12;
        const options={...captionStyle(block),role,vertAlign:'TOP',align:centered?'CENTER':undefined};
        let captionParagraph=paragraph(block.caption,options);
        const line=block.captionSource;
        // Keep the printer's single-line height and baseline available to readers
        // that otherwise estimate a much smaller caption box. No forced wraps.
        if(line?.bbox && bounds && !line.vertical && !/[\r\n]/.test(block.caption) &&
            line.bbox[2]-line.bbox[0]<=bounds[2]-bounds[0] && plan.mode==='reference'){
            const height=pt(nominalPrintSize(capCfg?.fontSize??line.size??10)),width=pt(bounds[2]-bounds[0]);

            captionParagraph=captionParagraph.replace(/<\/hp:p>$/,lineSegment(height,width)+'</hp:p>');
        }
        const content=subList('',{...options,paragraphXml:captionParagraph});
        return `<hp:caption side="${side}" fullSz="0" width="8504" gap="${pt(appliedGap)}" lastWidth="0">${content}</hp:caption>`;
    }
    function figureBandXml(band) {
        const {rows,box}=band;
        const picture=item=>pictureXml({image:item.image,sourcePage:item.page,
            fit:{width:pt(item.box[2]-item.box[0]),height:pt(item.box[3]-item.box[1])}},pictures[item.image.id]);
        const first=rows[0].items;
        if(rows.length===1 && first.length===1 && !rows[0].label)return picture(first[0]);
        const columnWidths=first.map((p,i)=>(first[i+1]?.box[0]??box[2])-p.box[0]);
        const cells=[],rowHeights=[];
        for(const [i,r] of rows.entries()){
            const row=rowHeights.length,label=r.label,labelBox=label?.source.bbox;
            const end=rows[i+1]?.box[1]??Math.max(r.box[3],labelBox?.[3]??0);
            rowHeights.push((labelBox?Math.max(r.box[3],labelBox[1]):end)-r.box[1]);
            for(const [column,p] of r.items.entries())cells.push({row,column,rowSpan:1,colSpan:1,text:'',
                padding:{left:0,right:0,top:pt(Math.max(0,p.box[1]-r.box[1])),bottom:0},
                content:paragraph('',{size:anchorSize,content:picture(p),layout:{height:.01,spacing:'AT_LEAST'}})});
            if(labelBox){
                rowHeights.push(Math.max(.01,end-Math.max(r.box[3],labelBox[1])));
                const runs=pdfBodyRuns(label,bodyFont,spec.fontSizePt);
                cells.push({row:row+1,column:0,rowSpan:1,colSpan:first.length,text:label.text,
                    content:paragraph(label.text,{size:label.size,runs,role:'caption',source:label.source,
                        layout:{left:Math.max(0,labelBox[0]-box[0]),tabs:label.runs?.filter(r=>r.tabBeforePt).map(r=>r.bbox[0]-labelBox[0]),
                            height:100,spacing:'PERCENT'}})});
            }
        }
        return tableXml({bbox:box,rows:rowHeights.length,columns:first.length,columnWidths,rowHeights,cells,headerRows:[],
            figureGrid:true,panelGrid:true},usable,'body');
    }
    let previousPage=null;
    const furnitureVersions=new Map();
    const oppositeSideMarker='<!--opposite-side-furniture-->';
    const headingBreakEvidence=[],headingClearances=[],headerBands=new Map();
    const bodyBottoms=observedBodyBottoms(pageGroups);
    const bodyOrigins=perPage?measuredBodyOrigins(pageGroups):new Map();
    const collectWrappedBodyRights=(blocks,pageDec,pageWidthPt)=>{
        const rights=[];
        for(const b of blocks){
            if(b.kind!=='paragraph'||b.pairedParagraph||b.vertical||b.source?.ocr||!b.source?.bbox)continue;
            if((b.source.roleEvidence?.role||paragraphRole(b.text))!=='body')continue;
            if(enclosingPdfTextContainer(b.source.bbox,pageDec?.fills,pageWidthPt,pageDec?.rules,b.paintOrder))continue;
            const candidates=b.flowLines?.length>=2?b.flowLines.slice(0,-1).map(fl=>fl.source?.bbox).filter(Boolean)
                :(b.source.bbox[2]-b.source.bbox[0]>=pageWidthPt*0.55?[b.source.bbox]:[]);
            for(const box of candidates)rights.push(box[2]);
        }
        return rights;
    };
    for(const [pageIndex,group]of pageGroups.entries()){
    let runningMargins=null,plainFooter=null,activeHeader=headerMargin,footerMargin=defaultFooter;
    const chapterTransition=previousPage && group.page.chapter && previousPage.chapter!==group.page.chapter;
    const opening=group.page.kind==='body' && (!previousPage||previousPage.kind==='divider'||chapterTransition) &&
        group.blocks.some(block=>block.kind==='heading'&&(block.source?.roleEvidence?.role??paragraphRole(block.text))==='chapterTitle'&&
            block.source?.bbox?.[1]<group.page.heightPt*.22);
    const openingHeader=opening&&pageFit?.openingHeaderOffset!=null?pt(pageFit.openingHeaderOffset):null;
    const bodyBoxes=group.blocks.filter(block=>block.kind!=='picture').map(block=>block.source?.bbox).filter(Boolean);
    const automaticPageNumber=spec.pageNumberVisible??(plan.mode!=='reference'||(perPage?group.page.printedPageNumber!=null:plan.firstPrintedPageNumber!=null));
    if(perPage){
        const paper=printedPaper(group.page.widthPt,group.page.heightPt);
        const w=pageFit?.width!=null?pt(pageFit.width):(spec.widthMm==null?paper[0]:mm(spec.widthMm));
        const h=pageFit?.height!=null?pt(pageFit.height):(spec.heightMm==null?paper[1]:mm(spec.heightMm));
        if(![w,h].every(Number.isFinite)||w<mm(100)||w>mm(420)||h<mm(100)||h>mm(594))throw new Error('복원할 페이지의 용지 크기를 확인하세요.');
        width=w;height=h;Object.assign(margins,defaultMargins);
        const hasMarginOverride=side=>spec.margins?.[side]!=null||marginFit?.[side]!=null;
        const hasHeaderOverride=spec.margins?.header!=null||pageFit?.headerOffset!=null;
        const hasFooterOverride=spec.margins?.footer!=null||pageFit?.footerOffset!=null;
        if(bodyBoxes.length){
            if(!hasMarginOverride('left'))margins.left=Math.min(margins.left,Math.max(0,pt(Math.min(...bodyBoxes.map(box=>box[0])))-50));
            if(!hasMarginOverride('right'))margins.right=Math.min(margins.right,Math.max(0,w-pt(Math.max(...bodyBoxes.map(box=>box[2])))-200));
            if(!hasMarginOverride('bottom'))margins.bottom=Math.min(margins.bottom,Math.max(0,h-pt(Math.max(...bodyBoxes.map(box=>box[3])))-400));
        }
        usable=width-margins.left-margins.right;
        // Native header lists can clamp a negative PAPER offset. Only with an
        // automatic top margin, register their origin above all observed text
        // frames, without moving any source object or changing footer policy.
        if(!hasMarginOverride('top')){const tops=(plan.furniture||[]).filter(a=>a.kind==='header'&&a.sourcePage===group.page.number).flatMap(a=>a.lines||[]).map(l=>Math.floor(((l.baseline??l.bbox[3]-(l.size||10)*.15)-(l.size||10)*.85)*100)).filter(v=>Number.isFinite(v)&&v>=0);if(tops.length&&Math.min(...tops)<margins.top){margins.top=Math.min(...tops);sourceMarginEvidence.push({sourceSha256:plan.source.sha256,sourcePage:group.page.number,originalAutomaticTopHwpUnit:defaultMargins.top,topHwpUnit:margins.top,method:'observed-header-text-frame-nonnegative-origin',nativeVerified:false});}}
        if(group.page.kind==='body'&&spec.headerVisible!==false&&!spec.header) {
            const area=plan.furniture?.find(a=>a.kind==='header'&&a.sourcePage===group.page.number);
            runningMargins=printedTextMargins(area,group.blocks);
            const observed=bodyOrigins.get(group.page.number);
            const inferredTop=Number.isFinite(observed)?pt(observed)-activeHeader:null;
            if(!area&&!hasMarginOverride('top')&&!hasHeaderOverride&&openingHeader===null&&
                styleProfile?.pageStartClearance!==false&&inferredTop>margins.top&&inferredTop<=pt(288)&&
                height-inferredTop-margins.bottom>=activeHeader+footerMargin+mm(10)){
                sourceMarginEvidence.push({sourcePage:group.page.number,method:'unobstructed-body-baseline',
                    originalAutomaticTopHwpUnit:margins.top,topHwpUnit:inferredTop,bodyTopPt:observed,nativeVerified:false});
                margins.top=inferredTop;
            }
            if(runningMargins){
                if(!hasMarginOverride('top'))margins.top=runningMargins.top;
                if(!hasHeaderOverride)activeHeader=runningMargins.header;
                sourceMarginEvidence.push({sourcePage:group.page.number,method:'header-and-body-baselines',origin:'inferred',...runningMargins});
            }
        }
        if(openingHeader!==null)activeHeader=openingHeader;
        const footer=plan.furniture?.find(a=>a.kind==='footer'&&a.sourcePage===group.page.number);
        if(group.page.kind==='body' && !spec.footer && spec.footerVisible!==false &&
            !spec.pageNumberPosition && !spec.pageNumberFormat &&
            footer?.lines.length===1 && !footer.lines[0].vertical && Number.isFinite(footer.lines[0].baseline) &&
            (automaticPageNumber || !isPdfPageNumber(footer.lines[0].text)) &&
            !['tables','images','fills','paths','rules'].some(key=>footer[key]?.length)){
            const line=footer.lines[0];
            // The native footer probe moves both the last body line and the
            // first footer line identically when either margin increases.
            const combined=Math.round(height-pt(line.baseline-.85*nominalPrintSize(line.size)));
            const fixedFooter=hasFooterOverride,fixedBottom=hasMarginOverride('bottom');
            const basis=fixedBottom?'configured-bottom':fixedFooter?'configured-footer':'default-footer-prior';
            const inferredFooter=fixedBottom&&!fixedFooter?combined-margins.bottom:
                fixedFooter?footerMargin:Math.min(defaultFooter,combined);
            const bottom=fixedBottom?margins.bottom:combined-inferredFooter;
            if(bottom>=0 && bottom<=mm(60) && inferredFooter>=0 && inferredFooter<=mm(40) &&
                Math.abs(bottom+inferredFooter-combined)<=1){
                plainFooter=line;
                if(!fixedBottom)margins.bottom=bottom;
                if(!fixedFooter)footerMargin=inferredFooter;
                sourceMarginEvidence.push({sourcePage:group.page.number,origin:'inferred',method:isPdfPageNumber(line.text)?'footer-number-baseline':'footer-text-baseline',
                    basis,baseline:line.baseline,combinedHwpUnit:combined,bottomHwpUnit:margins.bottom,footerHwpUnit:footerMargin});
            }
        }
        if(group.page.kind==='body' && !spec.footer && spec.footerVisible!==false && !hasMarginOverride('bottom') && footer){
            const footerTops=[...(footer.lines||[]).map(l=>l.bbox[1]),...(footer.fills||[]).map(f=>f.bbox[1]),...(footer.images||[]).map(i=>i.bbox[1]),...(footer.rules||[]).map(r=>r.axis==='h'?r.at:r.bbox?.[1]??r.start)].filter(Number.isFinite);
            if(footerTops.length){
                const minTop=Math.min(...footerTops);
                const maxBody=bodyBoxes.length?Math.max(...bodyBoxes.map(b=>b[3])):0;
                const needed=Math.min(mm(45),Math.max(0,height-footerMargin-pt(minTop)+200));
                const maxSafe=bodyBoxes.length?Math.max(margins.bottom,Math.max(0,height-footerMargin-pt(maxBody)-100)):needed;
                const candidate=Math.min(needed,maxSafe);
                if(candidate>margins.bottom && height-margins.top-candidate>=activeHeader+footerMargin+mm(10))margins.bottom=candidate;
            }
        }
        if(usable<mm(30)||height-margins.top-margins.bottom<activeHeader+footerMargin+mm(10))throw new Error('복원 페이지의 용지 여백을 확인하세요.');
    }
    appliedPageSamples.push({width:width/100,height:height/100,top:margins.top/100,bottom:margins.bottom/100,left:margins.left/100,right:margins.right/100,headerOffset:activeHeader/100,footerOffset:footerMargin/100,opening:openingHeader!==null});
    const pageNumber=spec.startPageNumber!=null?startPageNumber+pageIndex:
        group.page.printedPageNumber??(previousPage?previousPage.pageNumber+1:startPageNumber);
    if(!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>99999)throw new Error('복원 페이지의 쪽 번호를 확인하세요.');
    const decorations=plan.pageDecorations?.find(p=>p.sourcePage===group.page.number);
    const geometry=JSON.stringify([width,height,margins,activeHeader,footerMargin,gutter]);
    const opensChapter=group.page.kind==='divider'||chapterTransition;
    const restart=previousPage?pageNumber!==previousPage.pageNumber+1:pageNumber!==1;
    const continuation=!!previousPage && perPage && !opensChapter && !restart && previousPage.geometry===geometry;
    const sectionIndex=sectionBodies.length-(continuation?1:0);
    const frameBottom=(height-margins.bottom-footerMargin)/100;
    const prior=pageGroups[pageIndex-1];
    const headingStart=!natural&&continuation&&flowBodyPages&&(
        (headingPagination!=='measured'&&linkedHeadingBoundary(prior,group,(margins.top+activeHeader)/100,frameBottom))||
        (headingPagination!=='paragraph'&&sourceHeadingBreak(prior,group,Math.min(bodyBottoms.get(group.page.number)??0,frameBottom)))||
        (headingPagination==='hybrid'&&keptHeadingBreak(prior,group,frameBottom,decorations)));
    if(headingStart)headingBreakEvidence.push(headingStart);
    const sourceBreak=continuation&&(!flowBodyPages || group.page.kind!=='body' || previousPage.kind!=='body' || !!headingStart);
    previousPage={geometry,chapter:group.page.chapter,kind:group.page.kind,pageNumber};
    if(!continuation)furnitureVersions.clear();
    if(!continuation)sectionSources.push({section:'Contents/section'+sectionIndex+'.xml',sourcePage:group.page.number,kind:group.page.kind,sourcePages:[]});
    if(group.page.number!=null)sectionSources.at(-1).sourcePages.push(group.page.number);
    const firstPrinted=spec.startPageNumber??group.page.printedPageNumber;
    const startsOn=sectionIndex===0 && firstPrinted!=null ? (pageNumber%2?'ODD':'EVEN') : 'BOTH';
    let sectionProperties=base.sectionProperties.replace(/outlineShapeIDRef="\d+"/,`outlineShapeIDRef="${literalOutlineId}"`).replace(/pageStartsOn="BOTH"/,`pageStartsOn="${startsOn}"`).replace(/<hp:pagePr\b[^>]*>/,`<hp:pagePr landscape="${width>height?'NARROWLY':'WIDELY'}" width="${Math.min(width,height)}" height="${Math.max(width,height)}" gutterType="LEFT_ONLY">`).replace(/<hp:margin\b[^>]*\/>/,`<hp:margin header="${activeHeader}" footer="${footerMargin}" gutter="${gutter}" left="${margins.left}" right="${margins.right}" top="${margins.top}" bottom="${margins.bottom}"/>`).replace(/(<hp:startNum\b[^>]*\spage=")\d+/,`$1${!pageIndex||restart?pageNumber:0}`);
    const observedFurniture=(plan.furniture||[]).some(a=>(!perPage||a.sourcePage===group.page.number)&&(a.lines?.length||a.tables?.length||a.images?.length||a.rules?.length||a.fills?.length));
    if(plan.mode==='reference'&&(group.page.kind==='blank'||group.page.kind==='divider'&&!observedFurniture))sectionProperties=sectionProperties.replace('hideFirstHeader="0"','hideFirstHeader="1"').replace('hideFirstFooter="0"','hideFirstFooter="1"').replace('hideFirstPageNum="0"','hideFirstPageNum="1"');
    if(!automaticPageNumber)sectionProperties=sectionProperties.replace('hideFirstPageNum="0"','hideFirstPageNum="1"');
    // Keep the observed page-number position and typography; the value remains a native PAGE field.
    const sourceNumberLine=plan.mode==='reference'?(plan.furniture||[]).filter(a=>a.kind==='footer'&&(!perPage||a.sourcePage===group.page.number)).flatMap(a=>a.lines).find(l=>isPdfPageNumber(l.text)):null;
    const useSourceNumberLine=automaticPageNumber&&sourceNumberLine&&spec.footerVisible!==false&&!spec.footer&&!spec.pageNumberPosition&&!spec.pageNumberFormat;
    const sourceNumberField=line=>{const match=line.text.match(/^(.*?)(\d+)(.*?)$/),control=`<hp:ctrl><hp:autoNum num="${pageNumber}" numType="PAGE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="${escape(match[1])}" suffixChar="${escape(match[3])}" supscript="0"/></hp:autoNum></hp:ctrl>`,decorated=literalPageNumberDecoration(control);furniturePageNumberEvidence.push({sourceSha256:plan.source.sha256,sourcePage:group.page.number,sourceText:line.text,...decorated.evidence});return decorated.xml;};
    let furnitureXml='';
    let oppositeFurniture='';
    for(const name of ['header','footer']){
        const areas=plan.mode==='reference'?(plan.furniture||[]).filter(a=>a.kind===name&&(!perPage||a.sourcePage===group.page.number)):[];
        const side=perPage&&areas.some(area=>area.scopeEvidence)&&!spec[name]?(pageNumber%2?'ODD':'EVEN'):'BOTH';
        const key=name+side;
        const signature=furnitureSignature(areas,spec[name]);
        if(continuation&&furnitureVersions.get(key)===signature)continue;
        const firstOpposite=continuation && sectionSources.at(-1).sourcePages.length===2 &&
            side!=='BOTH' && !furnitureVersions.has(key) && furnitureVersions.has(name+(side==='ODD'?'EVEN':'ODD'));
        const start=furnitureXml.length;
        if(side==='BOTH'){furnitureVersions.delete(name+'ODD');furnitureVersions.delete(name+'EVEN');}
        else furnitureVersions.delete(name+'BOTH');
        furnitureVersions.set(key,signature);
        if(spec[`${name}Visible`]===false){if(perPage)furnitureXml+=controlText(name,'');continue;}
        if(!areas.length&&(spec[name]||perPage))furnitureXml+=controlText(name,spec[name]||'');
        for(const area of areas){
            let content='',floating='';
            const plain=!spec[name] && simpleFurnitureLine(area);
            if(!spec[name])for(const line of area.lines){
                if(plain)continue;
                const lineRole=name==='header'&&(/\d+\s*\.\s*[^\d]|(?:\d+\.)+\d+\s+\S|제\s*\d+\s*장/.test(line.text))?'runningTitle':name;
                if(line===sourceNumberLine){
                    const numRole=roleFit('pageNumber')?'pageNumber':name;
                    if(useSourceNumberLine && plainFooter===line){
                        content+=paragraph(null,{role:numRole,reportedRole:'pageNumber',content:sourceNumberField(line),size:nominalPrintSize(line.size),
                            fontFamily:line.fonts?.map(pdfFontFamily).find(Boolean)||bodyFont,
                            layout:{left:Math.max(0,line.bbox[0]-margins.left/100),height:100,spacing:'PERCENT'}});
                    }else if(useSourceNumberLine)floating+=floatingText('',line,{role:numRole,reportedRole:'pageNumber',content:sourceNumberField(line)});
                }else if(name==='header' && runningMargins && spec.margins?.top==null && marginFit?.top==null || name==='footer' && line===plainFooter) {
                    const lineAlign=spec[`${name}Align`]||'LEFT';
                    content+=paragraph(line.text,{role:roleFit(lineRole)?lineRole:name,reportedRole:lineRole,source:{page:area.sourcePage,bbox:line.bbox},fontFamily:line.fonts?.map(pdfFontFamily).find(Boolean)||bodyFont,
                        size:nominalPrintSize(line.size),runs:pdfBodyRuns({...line,fontFamily:line.fonts?.map(pdfFontFamily).find(Boolean)||bodyFont},bodyFont).map(r=>({...r,typography:{...r.typography,sizePt:nominalPrintSize(r.typography.sizePt)}})),
                        layout:{left:lineAlign==='LEFT'?Math.max(0,line.bbox[0]-margins.left/100):0,right:lineAlign==='RIGHT'?Math.max(0,(width-margins.right)/100-line.bbox[2]):0,align:lineAlign,height:100,spacing:'PERCENT'}});
                }else floating+=floatingText(line.text,line,{role:roleFit(lineRole)?lineRole:name,reportedRole:lineRole,source:{page:area.sourcePage,bbox:line.bbox},align:spec[`${name}Align`]||'LEFT',...(spec[`${name}Align`]==='RIGHT'?{rightLimit:line.bbox[2]}:{})});
            }
            const band=name==='header' && headerTileBand(area);
            if(band){
                let resource=headerBands.get(band.key);
                if(!resource){
                    resource='headerBand'+headerBands.size;
                    headerBands.set(band.key,resource);
                    entries['BinData/'+resource+'.png']=band.png();
                    binaryItems.push(resource);
                }
                floating+=pdfHwpxShape({id:id++,bbox:band.bbox,imageFill:resource,zOrder:area.fills[0].operator||0});
            }else for(const fill of area.fills||[])floating+=pdfHwpxShape({id:id++,bbox:fill.bbox,fill:fill.color,zOrder:fill.operator||0});
            for(const shape of area.paths||[]){const objectId=id++;floating+=pdfHwpxShape({id:objectId,...shape,zOrder:shape.operator});vectorPathEvidence.push({sourcePage:area.sourcePage,sourceSha256:plan.source.sha256,objectId:String(objectId),...shape,nativeVerified:false});}
            for(const rule of area.rules||[]){const drawn=pdfFurnitureRule(rule,name,id++);floating+=drawn.xml;furnitureRuleEvidence.push({sourcePage:group.page.number,sourceSha256:plan.source.sha256,...drawn.evidence});}
            for(const table of area.tables)content+=paragraph('',{content:tableXml(table,usable,'paper')});
            for(const image of area.images){const pic=pictureXml({image,background:true},pictures[image.id]);floating+=pic||'';if(!pic)content+=paragraph('[원문 머리말·꼬리말 그림 확인 필요]');}
            if(plain){
                const numbered=plain===sourceNumberLine;
                const plainRole=numbered?'pageNumber':(name==='header'&&(/\d+\s*\.\s*[^\d]|(?:\d+\.)+\d+\s+\S|제\s*\d+\s*장/.test(plain.text))?'runningTitle':name);
                const middle=(plain.bbox[0]+plain.bbox[2])/2;
                const align=spec[name+'Align']||(numbered||Math.abs(middle-width/200)<5?'CENTER':middle>width/200?'RIGHT':'LEFT');
                const runs=pdfBodyRuns({...plain,fontFamily:plain.fonts?.map(pdfFontFamily).find(Boolean)||bodyFont},bodyFont);
                // A rule can sit above the page number. Keep the baseline in the
                // footer paragraph without moving the section's body boundary.
                const footerOrigin=(height-margins.bottom-footerMargin)/100;
                const before=name==='footer' && Number.isFinite(plain.baseline)
                    ? Math.max(0,plain.baseline-footerOrigin-.85*nominalPrintSize(plain.size||10)) : 0;
                const left=align==='LEFT'&&!numbered?Math.max(0,plain.bbox[0]-margins.left/100):0;
                const right=align==='RIGHT'&&!numbered?Math.max(0,(width-margins.right)/100-plain.bbox[2]):0;
                let footerOrHeader=paragraph(numbered?'':plain.text,{role:roleFit(plainRole)?plainRole:name,reportedRole:plainRole,source:{page:area.sourcePage,bbox:plain.bbox},
                    size:nominalPrintSize(plain.size||10),fontFamily:plain.fonts?.map(pdfFontFamily).find(Boolean)||bodyFont,
                    content:floating+(numbered&&useSourceNumberLine?sourceNumberField(plain):''),
                    runs:numbered?undefined:runs.map(r=>({...r,typography:{...r.typography,sizePt:nominalPrintSize(r.typography.sizePt)}})),
                    layout:{left,right,align,before,height:100,spacing:'PERCENT'}});
                // Hancom uses paragraph space-before. RHWP reads the line's
                // vertical position in the footer list; both describe one gap.
                if(name==='footer' && before>0 && floating){
                    const segment=lineSegment(pt(nominalPrintSize(plain.size||10)),usable,pt(before));
                    footerOrHeader=footerOrHeader.replace(/<\/hp:p>$/,segment+'</hp:p>');
                }
                content+=footerOrHeader;
            }else if(floating)content+=paragraph('',{content:floating,role:name});
            if(content||spec[name])furnitureXml+=controlText(name,spec[name],side,content);
            else if(perPage)furnitureXml+=controlText(name,'');
        }
        if(firstOpposite){oppositeFurniture+=furnitureXml.slice(start);furnitureXml=furnitureXml.slice(0,start);}
    }
    const localize=controls=>{
        if(!perPage||!controls)return controls;
        const result=localizePdfFurniture(controls,{sourceSha256:plan.source.sha256,sourcePage:group.page.number,pageWidth:width,pageHeight:height,margins:{...margins,header:activeHeader,footer:footerMargin,gutter}});
        if(result.evidence.changes.length)furnitureCoordinateEvidence.push(result.evidence);
        return result.xml;
    };
    furnitureXml=localize(furnitureXml);
    if(oppositeFurniture)sectionBodies[sectionIndex]=sectionBodies[sectionIndex].replace(oppositeSideMarker,()=>localize(oppositeFurniture)+oppositeSideMarker);
    furnitureXml+=!continuation&&automaticPageNumber&&!useSourceNumberLine?`<hp:ctrl><hp:pageNum pos="${escape(spec.pageNumberPosition||'BOTTOM_CENTER')}" formatType="${escape(spec.pageNumberFormat||'DIGIT')}" sideChar="${sourceNumberLine ? printedSideCharacter(sourceNumberLine.text) : ''}"/></hp:ctrl>`:'';
    const numberReset=restart?`<hp:ctrl><hp:newNum num="${pageNumber}" numType="PAGE"/></hp:ctrl>`:'';
    const sectionControls=(continuation?'':sectionProperties+base.columns+numberReset+oppositeSideMarker)+furnitureXml;
    let body='',pendingPictures='',pendingBreak=sourceBreak,layoutPage=null,cursor=0;
    const bodyParagraph=(text,options={})=>{const result=paragraph(text,{...options,pageBreak:options.pageBreak||pendingBreak,content:pendingPictures+(options.content||'')});pendingPictures='';pendingBreak=false;return result;};
    const appendBody=()=>{
        const first=/<hp:p\b[^>]*\bid="([^"]+)"/.exec(body)?.[1];
        if(first&&group.page.number)harnessBindings.pages.push({page:group.page.number,section:sectionSources.at(-1)?.section,first});
        if(continuation)sectionBodies[sectionIndex]+=body;else sectionBodies.push(body);};
    if(perPage&&plan.positionedPages?.includes(group.page.number)){
        let objects='';
        const textBlocks=group.blocks.filter(b=>b.kind!=='picture');
        const titleBox=textBlocks.length===1 && textBlocks[0].kind==='heading' &&
            paragraphRole(textBlocks[0].text)==='chapterTitle' && textBlocks[0].source?.bbox;
        const titlePlate=titleBox && [...decorations?.paths||[],...decorations?.fills||[]].some(s=>inBox(titleBox,s.bbox));
        const bodySheet=!titlePlate && (hasFlowingParagraphs(group)||group.page.kind==='scan');
        const charts=[],movablePictures=[],bodyRules=[];
        const placeShape=(bbox,xml)=>{if(bodySheet)bodyRules.push({bbox,xml});else objects+=xml;};
        for(const chart of decorations?.charts||[]){
            const picture=pictures[chart.imageId];
            if(picture?.method!=='pdf-plot-region'||picture.sourceSha256!==plan.source.sha256||
                picture.page!==group.page.number||!Array.isArray(picture.bbox)||
                picture.bbox.length!==4||!chart.bbox.every((value,i)=>Math.abs(value-picture.bbox[i])<.001))continue;
            const image={id:chart.imageId,bbox:chart.bbox,kind:'figure'};
            if(bodySheet)movablePictures.push({image,box:image.bbox,page:group.page.number});
            else placeShape(image.bbox,pictureXml({image,background:true,sourcePage:group.page.number},picture));
            charts.push(chart);
        }
        if(charts.length<(decorations?.charts?.length||0))chartWarnings.push(
            `PDF ${group.page.number}쪽: 그래프의 곡선·점 원본을 가져오지 못했습니다. 그래프를 원본과 대조하세요.`);
        const insideChart=bbox=>charts.some(chart=>inBox(bbox,chart.bbox));
        if((decorations?.rules?.length||0)+(decorations?.fills?.length||0)>20000)throw new Error('쪽의 장식선·배경 개체가 한도를 넘습니다.');
        for(const fill of decorations?.fills||[])if(!insideChart(fill.bbox))placeShape(fill.bbox,pdfHwpxShape({id:id++,bbox:fill.bbox,fill:fill.color,zOrder:fill.operator||0}));
        for(const shape of decorations?.paths||[])if(!insideChart(shape.bbox)){const objectId=id++;placeShape(shape.bbox,pdfHwpxShape({id:objectId,...shape,zOrder:shape.operator}));vectorPathEvidence.push({sourcePage:group.page.number,sourceSha256:plan.source.sha256,objectId:String(objectId),...shape,nativeVerified:false});}
        for(const rule of decorations?.rules||[]){
            const bbox=rulingBox(rule);
            if(insideChart(bbox)||charts.some(chart=>pdfChartGridRule(rule,chart.bbox)))continue;
            const partition=decorations.graphPartitions?.find(e=>JSON.stringify(e.rule)===JSON.stringify(rule));
            let xml;
            if(partition){const drawn=pdfGraphPartitionShape(rule,id++,partition.evidence);xml=drawn.xml;graphPartitionEvidence.push({sourceSha256:plan.source.sha256,sourcePage:group.page.number,...drawn.evidence});}
            else xml=pdfHwpxShape({id:id++,bbox,line:rule,zOrder:rule.operator||0,strokeEnvelope:true});
            bodyRules.push({bbox,xml});
        }
        const figureBlocks=bodySheet?bindCellPictures(group.blocks,pictures):group.blocks;
        const bands=adjacentPdfTableBands(figureBlocks);
        const adjacent=new Set(bands.flatMap(band=>band.blocks));
        const flowingSpacing=paragraphSpacing && hasFlowingParagraphs(group)?paragraphSpacing:null;
        const flow=[];
        const rasterStrips=[];
        for(const band of bands){
            let content='';
            for(const block of band.blocks){
                const xml=tableXml(block.table,usable,'parallel');
                content+=bodySheet?anchorToParagraph(xml,band.bbox[1],margins.left/100):xml;
            }
            flow.push({kind:'adjacent-tables',tableIds:band.blocks.map(b=>b.table.id),source:{bbox:band.bbox},content:bodySheet?content:''});
            if(!bodySheet)objects+=content;
            adjacentTableEvidence.push({sourcePage:group.page.number,bbox:band.bbox,tables:band.blocks.map(block=>block.table.id)});
        }
        for(const block of figureBlocks){
            if(adjacent.has(block))continue;
            if(block.kind==='chart-label'||block.kind==='chart-caption'){
                if(block.kind==='chart-caption'||!insideChart(block.source.bbox)){
                    const imageIds=charts.filter(chart=>chart.captionBox.every((v,i)=>Math.abs(v-block.source.bbox[i])<.05))
                        .map(chart=>chart.imageId);
                    flow.push({...block,kind:'paragraph',source:imageIds.length?
                        {...block.source,titleOwner:{imageIds}}:block.source});
                }
                continue;
            }
            if(!bodySheet&&group.page.kind==='divider'&&block.kind==='heading'&&block.source?.bbox&&
                paragraphRole(block.text)==='chapterTitle'){
                flow.push(block);
                dividerTitleEvidence.push({sourcePage:group.page.number,bbox:block.source.bbox,
                    method:'flowing-divider-title',nativeVerified:false});
                continue;
            }
            if(block.kind==='picture')for(const image of block.images||[block.image]){
                if(insideChart(image.bbox))continue;
                if(bodySheet && pictures[image.id]?.bytes && image.kind==='figure'){
                    // Art under editable text or inside a table follows that paragraph.
                    // Parallel photos, on the other hand, occupy real horizontal cells.
                    const intersects=b=>b.kind!=='picture' && b.kind!=='chart-label' && b.source?.bbox &&
                        overlapBodyBoxes(image.bbox,b.source.bbox);
                    if(!group.blocks.some(intersects)){
                        movablePictures.push({image,box:image.bbox,page:group.page.number});
                        continue;
                    }
                }
                // Reserve an uncovered bitmap text line in the flow, including strips
                // left unresolved by OCR on a mixed chapter-opening page.
                // Retain that reservation when the fit also preserves source page starts.
                if(requestedFlow && bodySheet && image.kind==='text-raster'
                    && !block.caption && pictures[image.id]?.bytes && !group.blocks.some(other=>
                        other.kind!=='picture' && other.source?.bbox && overlapBodyBoxes(image.bbox,other.source.bbox))){
                    rasterStrips.push(image);
                    continue;
                }
                const inline=group.page.kind==='body' && image.bbox[0]>=margins.left/100-1 &&
                    image.bbox[2]<=(width-margins.right)/100+1 && isolatedBodyPicture(image,group.blocks,decorations);
                const picture=pictureXml({image,background:!inline,fit:inline?{width:pt(image.bbox[2]-image.bbox[0]),height:pt(image.bbox[3]-image.bbox[1])}:undefined},pictures[image.id]);
                if(inline && picture)flow.push({kind:'inline-picture',content:picture,source:{bbox:image.bbox}});
                else if(picture)placeShape(image.bbox,picture);
                else flow.push({kind:'paragraph',text:`[원문 그림 누락: ${image.id}]`,size:9,source:{bbox:image.bbox}});
            }
            if(block.kind!=='picture'&&block.source?.bbox)flow.push(block);
        }
        const {bands:figureBands,claimed}=bodyFigureBands(movablePictures,flow);
        for(const block of claimed)flow.splice(flow.indexOf(block),1);
        for(const band of figureBands){
            if(band.caption){
                const index=flow.indexOf(band.caption);
                const imageIds=band.rows.flatMap(row=>row.items.map(item=>item.image.id));
                if(index>=0)flow[index]={...band.caption,source:{...band.caption.source,titleOwner:{imageIds}}};
            }
            const lastLabel=band.rows.at(-1).label;
            const bbox=[...band.box];
            if(lastLabel)bbox[3]=Math.max(bbox[3],lastLabel.source.bbox[3]);
            flow.push({kind:'inline-picture',content:figureBandXml(band),source:{bbox}});
        }
        const rasterRows=[];
        for(const image of rasterStrips.sort((a,b)=>a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0])){
            let row=rasterRows.at(-1);
            if(!row || Math.abs(row.source.bbox[1]-image.bbox[1])>1.2){
                row={kind:'raster-row',source:{bbox:[...image.bbox]},images:[],content:''};
                rasterRows.push(row);
            }
            const box=row.source.bbox;
            box[0]=Math.min(box[0],image.bbox[0]); box[1]=Math.min(box[1],image.bbox[1]);
            box[2]=Math.max(box[2],image.bbox[2]); box[3]=Math.max(box[3],image.bbox[3]);
            row.images.push(image);
        }
        for(const row of rasterRows){
            const byX=[...row.images].sort((a,b)=>a.bbox[0]-b.bbox[0]);
            const addGlyphStrip = (image, factor = 1) => {
                const fit = {width:pt((image.bbox[2]-image.bbox[0])*factor),height:pt((image.bbox[3]-image.bbox[1])*factor)};
                const xml = pictureXml({image,fit,rasterRow:row},pictures[image.id]);
                if (!xml) return;
                row.content += xml;
            };
            const overlaps=byX.some((im,i)=>i>0 && im.bbox[0]<byX[i-1].bbox[2]-0.5);
            const rowLeft=Math.max(0,row.source.bbox[0]-margins.left/100);
            const maxSpan=Math.max(1,usable/100-rowLeft);
            const inlineSpan=byX.reduce((sum,im,i)=>sum+(im.bbox[2]-im.bbox[0])+(i>0?Math.max(0,im.bbox[0]-byX[i-1].bbox[2]):0),0);
            if(!overlaps && rowLeft+inlineSpan<=usable/100+0.5){
                let right=byX[0].bbox[0];
                for(const image of byX){
                    const gap=image.bbox[0]-right;
                    if(row.content && gap>0.1)row.content+=`<hp:t><hp:tab width="${pt(gap)}" leader="0" type="0"/></hp:t>`;
                    right=Math.max(right,image.bbox[2]);
                    addGlyphStrip(image);
                }
            }else{
                const merged=compositeRasterRow(row.images,pictures,row.source.bbox);
                if(merged){
                    const box=row.source.bbox,fitW=Math.min(box[2]-box[0],maxSpan),fitH=(box[3]-box[1])*(fitW/Math.max(1,box[2]-box[0]));
                    row.content+=pictureXml({rasterRow:row,
                        image:{id:byX[0].id,kind:'text-raster',bbox:box,operator:byX[0].operator},
                        fit:{width:pt(fitW),height:pt(fitH)},
                        sourceAssets:row.images.filter(im=>im!==byX[0]).map(im=>({id:im.id,sourcePage:plan.imageSources?.[im.id],bbox:im.bbox,kind:'text-raster'}))
                    },merged);
                }else{
                    const scale=Math.min(1,maxSpan/Math.max(1,inlineSpan));
                    let right=byX[0].bbox[0];
                    for(const image of byX){
                        const gap=(image.bbox[0]-right)*scale;
                        if(row.content && gap>0.1)row.content+=`<hp:t><hp:tab width="${pt(gap)}" leader="0" type="0"/></hp:t>`;
                        right=Math.max(right,image.bbox[2]);
                        addGlyphStrip(image,scale);
                    }
                }
            }
        }
        flow.push(...rasterRows);
        const fractions=recoverFractionPanels(flow,fractionFrames(decorations?.fills,decorations?.rules,
            group.blocks.filter(b=>b.table).map(b=>b.table)));
        if(fractions.unresolved.length)chartWarnings.push(`PDF ${group.page.number}쪽: 음영 상자 안의 분수선과 글자 위치 대응을 확인하세요.`);
        if(fractions.claimed.size)for(let i=flow.length-1;i>=0;i--)if(fractions.claimed.has(flow[i]))flow.splice(i,1);
        for(const {bbox,bands} of fractions.panels){
            const panel={page:group.page.number,bbox,rows:[],objects:[]};
            let content='';
            for(const {parts,bar,box} of bands){
                panel.rows.push({bbox:box,separator:[bar.start,bar.at,bar.end]});
                for(const {block,lane,frame,align} of parts){
                    const source={...block.source,formula:{panel:bbox,lane,frame,part:block.source.formulaPart}};
                    const runs=pdfBodyRuns(block,bodyFont);
                    const text=paragraph(block.text,{source,runs,size:block.size,role:'body',
                        layout:{align,height:reproductionLineSpacing,spacing:'PERCENT'}});
                    panel.objects.push({paragraph:id-1,shape:id,lane,frame,baseline:source.baseline});
                    const shape=pdfHwpxShape({id:id++,bbox:frame,text,zOrder:1000000+(block.paintOrder||0)});
                    content+=anchorToParagraph(shape,bbox[1],margins.left/100);
                }
            }
            harnessBindings.formulaPanels.push(panel);
            flow.push({kind:'formula-panel',source:{page:group.page.number,bbox},content,panel});
        }
        flow.sort((a,b)=>a.source.bbox[1]-b.source.bbox[1]||a.source.bbox[0]-b.source.bbox[0]);
        const attachments=new Map();
        for(const {bbox,xml} of bodyRules){
            const y=bbox[1];
            const distance=b=>{
                const box=b.source.bbox;
                return Math.max(0,box[1]-y,y-box[3])+Math.max(0,box[0]-bbox[2],bbox[0]-box[2]);
            };
            const owner=flow.find(b=>b.panel&&inBox(bbox,b.source.bbox))??
                flow.reduce((best,b)=>!best||distance(b)<distance(best)?b:best,null);
            const top=owner?.source.bbox[1]??(margins.top+activeHeader)/100;
            const local=anchorToParagraph(xml,top,margins.left/100);
            if(owner)attachments.set(owner,(attachments.get(owner)||'')+local);
            else objects+=local;
        }
        pendingPictures=sectionControls+objects;
        cursor=(margins.top+activeHeader)/100;
        const pageWrappedRights=perPage&&requestedFlow&&bodySheet?collectWrappedBodyRights(flow,decorations,width/100):[];
        const maxPageRight=pageWrappedRights.length?Math.max(...pageWrappedRights):null;
        const pageNativeRightPt=maxPageRight!=null&&pageWrappedRights.filter(r=>maxPageRight-r<=4).length>=2?maxPageRight:null;
        const containerKey=box=>box?box.map(v=>v.toFixed(2)).join(','):'';
        const flowContainers=flow.map(block=>!block.pairedParagraph&&block.text&&block.source?.bbox
            ?enclosingPdfTextContainer(block.source.bbox,decorations?.fills,width/100,decorations?.rules,block.paintOrder):null);
        const sameContainer=(a,b)=>Boolean(a&&b&&a.bbox.every((v,i)=>Math.abs(v-b.bbox[i])<0.01));
        const isFlowOverlapContainer=(a,b,ca,cb)=>{
            if(!sameContainer(ca,cb))return false;
            const aTop=(a.source.baseline??a.source.bbox[1]+(a.size||10))-(a.size||10)*.85;
            const bTop=(b.source.baseline??b.source.bbox[1]+(b.size||10))-(b.size||10)*.85;
            return a.source.bbox[3]>b.source.bbox[1]+.5||((a.flowLines?.length??1)===1&&(bTop-aTop)<(a.size||10)*1.15);
        };
        const overlappingContainers=new Set();
        for(let i=1;i<flow.length;i++){
            if(isFlowOverlapContainer(flow[i-1],flow[i],flowContainers[i-1],flowContainers[i]))overlappingContainers.add(containerKey(flowContainers[i].bbox));
        }
        if(overlappingContainers.size){
            for(let i=flow.length-1;i>=1;i--){
                const a=flow[i-1],b=flow[i];
                if(!sameContainer(flowContainers[i-1],flowContainers[i])||!overlappingContainers.has(containerKey(flowContainers[i].bbox)))continue;
                if(a.kind!=='paragraph'||b.kind!=='paragraph'||(a.flowLines?.length??1)!==1||(b.flowLines?.length??1)!==1)continue;
                if(a.pairedParagraph||b.pairedParagraph||!a.runs?.length||!b.runs?.length)continue;
                const aTop=(a.source.baseline??a.source.bbox[1]+(a.size||10))-(a.size||10)*.85;
                const bTop=(b.source.baseline??b.source.bbox[1]+(b.size||10))-(b.size||10)*.85;
                const sameSize=Math.abs((a.size||10)-(b.size||10))<=1.5;
                const disjointX=Math.max(a.source.bbox[0],b.source.bbox[0])>=Math.min(a.source.bbox[2],b.source.bbox[2])+2;
                const sameRow=Math.abs(bTop-aTop)<=Math.max(a.size||10,b.size||10)*(sameSize?0.7:0.35);
                if(!natural&&sameRow&&disjointX&&(sameSize||Math.abs(bTop-aTop)<=2)){
                    const [leftBlk,rightBlk]=a.source.bbox[0]<=b.source.bbox[0]?[a,b]:[b,a];
                    const tabGap=Math.max(0.5,rightBlk.source.bbox[0]-leftBlk.source.bbox[2]);
                    const leftRuns=leftBlk.runs.map(r=>({...r}));
                    const rightRuns=rightBlk.runs.map((r,idx)=>idx===0?{...r,tabBeforePt:Math.max(r.tabBeforePt||0,tabGap)}:r);
                    const mergedBbox=[leftBlk.source.bbox[0],Math.min(leftBlk.source.bbox[1],rightBlk.source.bbox[1]),rightBlk.source.bbox[2],Math.max(leftBlk.source.bbox[3],rightBlk.source.bbox[3])];
                    const mergedRuns=[...leftRuns,...rightRuns];
                    const merged={...rightBlk,size:Math.min(leftBlk.size||10,rightBlk.size||10),text:mergedRuns.map(r=>r.text).join('').trim(),
                        runs:mergedRuns,
                        source:{...rightBlk.source,bbox:mergedBbox,baseline:rightBlk.source.baseline??leftBlk.source.baseline}};
                    delete merged.flowLines;
                    flow.splice(i-1,2,merged);
                    flowContainers.splice(i-1,2,flowContainers[i-1]);
                }
            }
        }
        const spaces=flowingSpacing?.resolve(flow);
        if(spaces&&overlappingContainers.size){
            for(let i=1;i<flow.length;i++){
                if(isFlowOverlapContainer(flow[i-1],flow[i],flowContainers[i-1],flowContainers[i])){
                    spaces[i-1].after=0;
                    spaces[i].before=0;
                }
            }
        }
        const isBodyParagraph=block=>block?.kind==='paragraph'&&block.text&&!block.pairedParagraph&&
            (block.source.roleEvidence?.role||paragraphRole(block.text))==='body';
        const bodyGapAdjustment=roleFit('body')?.gapBeforeAdjustment;
        const hasBodyParagraphGap=(left,right)=>{
            if(bodyGapAdjustment==null||!isBodyParagraph(left)||!isBodyParagraph(right))return false;
            const last=left.flowLines?.at(-1)??left, first=right.flowLines?.[0]??right;
            return significantParagraphGap(first.source.bbox[1]-last.source.bbox[3],Math.max(last.size,first.size));
        };
        if(spaces&&bodyGapAdjustment!=null){
            for(let index=1;index<flow.length;index++){
                if(sameContainer(flowContainers[index-1],flowContainers[index])&&overlappingContainers.has(containerKey(flowContainers[index].bbox)))continue;
                if(!hasBodyParagraphGap(flow[index-1],flow[index])||spaces[index].before==null)continue;
                const gap=Math.max(0,spaces[index-1].after+spaces[index].before+bodyGapAdjustment);
                spaces[index-1].after=Math.min(spaces[index-1].after,gap);
                spaces[index].before=gap-spaces[index-1].after;
            }
        }
        // Only residual source whitespace is carried. A blank paragraph with
        // a proportional pitch would consume an extra line, even for a tiny gap.
        const flowingStart=continuation&&!sourceBreak&&flowBodyPages;
        // A measured source-sheet remainder belongs to the preceding text
        // paragraph. Never manufacture a line to carry it, or count the
        // descent and 180 percent pitch of that paragraph a second time.
        const nextGroup=pageGroups[pageIndex+1];
        const observeTrailing=flowBodyPages&&headingPagination==='measured'&&group.page.kind==='body'&&
            nextGroup?.page.kind==='body'&&group.page.chapter===nextGroup.page.chapter&&
            group.page.widthPt===nextGroup.page.widthPt&&group.page.heightPt===nextGroup.page.heightPt&&
            spec.heightMm==null&&spec.margins?.bottom==null&&spec.margins?.footer==null&&
            pageFit?.height==null&&marginFit?.bottom==null&&pageFit?.footerOffset==null;
        const nextHeading=observeTrailing&&nextGroup.blocks.filter(b=>b.source?.bbox)
            .sort((a,b)=>a.source.bbox[1]-b.source.bbox[1])[0];
        const observedRemainder=nextHeading?sourceHeadingClearance(group,nextHeading,frameBottom,decorations):0;
        const omitPageInset=reproduce&&group.page.kind==='body'&&styleProfile?.pageStartClearance===false;
        const frameTop=cursor;
        const rasterSheet=flow.every(b=>b.kind==='raster-row');
        let carryFirstLine=false;
        let figureClearance=0;
        for(const [index,block] of flow.entries()){
            const [x,y,,bottom]=block.source.bbox,left=Math.max(0,x-margins.left/100);
            const attachedRules=attachments.get(block)||'';
            const titleBeforeTable=precedesOwnedTable(block,flow[index+1]);
            const tableStart=!natural&&!index&&flowingStart&&titleBeforeTable&&
                openingTableBoundary(pageGroups[pageIndex-1],block,flow[index+1].table,frameTop,frameBottom);
            const openingHeading=block.kind==='heading'&&['majorHeading','subheading'].includes(block.source?.roleEvidence?.role);
            const leading=index===0&&(omitPageInset||flowingStart&&!tableStart&&!openingHeading);
            if(!block.table?.figureGrid)figureClearance=0;
            if(block.kind==='raster-row'||block.kind==='inline-picture'){
                const gap=natural?0:Math.max(0,y-cursor),size=anchorSize;
                let xml=bodyParagraph('',{size,content:attachedRules+block.content,
                    layout:{left,before:leading?0:gap,height:reproductionLineSpacing,spacing:'PERCENT'}});
                // RHWP adds the carrier font's proportional leading to the
                // scaled bitmap height. Reserve that leading once per row.
                const raster=block.kind==='raster-row';
                const glyphHeight=Math.max(size,block.inlineHeight??bottom-y);
                const extra=raster?reproductionPitch(size)-size:0;
                if(rasterSheet&&!flowingStart){
                    const segment=lineSegment(pt(glyphHeight),Math.max(1,usable-pt(left)),
                        pt(cursor+gap-frameTop),pt(extra),0);
                    xml=xml.replace(/<\/hp:p>$/,segment+'</hp:p>');
                }
                body+=xml;
                cursor+=gap+Math.max(reproductionPitch(size),glyphHeight+extra);
                continue;
            }
            if(block.kind==='adjacent-tables'||block.kind==='formula-panel'){
                // Floating siblings share one paragraph origin. Their occupied
                // band, excluding the carrier's own pitch, is reserved once.
                const pitch=reproductionPitch(anchorSize);
                const gap=natural?0:Math.max(0,y-cursor),occupied=Math.max(pitch,bottom-y);
                if(block.panel)block.panel.carrier=id;
                body+=bodyParagraph('',{size:anchorSize,content:attachedRules+block.content,
                    layout:{before:leading?0:gap,after:occupied-pitch,height:reproductionLineSpacing,spacing:'PERCENT'}});
                cursor+=gap+occupied;
                continue;
            }
            if(block.kind==='table'){
                const before=natural?0:Math.max(0,y-cursor);
                if(block.table.figureGrid&&!leading)figureClearance+=before;
                const outerBefore=Math.min(0,roleFit('tableBody')?.gapBeforeAdjustment??0);
                const space=block.table.figureGrid||leading?0:Math.max(0,before+outerBefore);
                body+=bodyParagraph('',{size:anchorSize,content:attachedRules+tableXml(block.table,usable-pt(left),'body',figureClearance),
                    layout:{left,before:space,height:reproductionLineSpacing,spacing:'PERCENT'}});
                cursor+=before+bottom-y;
                continue;
            }
            if(!block.text){pendingPictures+=attachedRules;continue;}
            const semanticRole=block.source.roleEvidence?.role||paragraphRole(block.text);
            const roleCfg=roleFit(semanticRole);
            const learned=block.pairedParagraph,size=roleCfg?.fontSize??learned?.typography.sizePt??spec.fontSizePt??block.size??bodySize;
            const bodyBoundary=semanticRole==='body'&&hasBodyParagraphGap(flow[index-1],block);
            const gapBefore=semanticRole==='body'?(bodyBoundary&&!spaces?bodyGapAdjustment??0:0):
                !learned&&index>0?roleCfg?.gapBeforeAdjustment??0:0;
            const gapAfter=!learned?roleCfg?.gapAfterAdjustment??0:0;
            if(!learned&&roleCfg&&(semanticRole==='body'?bodyBoundary&&bodyGapAdjustment!=null:
                roleCfg.gapBeforeAdjustment!=null||roleCfg.gapAfterAdjustment!=null))recordAppliedRole(semanticRole,{
                gapBeforeAdjustment:roleCfg.gapBeforeAdjustment,gapAfterAdjustment:roleCfg.gapAfterAdjustment});
            const lines=block.flowLines||[block];
            const renderedSize=roleCfg?.fontSize??spec.fontSizePt??nominalPrintSize(size);
            const shadowTitle=!index&&spaces&&semanticRole==='chapterTitle'
                ? printedChapterTitleTop(plan.furniture?.find(area=>area.kind==='header'&&area.sourcePage===group.page.number),block) : null;
            const top=shadowTitle??(block.source.baseline??y+size)-size*.85;
            const sourceBefore=!natural&&top-cursor>.25?top-cursor:0;
            const before=Math.max(0,sourceBefore+(spaces?0:gapBefore));
            const firstX=lines[0].source.bbox[0],contX=lines.length>1?lines[1].source.bbox[0]:firstX;
            const indent=contX>firstX+2?firstX-contX:Math.max(0,firstX-x);
            const tabs=lines[0].runs?.filter(run=>run.tabBeforePt&&run.bbox).map(run=>run.bbox[0]-x);
            const container=flowContainers[index]??(!learned&&enclosingPdfTextContainer(block.source.bbox,decorations?.fills,width/100,decorations?.rules,block.paintOrder));
            const inOverlapBox=Boolean(container&&overlappingContainers.has(containerKey(container.bbox)));
            const rightReserve=!natural&&!container&&!learned&&semanticRole==='body'&&pageNativeRightPt!=null&&spec.margins?.right==null&&marginFit?.right==null
                ? Math.max(0,(width-margins.right)/100-pageNativeRightPt):0;
            const bodyJustify=!learned&&!container&&!tabs?.length&&!inOverlapBox&&!block.vertical&&
                semanticRole==='body'&&lines.length>=2&&rightReserve>0;
            let runs=learned?learned.runs:lines.flatMap((line,i)=>{
                const row=pdfBodyRuns(line,bodyFont,spec.fontSizePt);
                if(!spec.fontSizePt&&roleCfg?.fontSize==null)for(const run of row)run.typography.sizePt=nominalPrintSize(run.typography.sizePt);
                const ocrBox=line.source?.bbox;
                if(rightReserve>0&&line.source?.ocr&&ocrBox&&ocrBox[2]>pageNativeRightPt+1&&roleCfg?.fontSize==null&&spec.fontSizePt==null){
                    const span=Math.max(1,ocrBox[2]-ocrBox[0]);
                    const targetSpan=Math.max(span*.85,pageNativeRightPt-ocrBox[0]-4.5);
                    const ratioScale=Math.min(1,targetSpan/span);
                    for(const run of row)if(Number.isFinite(run.typography.widthPercent)){
                        run.typography.widthPercent=Math.max(10,Math.floor(run.typography.widthPercent*ratioScale));
                    }
                }
                if(semanticRole==='body'&&roleCfg?.printCompatibleTracking&&installed){
                    // A local face can retain its verified source spacing. Keep the embedded
                    // face for readers that can load it, with a local fallback for office print.
                    const native=!line.pairedTypography&&line.runs?.map(run=>run.text).join('').trim()===line.text;
                    for(const [index,run] of row.entries()){
                        const family=run.typography.font,key=family?.toLowerCase();
                        if(!key)continue;
                        if(native&&installed.has(key)&&line.runs[index]?.trackingSources?.length)run.sourceTrackingPreserved=true;
                        if(printSansFallback&&!installed.has(key)&&embeddable.has(key)&&sourceWeight(family).sans)printFallbacks.set(family,printSansFallback);
                    }
                }
                if(roleCfg?.ratio!=null&&roleCfg.fontSize==null&&line.source.ocr){
                    // A role ratio may fill in native text widths. Keep the ratios already
                    // measured against the OCR line's raster, including near-normal values.
                    for(const run of row)run.preserveWidthRatio=Number.isFinite(run.typography.widthPercent);
                }
                const keepBreak=styleProfile?.keepOcrRowBreaks===true&&semanticRole==='body'&&line.source.ocr&&
                    lines[i-1]?.source.ocr&&row[0]&&!row[0].tabBeforePt;
                // Keep the source strip transition inside the native paragraph.
                // Letter spacing must not pull the next strip into the preceding row.
                if(keepBreak){row[0].text='\n'+row[0].text;keptOcrRowBreaks++;}
                else if(block.flowText?.[i]?.startsWith(' ')){
                    if(bodyJustify&&row[0]&&!row[0].tabBeforePt)return [{text:' ',typography:{...row[0].typography,spacingPercent:0,useFontSpace:true}},...row];
                    row[0].text=' '+row[0].text;
                }
                return row;
            });
            let trackingNormalized=false;
            if(!natural&&!learned&&semanticRole==='body'&&roleCfg?.spacing==null&&spec.spacingPercent==null){
                const normalized=normalizeBodyRunTracking(runs);
                if(normalized.changed){runs=normalized.runs;trackingNormalized=true;}
            }
            const inkSized=lines.some(line=>line.source.ocr&&line.runs?.some(run=>run.style?.size!==line.size));
            const maxGlyph=Math.max(...runs.map(run=>run.typography.sizePt||renderedSize));
            const hasExplicitBefore=roleCfg?.spaceBefore!=null;
            const hasExplicitAfter=roleCfg?.spaceAfter!=null;
            const bodySpacingOverride=!learned&&semanticRole==='body'&&(hasExplicitBefore||hasExplicitAfter);
            // A body-to-body boundary can already have source spacing on either paragraph
            // or in a standalone spacer. An explicit side replaces that inferred gap.
            const previousOwnsGap=bodySpacingOverride&&!hasExplicitBefore&&isBodyParagraph(flow[index-1]);
            const nextOwnsGap=bodySpacingOverride&&!hasExplicitAfter&&isBodyParagraph(flow[index+1]);
            const preserveLeading=roleCfg?.preserveLeadingAtPageStart===true&&leading&&before<=18;
            if(preserveLeading)recordAppliedRole(semanticRole,{preserveLeadingAtPageStart:true});
            const justifySpaceAdjust=bodyJustify&&block.flowText?.slice(1).some(text=>text.startsWith(' '))
                ? Math.min(rightReserve,renderedSize*0.2):0;
            const right=container?Math.max(0,(width-margins.right)/100-container.bbox[2]):Math.max(0,rightReserve-justifySpaceAdjust);
            const spacing=spaces?.[index];
            const layoutBefore=previousOwnsGap||leading&&!preserveLeading?0:
                Math.max(0,!index||spacing?.before==null?before:spacing.before+gapBefore);
            const roleSpacing=hasExplicitBefore||hasExplicitAfter
                ? {before:roleCfg?.spaceBefore??(bodySpacingOverride?0:spacing?.style?.before??layoutBefore),
                    after:roleCfg?.spaceAfter??(bodySpacingOverride?0:spacing?.style?.after??0)}
                : spacing?.style;
            const effectiveStyleSpacing=roleSpacing&&(gapBefore||gapAfter)
                ? {before:Math.max(0,(roleSpacing.before??0)+gapBefore),after:Math.max(0,(roleSpacing.after??0)+gapAfter)}:roleSpacing;
            const layout={...(bodyJustify?{align:'JUSTIFY'}:{}),left,right,indent,before:layoutBefore,
                after:nextOwnsGap||inOverlapBox&&sameContainer(container,flowContainers[index+1])?0:Math.max(0,(spacing?.after??0)+gapAfter),
                tabs,height:reproductionLineSpacing,spacing:'PERCENT'};
            const renderedStep=reproductionPitch(maxGlyph);
            if(observedRemainder>0&&index===flow.length-1&&!learned&&!block.vertical){
                const end=cursor+sourceBefore+renderedStep*lines.length;
                const afterPt=Math.floor(Math.min(observedRemainder,frameBottom-end)*100)/100;
                if(afterPt>layout.after){
                    layout.after=afterPt;
                    headingClearances.push({from:group.page.number,to:nextGroup.page.number,afterPt});
                }
            }
            const paragraphProtection=group.page.kind==='body'?protection(block):{};
            if(titleBeforeTable)paragraphProtection.keepNext=true;
            if(tableStart){
                titleBoundaries.push(tableStart);
                paragraphProtection.pageBreak=true;
            }
            // Preserve the relationship between a printed list lead and its hanging
            // continuation as a native keep-with-next pair during automatic breaks.
            if(useKeeps&&index===0&&styleProfile?.keepOcrRowBreaks&&semanticRole==='body'&&
                hasHangingListContinuation(block,flow[index+1]))paragraphProtection.keepNext=true;
            let paragraphXml=bodyParagraph(block.text,{size,content:attachedRules,fontFamily:block.fontFamily||bodyFont,runs,layout,role:block.source.roleEvidence?.role,source:block.source,pairedStyle:learned?.paragraphStyle,preserveNativeMargins:!!spaces&&!!learned,styleSpacing:effectiveStyleSpacing,preserveInkRatio:Boolean(inkSized&&roleCfg?.fontSize==null),coalesceRuns:trackingNormalized,...paragraphProtection});
            // At a sheet start RHWP reserves space-before but can leave the
            // ink at the top. Give the opening text and its following line
            // consistent native positions, with the same 180% pitch used on
            // reflow. An isolated title has no adjoining text segments.
            const headingInset=openingHeading&&(sourceBreak||headingClearances.at(-1)?.to===group.page.number);
            const measuredStart=!index&&layoutBefore>0&&!leading&&
                (titleBeforeTable||headingInset||styleProfile?.pageStartClearance===true);
            if((measuredStart||index===1&&carryFirstLine)&&lines.length===1&&!learned&&!block.vertical){
                const offset=Math.max(0,cursor+layoutBefore-frameTop);
                const line=lineSegment(pt(maxGlyph),Math.max(1,usable-pt(left+right)),pt(offset),
                    pt(renderedStep-maxGlyph),titleBeforeTable||headingInset?0:393216);
                paragraphXml=paragraphXml.replace(/<\/hp:p>$/,line+'</hp:p>');
                carryFirstLine=measuredStart&&!titleBeforeTable;
            }
            body+=paragraphXml;
            cursor+=sourceBefore+renderedStep*(learned?.lineIndices?.length??lines.length);
        }
        if(!body&&(!natural||!continuation||pendingPictures))body=bodyParagraph('');
        group.lastFlowBlock=flow.at(-1);
        appendBody();continue;
    }
    if(continuation)pendingPictures=sectionControls;
    else body=paragraph('',{content:sectionControls});
    for(let block of group.blocks){
        if(perPage)block={...block,pageBreak:false};
        if(block.kind==='table')body+=bodyParagraph('',{size:anchorSize,content:tableXml(block.table,usable,'draft',0,objectCaption(block,'TOP',block.table.bbox)),pageBreak:block.pageBreak});
        else if(block.kind==='picture'){
            const images=block.images||[block.image];
            const captionXml=images.length===1&&!block.labels?objectCaption(block,'BOTTOM',images[0].bbox):'';
            const image=plan.mode==='reference'?images.map(image=>pictureXml({image,captionXml,background:block.background},pictures[image.id])).filter(Boolean).join(''):null;
            if(block.background&&image){pendingPictures+=image;pendingBreak||=!!block.pageBreak;continue;}
            const separateCaption=!!block.caption && !(image&&captionXml);
            body+=image?bodyParagraph('',{content:image,pageBreak:block.pageBreak,keepNext:useKeeps && separateCaption}):bodyParagraph(`[${block.caption} · ${block.placeholder}]`,{size:10,pageBreak:block.pageBreak});
            if(plan.mode==='reference'&&block.labels)body+=bodyParagraph(block.labels,{size:9,keepNext:useKeeps && separateCaption});
            if(separateCaption)body+=bodyParagraph(block.caption,captionStyle(block));
        }else{
            const size=plan.mode==='reference'&&spec.fontSizePt==null?(block.size||bodySize):block.kind==='heading'?(block.size||14):bodySize;let layout;
            if(reproduce&&(plan.dividerPages||[]).includes(block.source?.page)&&!spec.fontSizePt&&block.source?.bbox){
                if(layoutPage!==block.source.page){layoutPage=block.source.page;if(pendingBreak||block.pageBreak){body+=bodyParagraph('',{pageBreak:true});block={...block,pageBreak:false};}cursor=margins.top/100+activeHeader/100+14;}
                const baseline=block.source.baseline??block.source.bbox[3]-size*.15,before=Math.max(0,baseline-cursor-size*.85);
                layout={left:Math.max(0,block.source.bbox[0]-margins.left/100),before,height:reproductionLineSpacing,spacing:'PERCENT'};cursor+=before+reproductionPitch(size);
            }
            body+=bodyParagraph(block.text,{size,role:block.role,fontFamily:reproduce?block.fontFamily||bodyFont:spec.fontFamily||bodyFont,source:block.source,color:plan.mode==='reference'?block.color:undefined,bold:plan.mode==='reference'?!!block.bold:block.kind==='heading',pageBreak:block.pageBreak,layout,...(group.page.kind==='body'?protection(block):{})});
        }
    }
    if(!body||pendingPictures)body+=bodyParagraph('');
    appendBody();
    }
    header=header.replace(/\bsecCnt="\d+"/,`secCnt="${sectionBodies.length}"`);
    const defaultPara=reproduce||natural?paraBase.replace('snapToGrid="1"','snapToGrid="0"'):paraBase;
    const newParas=Array.from({length:6},(_,i)=>defaultPara.replace('id="0"',`id="${paraStart+i}"`).replace(/<hh:lineSpacing\b[^>]*\/>/g,`<hh:lineSpacing type="PERCENT" value="${reproduce?reproductionLineSpacing:i===1?120:spec.lineSpacingPercent??140}" unit="HWPUNIT"/>`).replace(/<hh:align\b[^>]*\/>/,i<2?paraBase.match(/<hh:align\b[^>]*\/>/)?.[0]||'<hh:align horizontal="LEFT" vertical="BASELINE"/>':`<hh:align horizontal="${['LEFT','CENTER','RIGHT','JUSTIFY'][i-2]}" vertical="BASELINE"/>`));
    const embeddedFonts=[],fontItems=[],embeddedByFamily=new Map();let fontBytes=0;
    if(!Array.isArray(fonts.assets)||fonts.assets.length>32||!Array.isArray(fonts.warnings))throw new Error('원본 글꼴 패키지 구성을 확인하세요.');
    for(const font of fonts.assets){
        if(!sourceFonts.has(font.family))continue;
        if(typeof font.requiredCharacters!=='string'||font.requiredCharacters.length>20000||embeddedByFamily.has(font.family)||font.sourcePdfSha256!==plan.source.sha256||!validHash(font.sourceStreamSha256)||!validHash(font.sha256)||!plan.fontEvidence?.some(f=>f.family===font.family&&f.embeddedStreamSha256===font.sourceStreamSha256&&f.baseFont===font.baseFont&&f.sourcePage===font.sourcePage)||!(font.bytes instanceof Uint8Array)||font.bytes.length>16*1024*1024||pdfEmbeddedFontProfile(font.bytes)?.family!==font.family||!editableFontEmbeddingFlags(font.bytes).allowed||missingFontGlyphs(font.bytes,font.requiredCharacters).length)throw new Error('원본 글꼴과 선택 문서의 결합을 확인하세요.');
        fontBytes+=font.bytes.length;if(fontBytes>32*1024*1024)throw new Error('원본 글꼴 패키지가 한도를 넘습니다.');const id=`sourceFont${embeddedFonts.length}`,file=`BinData/${id}.ttf`;entries[file]=font.bytes;embeddedByFamily.set(font.family,id);fontItems.push(`<opf:item id="${id}" href="${file}" media-type="application/x-font-ttf" isEmbeded="1"/>`);const {bytes,sourceBytes,...evidence}=font;void bytes;void sourceBytes;embeddedFonts.push({...evidence,binaryItemId:id,path:file,byteLength:font.bytes.length,nativeVerified:false});
    }
    if(sourceFonts.size)header=header.replace(/(<hh:fontface\b[^>]*fontCnt=")(\d+)("[^>]*>)([\s\S]*?)(<\/hh:fontface>)/g,(_,prefix,count,end,definitions,close)=>prefix+(Number(count)+sourceFonts.size)+end+definitions+[...sourceFonts].map(([family,fontId])=>{
        const fallback=printFallbacks.get(family)??(reproduce?fontSubstitutions.get(family):null);
        const font=`<hh:font id="${fontId}" face="${escape(family)}" type="TTF" isEmbedded="${embeddedByFamily.has(family)?1:0}"`+
            (embeddedByFamily.has(family)?` binaryItemIDRef="${embeddedByFamily.get(family)}"`:'');
        return fallback?`${font}><hh:substFont face="${escape(fallback)}" type="TTF" isEmbedded="0"/></hh:font>`:`${font}/>`;
    }).join('')+close);
    if(sourceTabs.size)header=header.replace(/(<hh:tabProperties\b[^>]*itemCnt=")(\d+)("[^>]*>)/,(_,a,n,b)=>a+(Number(n)+sourceTabs.size)+b).replace('</hh:tabProperties>',[...sourceTabs.values()].map(t=>`<hh:tabPr id="${t.id}" autoTabLeft="0" autoTabRight="0">${t.positions.map(p=>`<hh:tabItem pos="${p}" type="LEFT" leader="NONE" unit="HWPUNIT"/>`).join('')}</hh:tabPr>`).join('')+'</hh:tabProperties>');
    header=header.replace(/<hh:charProperties itemCnt="(\d+)">/,(_,n)=>`<hh:charProperties itemCnt="${Number(n)+extraChars.length}">`).replace('</hh:charProperties>',extraChars.join('')+'</hh:charProperties>')
        .replace(/<hh:paraProperties itemCnt="(\d+)">/,(_,n)=>`<hh:paraProperties itemCnt="${Number(n)+newParas.length+layoutParas.length}">`).replace('</hh:paraProperties>',newParas.join('')+layoutParas.join('')+'</hh:paraProperties>');
    header=roleStyles.apply(header)
        .replace(/(<hh:numberings itemCnt=")(\d+)/,(_,prefix,count)=>prefix+(Number(count)+1))
        .replace('</hh:numberings>',`<hh:numbering id="${literalOutlineId}" start="0">${literalOutlineLevels}</hh:numbering></hh:numberings>`);
    const border='<hh:borderFill id="1000" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'+['left','right','top','bottom'].map(side=>`<hh:${side}Border type="SOLID" width="0.12 mm" color="#444444"/>`).join('')+'<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/></hh:borderFill>';
    const borderDefinitions=[border.replace('id="1000"',`id="${borderId}"`),...[...cellBorders.values()].map(({id,cell})=>`<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>${['left','right','top','bottom'].map(side=>{const edge=cell.borders[side];return `<hh:${side}Border type="${['NONE','SOLID','DASH','DOUBLE_SLIM'].includes(edge?.type)?edge.type:'NONE'}" width="${hwpxBorderWidth(edge?.widthPt)}" color="${pdfColor(edge?.color)||'#000000'}"/>`;}).join('')}<hh:diagonal type="NONE" width="0.1 mm" color="#000000"/>${pdfColor(cell.background)?`<hc:fillBrush><hc:winBrush faceColor="${pdfColor(cell.background)}" hatchColor="#000000" alpha="0"/></hc:fillBrush>`:''}</hh:borderFill>`)].join('');
    header=header.replace(/<hh:borderFills itemCnt="(\d+)">/,(_,n)=>`<hh:borderFills itemCnt="${Number(n)+1+cellBorders.size}">`).replace('</hh:borderFills>',borderDefinitions+'</hh:borderFills>');
    // Default references are resolved before styles can grow to the sentinel ID.
    const resolveBorders=xml=>xml.replaceAll('borderFillIDRef="default-table"',`borderFillIDRef="${borderId}"`);
    const outputWarnings=[...plan.warnings,...fonts.warnings,...chartWarnings,...(embeddedFonts.length?['원본 부분 글꼴 바이트를 문서에 포함했습니다. 실제 한글의 글꼴 선택·저장 후 포함 보존은 보장되지 않으며, 줄 배치와 새로 입력한 문자의 지원 범위도 별도 확인해야 합니다.']:[]),...(unresolvedCellLayout.length?[`원본 줄 배치가 지원 조건과 맞지 않는 표 셀 ${unresolvedCellLayout.length}개는 기본 배치를 유지했습니다. 원문 검토가 필요합니다.`]:[]),...(furnitureCoordinateEvidence.length?['머리말·꼬리말의 앱 미리보기 위치는 한글 출력과 다를 수 있습니다. 한글 실물 검토가 필요합니다.']:[])];
    const now=new Date().toISOString(),manifest=binaryItems.map(imageId=>`<opf:item id="${imageId}" href="BinData/${imageId}.png" media-type="image/png" isEmbeded="1"/>`).join('')+fontItems.join('');
    const xml=s=>strToU8(s);
    Object.assign(entries,{mimetype:strToU8('application/hwp+zip'),'version.xml':xml('<?xml version="1.0" encoding="UTF-8"?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.4" application="PDF HWPX Harness" appVersion="1"/>'),
        'Contents/header.xml':xml(header),
        ...Object.fromEntries(sectionBodies.map((section,i)=>[`Contents/section${i}.xml`,xml(base.sectionOpen+resolveBorders(section.replace(oppositeSideMarker,''))+'</hs:sec>')])),
        'Contents/content.hpf':xml(`<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="1.0" unique-identifier="" id=""><opf:metadata><opf:title>${escape(plan.blocks[0]?.text)}</opf:title><opf:language>ko</opf:language><opf:meta name="creator" content="text">PDF HWPX Harness</opf:meta><opf:meta name="CreatedDate" content="text">${now}</opf:meta><opf:meta name="ModifiedDate" content="text">${now}</opf:meta></opf:metadata><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>${sectionBodies.map((_,i)=>`<opf:item id="section${i}" href="Contents/section${i}.xml" media-type="application/xml"/>`).join('')}${manifest}</opf:manifest><opf:spine><opf:itemref idref="header"/>${sectionBodies.map((_,i)=>`<opf:itemref idref="section${i}" linear="yes"/>`).join('')}</opf:spine></opf:package>`),
        'META-INF/container.xml':xml('<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>'),
        'META-INF/manifest.xml':xml('<?xml version="1.0" encoding="UTF-8"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>'),
        'Preview/PrvText.txt':strToU8(plan.blocks.map(b=>b.table?.figureGrid?b.table.cells.map(c=>c.text).filter(Boolean).join('\r\n'):b.text||b.caption||'').join('\r\n'))});
    const captionNumbers=!reproduce&&plan.mode==='reference'&&plan.blocks.some(b=>b.caption)
        ?numberPdfCaptions(entries):[];
    const provenance={...(reproduce?{literalObjectTitles:true}:{}),schema:'hwpx-harness-pdf-provenance/1',harnessBindings,captionNumbers,
        engineVersion:PDF_HWPX_WRITER_VERSION, stageVersions:versions,
        projectId:plan.projectId,
        source:plan.source,
        mode:plan.mode,
        chapterScope:plan.chapterScope,chapter:plan.chapter,
        sourcePages:plan.sourcePages,
        bodyPagination:flowBodyPages?'flow':'source-breaks',
        headingPagination:flowBodyPages?headingPagination:null,
        inferredHeadingBreaks:headingBreakEvidence,
        inferredTableTitleBreaks:titleBoundaries,
        sourceHeadingClearances:headingClearances,
        paragraphSpacing:paragraphSpacing?.roles,
        positionedPages:plan.positionedPages,
        sections:sectionSources,
        mapping:plan.mapping,
        editedLocations:plan.editedLocations,
        furniture:plan.furniture,
        sourceMargins:sourceMarginEvidence,
        paragraphRoles:roleStyles.evidence,
        fontEvidence:plan.fontEvidence,embeddedFonts,fontSubstitutions:[...fontSubstitutions].map(([original,replacement])=>({original,replacement})),
        ...(printFallbacks.size?{bodyPrintFallbacks:[...printFallbacks].map(([original,replacement])=>({original,replacement}))}:{}),
        cellLines:cellLineEvidence,unresolvedCellLayout,
        tableRulings:plan.pageDecorations?.map(p=>({sourcePage:p.sourcePage,decisions:p.rulingDecisions})),
        vectorPaths:vectorPathEvidence,
        furnitureCoordinates:furnitureCoordinateEvidence,
        furnitureRules:furnitureRuleEvidence,
        furniturePageNumbers:furniturePageNumberEvidence,
        dividerTitles:dividerTitleEvidence,
        adjacentTables:adjacentTableEvidence,
        styleReference:plan.styleReference,
        pairedReference:plan.pairedReference,
        reviewedReferenceText:plan.reviewedReferenceText,
        pageDecorations:plan.pageDecorations,
        graphPartitions:graphPartitionEvidence,
        assets:assetMapping,missingPictures,
        warnings:outputWarnings,
        paragraphReconstruction:plan.mode==='reference'?'native-body-flow':'draft-flow',
        rasterOcr:plan.rasterOcr,readingOrigins:plan.readingOrigins,
        status:'review-required'};
    for(const [original,replacement] of fontSubstitutions)outputWarnings.push(replacement?
        `미설치 글꼴 대체: ${original} → ${replacement}`:`미설치 글꼴: ${original} (대체할 기본 글꼴 없음)`);
    if(plan.rasterOcr?.converted)outputWarnings.push(`그림 문자 인식으로 그림 조각 ${plan.rasterOcr.converted}개를 편집 가능한 글자로 복원했습니다. 수치·단위·쪽 배치를 원본과 대조하세요.`);
    else if(plan.rasterOcr)outputWarnings.push('편집 가능한 글자로 복원할 그림 문장을 찾지 못했습니다.');
    if(plan.rasterOcr?.retained)outputWarnings.push(`위치가 불확실하거나 표·기존 문자·사진과 겹치는 그림 조각 ${plan.rasterOcr.retained}개를 보존했습니다.`);
    const resampled=assetMapping.filter(asset=>asset.method==='pdf-image-object-resampled').length;
    if(resampled)outputWarnings.push(`작성본 크기 한도에 맞추기 위해 고해상도 그림 ${resampled}개를 330dpi로 줄였습니다. 문서 안의 표시 크기와 위치는 유지했습니다.`);
    let metadata=strToU8(JSON.stringify(provenance));
    if(plan.rasterOcr&&metadata.length>8*1024*1024){
        const {schema,engineVersion,projectId,source,mode,chapterScope,sourcePages,sections,furnitureCoordinates,
            embeddedFonts,fontSubstitutions,bodyPrintFallbacks,assets,missingPictures,warnings,paragraphReconstruction,status,rasterOcr,...details}=provenance;
        const {pages,...ocrSummary}=rasterOcr;
        const detailPath='Contents/harness-layout-evidence.json';
        entries[detailPath]=strToU8(JSON.stringify({schema:'hwpx-harness-pdf-layout-detail/1',sourceSha256:plan.source.sha256,
            ...details,ocrPages:pages}));
        metadata=strToU8(JSON.stringify({schema,engineVersion,projectId,source,mode,chapterScope,sourcePages,sections,
            furnitureCoordinates,embeddedFonts,fontSubstitutions,bodyPrintFallbacks,assets,missingPictures,warnings,paragraphReconstruction,status,layoutEvidence:detailPath,
            rasterOcr:{...ocrSummary,numericPages:pages?.filter(p=>p.rows.some(row=>row.containsDigits)).map(p=>p.page)}}));
        if(metadata.length>8*1024*1024)throw new Error('PDF 출처 정보가 한도를 넘습니다. 구성별 재현을 선택해 주세요.');
    }
    entries['Contents/harness-source.json']=metadata;
    const structuralValidation=validateGeneratedHwpx(entries),packed=packHwpxPackage(entries);
    const repaired=numberingAudit||plan.mode==='draft'?repairReportNumbering(packed):null;
    const medianNum=values=>{const nums=values.filter(Number.isFinite).sort((a,b)=>a-b);if(!nums.length)return undefined;const mid=Math.floor(nums.length/2);return nums.length%2?nums[mid]:(nums[mid-1]+nums[mid])/2;};
    const roundPt=v=>v===undefined?undefined:Number(v.toFixed(3));
    const modeStr=values=>{const strs=values.filter(v=>typeof v==='string'&&v.length>0);if(!strs.length)return undefined;const counts=new Map();for(const s of strs)counts.set(s,(counts.get(s)||0)+1);return [...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0][0];};
    const majorityBool=values=>{const bools=values.filter(v=>typeof v==='boolean');if(!bools.length)return undefined;return bools.filter(Boolean).length*2>bools.length;};
    const styleFitApplied={
        ...(keptOcrRowBreaks?{keepOcrRowBreaks:true}:{}),
        ...(preserveSourcePageStarts?{preserveSourcePageStarts:true}:{}),
        schema:STYLE_FIT_SCHEMA,
        ...(typeof styleProfile?.pageStartClearance==='boolean'?{pageStartClearance:styleProfile.pageStartClearance}:{}),
        page:{
            width:roundPt(medianNum(appliedPageSamples.map(p=>p.width))),
            height:roundPt(medianNum(appliedPageSamples.map(p=>p.height))),
            margins:{
                top:roundPt(medianNum(appliedPageSamples.map(p=>p.top))),
                bottom:roundPt(medianNum(appliedPageSamples.map(p=>p.bottom))),
                left:roundPt(medianNum(appliedPageSamples.map(p=>p.left))),
                right:roundPt(medianNum(appliedPageSamples.map(p=>p.right))),
            },
            headerOffset:roundPt(medianNum(appliedPageSamples.filter(p=>!p.opening).map(p=>p.headerOffset))??headerMargin/100),
            footerOffset:roundPt(medianNum(appliedPageSamples.map(p=>p.footerOffset))),
            ...(appliedPageSamples.some(p=>p.opening)?{openingHeaderOffset:roundPt(medianNum(appliedPageSamples.filter(p=>p.opening).map(p=>p.headerOffset)))}:{}),
        },
        roles:Object.fromEntries([...appliedRoleSamples.entries()].map(([role,samples])=>{
            const entry={};
            const fontSize=roundPt(medianNum(samples.map(s=>s.fontSize)));if(fontSize!==undefined)entry.fontSize=fontSize;
            const fontFamily=modeStr(samples.map(s=>s.fontFamily));if(fontFamily!==undefined)entry.fontFamily=fontFamily;
            const bold=majorityBool(samples.map(s=>s.bold));if(bold!==undefined)entry.bold=bold;
            const ratio=medianNum(samples.map(s=>s.ratio));if(ratio!==undefined)entry.ratio=Math.round(ratio);
            const spacing=medianNum(samples.map(s=>s.spacing));if(spacing!==undefined)entry.spacing=Math.round(spacing);
            const lineSpacing=medianNum(samples.map(s=>s.lineSpacing));if(lineSpacing!==undefined)entry.lineSpacing=Math.round(lineSpacing);
            const flowSpacingScale=medianNum(samples.map(s=>s.flowSpacingScale));if(flowSpacingScale!==undefined)entry.flowSpacingScale=flowSpacingScale;
            for(const field of ['gapBeforeAdjustment','gapAfterAdjustment']){
                const gap=medianNum(samples.map(s=>s[field]));if(gap!==undefined)entry[field]=gap;
            }
            if(samples.some(s=>s.preserveLeadingAtPageStart))entry.preserveLeadingAtPageStart=true;
            if(role==='body'&&printFallbacks.size&&samples.some(s=>s.printCompatibleTracking))entry.printCompatibleTracking=true;
            const spaceBefore=roundPt(medianNum(samples.map(s=>s.spaceBefore)));if(spaceBefore!==undefined)entry.spaceBefore=spaceBefore;
            const spaceAfter=roundPt(medianNum(samples.map(s=>s.spaceAfter)));if(spaceAfter!==undefined)entry.spaceAfter=spaceAfter;
            const indent=roundPt(medianNum(samples.map(s=>s.indent)));if(indent!==undefined)entry.indent=indent;
            if(role==='tableBody'){const rowHeightScale=roundPt(medianNum(samples.map(s=>s.rowHeightScale)));if(rowHeightScale!==undefined)entry.rowHeightScale=rowHeightScale;}
            if(role==='caption'||role==='tableCaption'){const captionGap=roundPt(medianNum(samples.map(s=>s.captionGap)));if(captionGap!==undefined)entry.captionGap=captionGap;}
            return [role,entry];
        }).filter(([,entry])=>Object.keys(entry).length>0)),
    };
    return {bytes:plan.mode==='draft'?repaired.bytes:packed,review:{engineVersion:PDF_HWPX_WRITER_VERSION,source:plan.source,projectId:plan.projectId,mode:plan.mode,status:'hancom-review-required',mapping:plan.mapping,warnings:[...outputWarnings,...(missingPictures.length?[`원문 그림 ${missingPictures.length}개는 위치 표시로 남겼습니다.`]:[])],missingPictures,structuralValidation,numbering:repaired?{...repaired.report,applied:plan.mode==='draft'}:null,styleFitApplied,requiresLayoutReview:true,reportReady:false}};
}
