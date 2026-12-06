import {strFromU8} from 'fflate';
import {indexHwpxSection,readHwpxPackage} from '../engine/hwpxPackage.js';
import {pageEditRegions,pageStyleCatalog} from './node-page-edit-regions.mjs';
import {alignPreviewFurniture} from './node-preview-furniture.mjs';
import {stripEmbeddedPreviewFontFaces} from './node-preview-fonts.mjs';

// Search the active native layout once. Render pixels only for the page the caller opens.
export function findParagraphPage(doc, bytes, section, paragraph, hint) {
    const entries=readHwpxPackage(bytes), catalog=pageStyleCatalog(entries);
    if (!/^Contents\/section\d+\.xml$/.test(section) || !entries[section] || !Number.isSafeInteger(paragraph) || paragraph<0)
        throw new Error('작성본의 문단 주소를 확인하세요.');
    const pages=Array.from({length:doc.pageCount()},(_,i)=>i)
        .sort((a,b)=>Math.abs(a+1-hint)-Math.abs(b+1-hint));
    const matches=rows=>rows.some(row=>row.section===section && row.paragraphIndex===paragraph);
    for (const svgFallback of [false,true]) {
        for (const page of pages) {
            const info=JSON.parse(doc.getPageInfo(page));
            if (section!=='Contents/section'+info.sectionIndex+'.xml') continue;
            let svg=null;
            if(svgFallback){
                svg=doc.renderPageSvg(page);
                if(entries['Contents/harness-source.json'])svg=alignPreviewFurniture(stripEmbeddedPreviewFontFaces(svg),entries,info).svg;
            }
            if(matches(pageEditRegions(doc,entries,page,info,catalog,svg)))return page+1;
        }
    }
    return null;
}

// Map a rendered control occurrence back through its owning HWPX paragraph and
// table cells. Picture resource IDs alone cannot distinguish repeated artwork.
export function findObjectRegions(doc, bytes, section, offset, kind) {
    const entries=readHwpxPackage(bytes);
    if(!/^Contents\/section\d+\.xml$/.test(section)||!entries[section])return [];
    return objectRegionLookup(doc,entries,Number(section.match(/\d+/)[0]))(section,offset,kind);
}

export function objectRegionLookup(doc,entries,onlySection){
    const sections=new Map(),recordsByOwner=new Map();
    for(let page=0;page<doc.pageCount();page++){
        const info=JSON.parse(doc.getPageInfo(page));
        if(onlySection!=null&&info.sectionIndex!==onlySection)continue;
        for(const control of JSON.parse(doc.getPageControlLayout(page)).controls){
            if(control.headerFooter)continue;
            const key=control.secIdx+':'+control.paraIdx;
            if(!recordsByOwner.has(key))recordsByOwner.set(key,[]);
            recordsByOwner.get(key).push({control,page,info});
        }
    }
    const name=node=>node?.name.split(':').at(-1);
    return (section,offset,kind)=>{
        if(!/^Contents\/section\d+\.xml$/.test(section)||!entries[section])return [];
        if(!sections.has(section)){
            const {nodes}=indexHwpxSection(strFromU8(entries[section]),section);
            sections.set(section,{children:Map.groupBy(nodes,n=>n.parent),offsets:new Map(nodes.map(n=>[n.start,n]))});
        }
        const {children,offsets}=sections.get(section);
        const of=(parent,tag)=>(children.get(parent)??[]).filter(node=>name(node)===tag);
        const ancestor = (node, tag) => {
            while (node && name(node) !== tag) node = node.parent;
            return node;
        };
        const target = offsets.get(offset);
        if (!target || name(target) !== ({table:'tbl', cell:'tc', picture:'pic'})[kind]) return [];
        const shape = kind === 'cell' ? ancestor(target, 'tbl') : target;
        const chain = [];
        let body;
        for (let node = shape; node;) {
            const paragraph = ancestor(node, 'p');
            if (!paragraph) return [];
            const siblings = of(paragraph, 'run').flatMap(run => of(run, name(node)));
            if (!siblings.includes(node)) return [];
            const step = {type:name(node) === 'tbl' ? 'table' : 'image', ordinal:siblings.indexOf(node), count:siblings.length};
            chain.unshift(step);
            if (name(paragraph.parent) === 'sec') { body = paragraph; break; }
            const cell = paragraph.parent?.parent;
            if (name(cell) !== 'tc' || name(paragraph.parent) !== 'subList') return [];
            const grid = of(cell, 'cellAddr')[0]?.attrs;
            if (!grid) return [];
            step.row = Number(grid.rowAddr);
            step.col = Number(grid.colAddr);
            step.para = of(paragraph.parent, 'p').indexOf(paragraph);
            node = ancestor(cell, 'tbl');
        }
        if (!body) return [];
        const sec = Number(section.match(/\d+/)[0]), para = of(body.parent, 'p').indexOf(body);
        const records=recordsByOwner.get(sec+':'+para)||[];
        let matches = records, parentIndices = [];
        for (const [depth, step] of chain.entries()) {
            matches = records.filter(({control}) => {
                const path = control.cellPath ?? [];
                if (control.type !== step.type || path.length !== depth) return false;
                return path.every((entry, i) => {
                    if (entry.controlIndex !== parentIndices[i] || entry.cellParaIndex !== chain[i+1].para) return false;
                    const cell = JSON.parse(doc.getCellInfoByPath(sec, para, JSON.stringify(path.slice(0,i+1))));
                    return cell.row === chain[i+1].row && cell.col === chain[i+1].col;
                });
            });
            const indexes = [...new Set(matches.map(r => r.control.controlIdx))].sort((a,b) => a-b);
            if (indexes.length !== step.count) return [];
            const index = indexes[step.ordinal];
            matches = matches.filter(r => r.control.controlIdx === index);
            parentIndices.push(index);
        }
        const addr = kind === 'cell' && of(target, 'cellAddr')[0]?.attrs;
        return matches.flatMap(({control, page, info}) => {
            const box = kind === 'cell' ? control.cells?.find(c => c.row === Number(addr?.rowAddr) && c.col === Number(addr?.colAddr)) : control;
            if (!box || ![box.x,box.y,box.w,box.h].every(Number.isFinite) || box.w <= 0 || box.h <= 0) return [];
            return [{page:page+1, left:box.x/info.width, top:box.y/info.height,
                right:(box.x+box.w)/info.width, bottom:(box.y+box.h)/info.height,
                object:{type:control.type, section:sec, para, control:control.controlIdx, cellPath:control.cellPath ?? [],
                    row:addr ? Number(addr.rowAddr) : null, column:addr ? Number(addr.colAddr) : null}}];
        });
    };
}

// One layout pass per saved revision. Flat XML paragraph indices and control
// offsets join the live page to the same addresses used by the inventory.
export function workspaceLocations(doc,entries,catalog){
    const rows=[],cache=new Map(),objects=objectRegionLookup(doc,entries);
    for(let p=0;p<doc.pageCount();p++){
        const info=JSON.parse(doc.getPageInfo(p));
        const positions=pageEditRegions(doc,entries,p,info,catalog,null,cache);
        for(const pos of positions){
            for(const box of pos.regions)rows.push({section:pos.section,paragraph:pos.paragraphIndex,
                kind:'paragraph',page:p+1,...box,bodyParagraph:pos.kind==='paragraph' && pos.liveTarget && !pos.liveTarget.cellPath?.length ? pos.liveTarget.paragraphIndex : null});
        }
    }
    for(const section of Object.keys(entries).filter(k=>/^Contents\/section\d+\.xml$/.test(k))){
        const {nodes}=indexHwpxSection(strFromU8(entries[section]),section);
        for(const node of nodes){
            const kind={tbl:'table',tc:'cell',pic:'picture'}[node.name.split(':').at(-1)];
            if(!kind)continue;
            for(const region of objects(section,node.start,kind))
                rows.push({section,offset:node.start,kind,...region});
        }
    }
    return rows;
}
