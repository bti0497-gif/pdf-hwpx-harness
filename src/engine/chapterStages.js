import {strFromU8} from 'fflate';
import {readHwpxPackage,indexHwpxSection} from './hwpxPackage.js';
import {engineHash} from './engineContract.js';
import {chapterHint} from './chapterModel.js';

const compact=text=>String(text??'').normalize('NFC').replace(/\s+/gu,'');
const heading=new Set(['chapterTitle','majorHeading','subheading']);
const stageOf=role=>heading.has(role)?'F':role==='table'||role==='tableBody'?'H':
    ['picture','caption'].includes(role)?'I':role==='formula'?'J':'G';

// Compare the actual serialized paragraphs with the linked inputs. A count
// of pages never participates in acceptance, including a retry.
export function inspectChapter(plan,bytes){
    const entries=readHwpxPackage(bytes,name=>/^Contents\/(?:section\d+\.xml|harness-(?:source|layout-evidence)\.json)$/.test(name));
    const meta=JSON.parse(strFromU8(entries['Contents/harness-source.json']));
    const bindings=meta.harnessBindings??JSON.parse(strFromU8(entries['Contents/harness-layout-evidence.json'])).harnessBindings;
    const targets=new Map(),hints=[];
    for(const [path,data] of Object.entries(entries)){
        if(!path.endsWith('.xml'))continue;
        const {nodes}=indexHwpxSection(strFromU8(data),path);
        for(const node of nodes){
            if(!node.paragraph)continue;
            const p=node.paragraph,text=p.textSlots.map(s=>s.text).join('');
            if(targets.has(node.attrs.id))hints.push(chapterHint(node.attrs.id,'K','문단 ID 중복',node.attrs.id,'고유 ID','확인 필요'));
            targets.set(node.attrs.id,{path,index:p.index,text,styleId:p.styleId});
        }
    }
    const links=new Map();
    for(const link of bindings.paragraphs){
        if(!link.objectId)continue;
        const target=targets.get(String(link.object));
        if(!links.has(link.objectId))links.set(link.objectId,[]);
        if(target)links.get(link.objectId).push(target);
    }
    for(const block of plan.blocks){
        if(block.table&&!block.table.figureGrid){
            for(const cell of block.table.cells){
                const id=block.id+'/cell/'+(cell.id??[cell.row,cell.column].join('-'));
                const rows=links.get(id)??[],actual=rows.map(row=>row.text).join('');
                if(!rows.length||compact(actual)!==compact(cell.text))
                    hints.push(chapterHint(id,'H','셀 내용 대응 미확인',actual,cell.text,'확인 필요'));
            }
        }
        if(!block.text?.trim()||!['heading','paragraph'].includes(block.kind))continue;
        const rows=links.get(block.id)??[];
        const actual=rows.map(t=>t.text).join('');
        if(rows.length!==1||compact(actual)!==compact(block.text))
            hints.push(chapterHint(block.id,'K',rows.length>1?'중복':'내용 대응 확인',actual,block.text,'확인 필요'));
    }
    return {hints,links:[...links].map(([objectId,rows])=>({objectId,targets:rows.map(({path,index,styleId})=>({path,index,styleId}))}))};
}

export function stageRegressed(before,after){
    return after.overlaps>before.overlaps||after.defects.some(key=>!before.defects.includes(key));
}

export async function writeChapterStages(plan,options,{write,render,signal}){
    const {objects,skill}=plan.chapter;
    const stages=[],hints=[...plan.chapter.hints];
    const original=plan.source.sha256;
    let accepted,applied={...skill,roles:{},parts:{}};
    const scope=stage=>objects.filter(o=>stageOf(o.role)===stage).map(o=>o.id);
    for(const stage of ['D','E','F','G','H','I','J']){
        const ids=stage==='D'?objects.map(o=>o.id):scope(stage);
        if(stage!=='E'&&!ids.length)continue;
        const roles=Object.fromEntries(Object.entries(skill.roles).filter(([key])=>stageOf(key)===stage));
        const changes=stage==='E'?{parts:skill.parts}:{roles:{...applied.roles,...roles}};
        let proposed={...applied,...changes};
        for(let attempt=0;attempt<2;attempt++){
            signal?.throwIfAborted();
            const candidate=write({...plan,chapter:{...plan.chapter,skill:proposed}},options);
            const check=inspectChapter(plan,candidate.bytes);
            const measured=await render(candidate.bytes,signal);
            const result={overlaps:measured.overlaps,pages:measured.pages,
                defects:check.hints.map(h=>h.objectId+'/'+h.reason),sha256:await engineHash(candidate.bytes)};
            const regressed=accepted&&stageRegressed(accepted.result,result);
            stages.push({stage,attempt,scope:ids,version:skill.version,inputSha256:accepted?.result.sha256??original,
                ...result,adopted:!regressed,reason:regressed?'앞 단계보다 겹침 또는 내용 결함 증가':'내용·겹침 검사 유지'});
            if(!regressed){
                accepted={candidate,result,check};
                applied=proposed;
                break;
            }
            if(attempt===0&&Object.keys(roles).length){
                const retry=Object.fromEntries(Object.entries(roles).map(([key,style])=>[key,{...style,beforePt:0,afterPt:0}]));
                if(JSON.stringify(roles)!==JSON.stringify(retry)){
                    proposed={...proposed,roles:{...applied.roles,...retry}};
                    continue;
                }
            }
            hints.push(chapterHint(ids[0]??objects[0].id,stage,'직전 판 복귀',result,accepted.result,'확인 필요'));
            break;
        }
    }
    const {candidate,check,result}=accepted;
    if(result.overlaps)hints.push(chapterHint(objects[0].id,'K','겹침 확인',result.overlaps,0,'확인 필요'));
    const inventory=new Map(objects.map(obj=>[obj.id,obj]));
    for(const link of check.links){
        const obj=inventory.get(link.objectId);
        if(!obj)continue;
        Object.assign(link,{role:obj.role,style:obj.style,parentId:obj.parentId,sources:obj.sources,
            stage:stageOf(obj.role),version:obj.styleVersion});
    }
    const review={stages,hints:[...hints,...check.hints],links:check.links,sourceSha256:original,
        outputSha256:result.sha256,skillId:skill.id,version:skill.version,reportReady:false,supervisorAccepted:false};
    candidate.review.chapterReview=review;
    return candidate;
}
