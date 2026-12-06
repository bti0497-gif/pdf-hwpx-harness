import {execFile} from 'node:child_process';
import {readFile,stat} from 'node:fs/promises';
import {promisify} from 'node:util';
import {renderAsync} from '@resvg/resvg-js';
import {sfntUnicodeMap} from '../engine/sfntFonts.js';

const queryFonts=promisify(execFile);
const generic=/^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui)$/iu;
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
const decode=text=>text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gu,(_,item)=>
    item[0]!=='#'?entities[item]:String.fromCodePoint(item[1]==='x'?parseInt(item.slice(2),16):Number(item.slice(1))));

async function readGlyphMap(path){
    const info=await stat(path);
    if(!info.isFile()||info.size>32*1024*1024)return null;
    return sfntUnicodeMap(await readFile(path));
}

async function windowsFaces(){
    const code=["$ErrorActionPreference='Stop'",'[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
        'Add-Type -AssemblyName PresentationCore',
        '$rows=foreach($family in [Windows.Media.Fonts]::SystemFontFamilies){',
        '$paths=foreach($style in $family.GetTypefaces()){ $face=$null;',
        'if($style.TryGetGlyphTypeface([ref]$face) -and $face.FontUri.IsFile){$face.FontUri.LocalPath} }',
        '[pscustomobject]@{names=@($family.Source; $family.FamilyNames.Values);paths=@($paths | Sort-Object -Unique)} }',
        'ConvertTo-Json -InputObject @($rows) -Depth 4 -Compress'].join('\n');
    const {stdout}=await queryFonts('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',
        Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,encoding:'utf8',timeout:10000,maxBuffer:2*1024*1024});
    const names=new Map();
    for(const row of JSON.parse(stdout))for(const name of row.names){
        const key=name.toLowerCase();
        const paths=names.get(key)??new Set();
        row.paths.forEach(path=>paths.add(path));
        names.set(key,paths);
    }
    return names;
}

// Avoid rediscovering installed fonts for every rasterized page. Restrict the
// font database only for explicit faces with full glyph coverage, and verify
// the first raster for each file set against the regular renderer.
export function createFontScopedRenderer(){
    let faces;
    const coverage=new Map(), checked=new Map();
    async function select(svg){
        if(process.platform!=='win32'||/<(?:style|tspan|textPath)\b/u.test(svg))return null;
        const names=await (faces??=windowsFaces().catch(()=>null));
        if(!names)return null;
        const files=new Set();
        const texts=[...svg.matchAll(/<text\b([^<>]*)>([^<>]*)<\/text>/gu)];
        if(texts.length!==(svg.match(/<text\b/gu)?.length??0))return null;
        for(const text of texts){
            const family=text[1].match(/\bfont-family="([^"]+)"/u)?.[1];
            if(!family||/\bstyle=/u.test(text[1]))return null;
            const requested=decode(family).split(',').map(part=>part.trim().replace(/^["']|["']$/gu,''));
            const name=requested.find(part=>generic.test(part)||names.has(part.toLowerCase()));
            if(!name||generic.test(name))return null;
            const paths=names.get(name.toLowerCase());
            if(!paths.size||paths.size>12)return null;
            const glyphs=[...new Set(decode(text[2]))].filter(char=>char.trim()).map(char=>char.codePointAt(0));
            for(const path of paths){
                if(!coverage.has(path))coverage.set(path,readGlyphMap(path).catch(()=>null));
                const map=await coverage.get(path);
                if(!map||glyphs.some(code=>!map.has(code)))return null;
                files.add(path);
            }
        }
        return files.size&&files.size<=24?[...files].sort():null;
    }
    return async function render(svg,options,signal){
        const files=await select(svg).catch(()=>null);
        if(!files)return renderAsync(svg,options,signal);
        const key=JSON.stringify(files), scoped={...options,font:{loadSystemFonts:false,fontFiles:files}};
        if(!checked.has(key)){
            const baseline=renderAsync(svg,options,signal);
            const proof=Promise.all([baseline,renderAsync(svg,scoped,signal)]).then(([a,b])=>
                a.width===b.width&&a.height===b.height&&a.pixels.equals(b.pixels),()=>false);
            checked.set(key,proof);
            await proof;
            return baseline;
        }
        if(await checked.get(key)){
            try{return await renderAsync(svg,scoped,signal);}
            catch{signal?.throwIfAborted();}
        }
        return renderAsync(svg,options,signal);
    };
}
