import {createHash,randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,openSync,readFileSync,closeSync,fstatSync,writeFileSync,renameSync,
    readdirSync,statSync,unlinkSync,utimesSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {GlobalFonts} from '@napi-rs/canvas';

const hash=value=>createHash('sha256').update(value).digest('hex');
const limit=384*1024*1024, maxEntry=16*1024*1024;
const filename=/^[0-9a-f]{64}\.page$/u;
function fontState(){
    // The persistent path is enabled for the Windows worker. Font files and
    // the renderer's visible family set participate in the cache key.
    if(process.platform!=='win32'||!process.env.WINDIR)return null;
    const scopes=[join(process.env.WINDIR,'Fonts')];
    if(process.env.LOCALAPPDATA)scopes.push(join(process.env.LOCALAPPDATA,'Microsoft','Windows','Fonts'));
    return [GlobalFonts.families,scopes.map(scope=>{
        try{return readdirSync(scope).filter(name=>/\.(tt[fc]|ot[fc]|fon)$/iu.test(name)).sort().map(name=>{
            const file=statSync(join(scope,name));
            return [name,file.size,file.mtimeMs,file.ctimeMs];
        });}catch(error){if(error.code!=='ENOENT')throw error;return [];}
    })];
}

export function renderedPageDiskCache(root,{fontStamp,byteLimit=limit,revision='visual-pixels/1',readOnly=false}={}){
    if(!root||!isAbsolute(root))return undefined;
    let version,files,used=0;
    try{
        const fonts=fontStamp??fontState();
        if(!fonts)return undefined;
        version=hash(JSON.stringify([revision,process.versions.node,'RHWP 0.8.7','resvg 2.6.2','pdfjs 5.4.624',fonts]));
        if(!readOnly)mkdirSync(root,{recursive:true});
        if(!lstatSync(root).isDirectory())return undefined;
        files=new Map(readdirSync(root).filter(name=>filename.test(name)).flatMap(name=>{
            try{
                const stat=lstatSync(join(root,name));
                if(!stat.isFile()||stat.size>maxEntry)return [];
                used+=stat.size;
                return [[name,{size:stat.size,time:stat.mtimeMs}]];
            }catch{return [];}
        }));
    }catch{return undefined;}
    const nameFor=key=>hash(version+'\0'+key)+'.page';
    const remove=name=>{
        try{unlinkSync(join(root,name));}catch(error){if(error.code!=='ENOENT')return false;}
        used-=files.get(name)?.size??0;files.delete(name);
        return true;
    };
    function trim(extra){
        for(const [name] of [...files].sort((a,b)=>a[1].time-b[1].time)){
            if(used+extra<=byteLimit)break;
            remove(name);
        }
        return used+extra<=byteLimit;
    }
    if(!readOnly)trim(0);
    return {
        has:key=>files.has(nameFor(key)),
        get(key){
            const name=nameFor(key);
            if(!files.has(name))return undefined;
            const path=join(root,name);
            let fd;
            try{
                if(!lstatSync(path).isFile())return undefined;
                fd=openSync(path,'r');
                const stat=fstatSync(fd);
                if(stat.size<=64||stat.size>maxEntry)return undefined;
                const stored=readFileSync(fd),png=stored.subarray(64);
                if(stored.subarray(0,64).toString('ascii')!==hash(name+'\0'+hash(png)))return undefined;
                if(!readOnly){
                    const now=new Date();
                    files.get(name).time=now.valueOf();
                    try{utimesSync(path,now,now);}catch{/* The entry can still be read. */}
                }
                return png;
            }catch{return undefined;}
            finally{if(fd!==undefined)closeSync(fd);}
        },
        set(key,png){
            if(readOnly)return;
            const name=nameFor(key), size=png.length+64;
            if(size>maxEntry||size>byteLimit||!trim(size-(files.get(name)?.size??0)))return;
            const tmp=join(root,name+'.'+randomUUID()+'.tmp');
            try{
                writeFileSync(tmp,Buffer.concat([Buffer.from(hash(name+'\0'+hash(png)),'ascii'),png]),{flag:'wx'});
                renameSync(tmp,join(root,name));
                used+=size-(files.get(name)?.size??0);
                files.set(name,{size,time:Date.now()});
            }catch{/* The worker can always recreate the page. */}
            finally{try{unlinkSync(tmp);}catch{/* Rename or a failed write already removed it. */}}
        }
    };
}
