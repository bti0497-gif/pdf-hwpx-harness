import {createCanvas} from '@napi-rs/canvas';
import {createHash} from 'node:crypto';
import {compact} from '../engine/harnessNative.js';
import {recognizeUnitBrackets} from '../engine/pdfRasterUnits.js';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const listText=/[A-Za-z]+(?:[ '-][A-Za-z]+)*(?:,\s*[A-Za-z]+(?:[ '-][A-Za-z]+)*)+/gu;
const latinWords=value=>value.match(/[A-Za-z]+/gu)??[];
const normalizeList=value=>value.trim().replace(/\s*,\s*/gu,', ').replace(/\s+/gu,' ');

const bracketedMeasure=/(?<![\d.,])(-?\d+(?:,\d{3})*(?:\.\d+)?)([ \t]*)\[([^\[\]\r\n]{1,16})\]/gu;
const numericToken=value=>value.replaceAll(',','');
const readMeasurements=text=>[...recognizeUnitBrackets(text.normalize('NFC')).text.matchAll(bracketedMeasure)];

export async function corroborateQuotedUnits(before,hints,variant,english){
    if(!hints.length)return null;
    const measures=[...before.matchAll(bracketedMeasure)];
    const windows=readMeasurements(variant.windows);
    const other=variant.other?.confidence>=85?readMeasurements(variant.other.text):[];
    const supports=(readings,value,unit)=>{
        const supported=readings.filter(row=>numericToken(row[1])===numericToken(value));
        return supported.length===1&&supported[0][3]===unit;
    };
    let englishUnits;
    const edits=new Map();
    for(const hint of hints){
        const from=[...hint.before.matchAll(bracketedMeasure)],to=[...hint.after.matchAll(bracketedMeasure)];
        if(from.length!==1||to.length!==1||from[0][0]!==hint.before||to[0][0]!==hint.after||
            from[0][1]!==to[0][1]||from[0][3]===to[0][3])continue;
        const [,value,,unit]=to[0];
        const known=recognizeUnitBrackets(`${value}［${unit}］`).text===`${value}[${unit}]`;
        const matches=measures.filter(match=>match[1]===value);
        if(!known||matches.length!==1||matches[0][3]!==from[0][3]||!supports(windows,value,unit))continue;
        if(!supports(other,value,unit)){
            // The English reader's line-wide confidence includes the Korean
            // context. Require the complete, unique numeric token in both
            // readers instead, including the closing bracket and exact unit.
            englishUnits??=readMeasurements((await english.read(variant.canvas,`repair/measure/${variant.sha256}`))?.text??'');
            if(!supports(englishUnits,value,unit))continue;
        }
        const [match]=matches;
        if(edits.has(match.index)&&edits.get(match.index).unit!==unit)return null;
        edits.set(match.index,{match,unit});
    }
    if(!edits.size)return null;
    let after=before;
    for(const {match,unit} of [...edits.values()].sort((a,b)=>b.match.index-a.match.index)){
        const end=match.index+match[0].length,start=end-match[3].length-1;
        after=after.slice(0,start)+unit+after.slice(end-1);
    }
    return {after,readingMode:'quotedMeasurementUnit',quotedEvidence:englishUnits?.map(row=>row[0])};
}

export function latinList(line){
    const matches=[...line.matchAll(/\((?=[A-Za-z])(?<payload>[^가-힣\r\n]+)/gu)]
        .filter(match=>match.groups.payload.includes(',')&&latinWords(match.groups.payload).length>=2);
    if(matches.length!==1)return null;
    const match=matches[0],raw=match.groups.payload;
    const payload=raw.replace(/[\s)]*$/u,'');
    return {payload,start:match.index+1,end:match.index+1+payload.length,closed:/\)\s*$/u.test(raw)};
}

export function corroboratedLatinList(before,windowsKorean,english,windowsEnglish=''){
    const native=latinList(before);
    if(!native||/\d/u.test(native.payload)||native.payload.length>120)return null;
    const windowsLists=[...windowsKorean.matchAll(listText),...windowsEnglish.matchAll(listText)].map(match=>normalizeList(match[0]));
    const englishLists=new Set([...english.matchAll(listText)].map(match=>normalizeList(match[0])));
    const shared=new Set(latinWords(native.payload));
    const commaCount=value=>[...value].filter(char=>char===',').length;
    const supported=[...new Set(windowsLists)].filter(value=>englishLists.has(value)&&
        commaCount(value)===commaCount(native.payload)&&latinWords(value).some(word=>shared.has(word)));
    if(supported.length!==1||normalizeList(native.payload)===supported[0])return null;
    return before.slice(0,native.start)+supported[0]+before.slice(native.end);
}

export function latinContinuation(before,previous){
    const list=latinList(previous??'');
    return list&&!list.closed&&list.end===previous.trimEnd().length&&/^[가-힣]{2,10}\s/u.test(before);
}

export async function corroborateLeadingClose(before,previous,source,words,recognize){
    if(!latinContinuation(before,previous)||source.other?.confidence<85||!words.length)return null;
    const prefix=before.match(/^[가-힣]+/u)[0],tail=compact(before.slice(prefix.length)),reference=compact(source.other?.text);
    if(tail.length<10||!reference.endsWith(tail)||!compact(source.windows).endsWith(tail))return null;
    const expected=reference.slice(0,-tail.length);
    if(!/^[가-힣]{1,4}\)[가-힣]{1,5}$/u.test(expected))return null;
    const [x,y,right,bottom]=words[0].bbox;
    if(x<0||right<=x||bottom<=y)return null;
    for(const padding of [1,1.3,1.6]){
        const width=Math.min(source.canvas.width,Math.ceil(right+(bottom-y)*padding));
        const focus=createCanvas(width,source.canvas.height);
        try{
            focus.getContext('2d').drawImage(source.canvas,0,0);
            const png=focus.toBuffer('image/png');
            const read=(await recognize(png)).map(word=>word.text).join(' ');
            if(compact(read).startsWith(expected))return {after:expected+before.slice(prefix.length),focusSha256:sha(png),read};
        }finally{focus.width=focus.height=1;}
    }
    return null;
}

function glyphOne(canvas,bounds){
    if(!bounds?.every(Number.isFinite))return false;
    const x=Math.max(0,Math.floor(bounds[0])-2),y=Math.max(0,Math.floor(bounds[1])-2);
    const width=Math.min(canvas.width-x,Math.ceil(bounds[2])+2-x),height=Math.min(canvas.height-y,Math.ceil(bounds[3])+2-y);
    if(width<12||height<14)return false;
    const data=canvas.getContext('2d').getImageData(x,y,width,height).data;
    const ink=(x,y)=>data[(y*width+x)*4]<170;
    const cols=Array.from({length:width},(_,column)=>Array.from({length:height},(_,row)=>row).some(row=>ink(column,row)));
    const first=cols.indexOf(true),last=cols.indexOf(false,first);
    if(first<0||last<0||last-first<4||last-first>height*.75||!cols.slice(last).some(Boolean))return false;
    const rows=Array.from({length:height},(_,row)=>Array.from({length:last-first},(_,i)=>first+i).filter(column=>ink(column,row)))
        .filter(row=>row.length);
    if(rows.length<12)return false;
    const middle=rows[Math.floor(rows.length*.55)],top=rows[0],base=rows.at(-1);
    const span=points=>points.at(-1)-points[0]+1;
    // A printed 1 has an upper flag to one side and a foot. Require both
    // so an uppercase I or a bare vertical line cannot corroborate the count.
    return span(top)<=1.35*span(middle)&&span(base)>=1.9*span(middle)&&
        top.at(-1)<=middle.at(-1)+1&&rows.slice(1,Math.ceil(rows.length*.22)).some(row=>row[0]<middle[0]-1);
}

export async function corroborateQuotedLatin(before,hints,variant,words,english,recognizeEnglish){
    const result=[];
    const phrase=/[A-Za-z]+(?:[ -][A-Za-z]+)+/u;
    const containsPhrase=(text,expected)=>{
        const at=text.indexOf(expected);
        return at>=0&&!/[A-Za-z0-9]/u.test(text[at-1]??'')&&!/[A-Za-z0-9]/u.test(text[at+expected.length]??'');
    };
    for(const hint of hints){
        const start=before.indexOf(hint.before);
        if(start<0||before.indexOf(hint.before,start+1)>=0)continue;
        const letters=hint.after.match(phrase),written=hint.before.match(phrase);
        const quantity=hint.after.match(/(?<![\p{L}\p{N}])1[A-Z]{2,8}$/u)?.[0];
        const expected=quantity??letters?.[0];
        if(!expected)continue;
        if(quantity&&hint.before!==hint.after.slice(0,-quantity.length)+'I'+quantity.slice(1))continue;
        if(!quantity&&(!written||!letters||hint.after!==hint.before.slice(0,written.index)+letters[0]+
            hint.before.slice(written.index+written[0].length)))continue;
        const reading=await english.read(variant.canvas,`repair/latin/${variant.sha256}`);
        if((reading?.confidence??0)<(quantity?52:72)||!containsPhrase(reading.text,expected))continue;
        let independent;
        if(quantity){
            const named=words.filter(word=>word.text==='I'+quantity.slice(1));
            if(named.length!==1||!glyphOne(variant.canvas,named[0].bbox))continue;
            independent='digitOneStroke';
        }else{
            const text=(await recognizeEnglish(variant.canvas.toBuffer('image/png'))).map(word=>word.text).join(' ');
            if(!containsPhrase(text,expected)||!latinWords(expected).some(word=>latinWords(written[0]).includes(word)))continue;
            independent=text;
        }
        result.push({after:before.slice(0,start)+hint.after+before.slice(start+hint.before.length),
            readingMode:quantity?'letterDigitShape':'latinPhrase',quotedEvidence:[reading,independent]});
    }
    return result.length===1?result[0]:null;
}

export function localizedParenthesis(before,after){
    const a=compact(before),b=compact(after);
    let start=0,end=0;
    while(start<Math.min(a.length,b.length)&&a[start]===b[start])start++;
    while(end<Math.min(a.length,b.length)-start&&a.at(-end-1)===b.at(-end-1))end++;
    const old=a.slice(start,a.length-end),next=b.slice(start,b.length-end);
    if(start<8||end<8||!/^\p{Script=Hangul}{1,3}$/u.test(old)||!/^\p{Script=Hangul}{1,3}\)$/u.test(next))return null;
    const prefix=a.slice(start-2,start),suffix=b[b.length-end];
    return {prefix,old,next,suffix,following:b.slice(b.length-end,b.length-end+2),anchor:prefix+next+suffix};
}

export async function corroborateFocusedParenthesis(before,hints,variant,words,recognize,witness){
    for(const hint of hints){
        if(compact(hint.before)!==compact(before))continue;
        const change=localizedParenthesis(before,hint.after);
        if(!change)continue;
        const start=words.findIndex(word=>compact(word.text).endsWith(change.prefix));
        if(start<0||!words[start+1]?.bbox||!compact(words[start+1].text).endsWith(change.following))continue;
        const [left]=words[start].bbox,wordEnd=words[start+1].bbox[2];
        // Keep the native word's unchanged neighbours in the crop. The two
        // readers may segment the same corrected token differently.
        for(const pad of [-.08,.05,.28,.35,.55]){
            const x=Math.max(0,Math.floor(left-variant.canvas.height*.7));
            const width=Math.min(variant.canvas.width,Math.ceil(wordEnd+variant.canvas.height*pad))-x;
            if(width<=0)continue;
            const focus=createCanvas(width,variant.canvas.height);
            try{
                focus.getContext('2d').drawImage(variant.canvas,-x,0);
                const png=focus.toBuffer('image/png'),hash=sha(png);
                const [local,independent]=await Promise.all([witness.read(focus,`repair/paren/${hash}`),recognize(png)]);
                const text=independent.map(word=>word.text).join(' ');
                const witnessText=compact(text);
                if(local?.confidence>=85&&compact(local.text).includes(change.anchor)&&
                    (witnessText.includes(change.anchor)||witnessText===change.next+change.following))
                    return {after:hint.after,readingMode:'focusedParenthesis',quotedEvidence:[hash,local,text]};
            }finally{focus.width=focus.height=1;}
        }
    }
    return null;
}
