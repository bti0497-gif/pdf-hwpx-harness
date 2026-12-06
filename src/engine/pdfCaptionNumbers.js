import {indexHwpxSection} from './hwpxPackage.js';
import {strFromU8,strToU8} from 'fflate';

const escape=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const local=n=>n?.name.split(':').at(-1);
const prefix=/^\s*[<〈\[]?\s*(표|그림)\s*(\d+(?:\s*[-.]\s*\d+)*)(?=[>〉\]\s]|$)/u;

// Restricted to the PDF writer's own output. Both object numbering and field
// sequence must predict the printed suffix; no artificial counter restarts.
export function numberPdfCaptions(entries,checkDisplay){
    const objects={TABLE:0,PICTURE:0},fields={TABLE:0,PICTURE:0},evidence=[];
    const sections=[];
    for(const name of Object.keys(entries).filter(k=>/^Contents\/section\d+\.xml$/.test(k))
        .sort((a,b)=>Number(a.match(/\d+/)[0])-Number(b.match(/\d+/)[0]))){
        let xml=strFromU8(entries[name]);
        const changes=[];
        for(const node of indexHwpxSection(xml,name).nodes){
            const tag=local(node),type=node.attrs.numberingType;
            if(Object.hasOwn(objects,type))node.ordinal=++objects[type];
            if(tag==='startNum'){
                for(const [kind,attribute] of [['TABLE','tbl'],['PICTURE','pic']]){
                    const start=Number(node.attrs[attribute]);
                    if(start>0)objects[kind]=fields[kind]=start-1;
                }
            }
            if(!node.paragraph)continue;
            const slots=node.paragraph.textSlots,text=slots.map(s=>s.text).join('');
            const match=prefix.exec(text);

            let cap=node.parent;
            while(cap&&!['caption','p','tc','sec'].includes(local(cap)))cap=cap.parent;
            if(!match){
                if(local(cap)==='caption'&&/^\s*[<〈\[]\s*(표|그림)\s*계속\s*[>〉\]]/u.test(text))
                    evidence.push({section:name,paragraph:node.attrs.id,object:cap.parent?.attrs.id,text,reason:'continuationWithoutNewNumber'});
                continue;
            }
            // Standalone numbered titles cannot own a safe native counter.
            if(local(cap)!=='caption' && !/^[<〈\[]/.test(text.trimStart()))continue;
            const kind=match[1]==='표'?'TABLE':'PICTURE',number=match[2].match(/\d+$/)[0];
            const owner=local(cap)==='caption'?cap.parent:null;
            const record={section:name,paragraph:node.attrs.id,object:owner?.attrs.id,kind,number,text,
                objectOrdinal:owner?.ordinal??null,nextField:fields[kind]+1};
            evidence.push(record);
            if(owner?.attrs.numberingType!==kind){record.reason='noMatchingCaptionOwner';continue;}
            if(number!==String(owner.ordinal)||number!==String(fields[kind]+1)){record.reason='ordinalMismatch';continue;}
            const start=match[0].length-number.length;
            let offset=0,slot;
            for(const s of slots){
                if(start>=offset && start+number.length<=offset+s.text.length){slot=s;break;}
                offset+=s.text.length;
            }
            if(!slot?.plain || slot.tagName!=='hp:t'){record.reason='complexNumberRun';continue;}
            const at=start-offset;
            const field='<hp:ctrl><hp:autoNum num="'+number+'" numType="'+kind+'"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl>';
            changes.push({record,from:slot.begin,to:slot.end,xml:escape(slot.text.slice(0,at))+'</hp:t>'+field+'<hp:t>'+escape(slot.text.slice(at+number.length))});
            fields[kind]++;record.reason='displayUnverified';
        }
        if(changes.length)sections.push({name,xml,changes});
    }
    if(!sections.length||!checkDisplay)return evidence;
    const replace=(xml,changes)=>{
        for(const c of [...changes].reverse())xml=xml.slice(0,c.from)+c.xml+xml.slice(c.to);
        return strToU8(xml);
    };
    const tentative={...entries};
    for(const s of sections)tentative[s.name]=replace(s.xml,s.changes);
    const proposed=sections.flatMap(s=>s.changes.map(c=>c.record));
    let displayed;
    try{displayed=checkDisplay(tentative,proposed);}catch(error){
        for(const record of proposed)record.displayError=String(error.message);
        return evidence;
    }
    const blocked=new Set();
    for(const record of proposed){
        if(!displayed.has(record)){record.reason='displayMismatch';blocked.add(record.kind);}
        else record.reason=blocked.has(record.kind)?'precedingFieldUnverified':'automatic';
    }
    for(const s of sections){
        const accepted=s.changes.filter(c=>c.record.reason==='automatic');
        if(accepted.length)entries[s.name]=replace(s.xml,accepted);
    }
    return evidence;
}
