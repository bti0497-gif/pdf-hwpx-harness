import {compact} from './harnessNative.js';
import {runningFieldComparison} from './harnessPageFields.js';

const unit=String.raw`(?:[mμµkMGTn]?(?:Wh|VA|var|Hz|Pa|g|m|L|l|W|V|A|J|N|Ω)(?:[²³23])?(?:\s*\/\s*(?:[mkμµ]?[Llmsg]|일|월|년|h|min|sec)(?:[²³23])?)?|℃|°C|%|㎎|㎥|㎖|㎏|㎾|㎸|㎝|㎜|rpm|ppm|ppb|dB|년|월|일|회|개)`;
const tokenPattern=new RegExp(String.raw`[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?(?:[ \t]*`+unit+')?','gu');
const quantityPattern=new RegExp(String.raw`(?:(?<![\p{Letter}\d])[+−-])?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?(?:[ \t]*(?:개월|개소|`+unit+
    String.raw`)(?=$|[^\p{Letter}]|(?:은|는|이|가|을|를|에|의|간|마다|까지|부터|당)(?!\p{Letter})))?`,'gu');
function frequencies(iterable){
    const out=new Map();for(const value of iterable)out.set(value,(out.get(value)||0)+1);return out;
}
function delta(a,b){
    const difference=(x,y)=>Object.fromEntries([...x].filter(([k,v])=>v>(y.get(k)||0)).map(([k,v])=>[k,v-(y.get(k)||0)]));
    return {source:Object.fromEntries(a),candidate:Object.fromEntries(b),missing:difference(a,b),extra:difference(b,a)};
}
export function quantityMatches(text){return text.normalize('NFC').matchAll(tokenPattern);}
export function locatedQuantityMatches(text){return text.normalize('NFC').matchAll(quantityPattern);}

export function collapsePdfOverprints(texts,isHeader){
    const overprints=[],removed=new Set();
    const byText=Map.groupBy(texts.filter(row=>row.bbox&&compact(row.text)),row=>compact(row.text));
    const shadows=new Map();
    for(const family of byText.values())for(const [index,first] of family.entries()){
        if(removed.has(first))continue;
        for(const second of family.slice(index+1)){
            const d=second.bbox.map((n,i)=>n-first.bbox[i]);
            if(d.every(value=>Math.abs(value)<=.02)){
                if(!removed.has(second))overprints.push({text:second.text,bbox:second.bbox,visible:first.bbox,kind:'same-position'});
                removed.add(second);continue;
            }
            if(!isHeader(first.bbox)||!isHeader(second.bbox)||Math.abs(d[0]-d[2])>.05||Math.abs(d[1]-d[3])>.05||
                ![d[0],d[1]].every(value=>Math.abs(value)>=.5&&Math.abs(value)<=1.5)||Math.sign(d[0])!==Math.sign(d[1]))continue;
            const [upper,lower]=d[1]>0?[first,second]:[second,first];
            const shift=d.slice(0,2).map(value=>Math.round(Math.abs(value)*20)).join(':');
            if(!shadows.has(shift))shadows.set(shift,[]);
            shadows.get(shift).push({upper,lower});
        }
    }
    for(const pairs of shadows.values()){
        if(new Set(pairs.map(pair=>compact(pair.upper.text))).size<2)continue;
        for(const {upper,lower} of pairs)if(!removed.has(upper)&&!removed.has(lower)){
            overprints.push({text:lower.text,bbox:lower.bbox,visible:upper.bbox,kind:'header-shadow'});
            removed.add(lower);
        }
    }
    return {texts:texts.filter(row=>!removed.has(row)),overprints};
}

export function physicalTextRuns(rows,cellOf=()=>null){
    const groups=[];
    for(const item of [...rows].sort((a,b)=>(a.baseline??a.bbox[3])-(b.baseline??b.bbox[3]))){
        const baseline=item.baseline??item.bbox[3];
        if(!groups.length||baseline-groups.at(-1).baseline>.55)groups.push({baseline,items:[]});
        groups.at(-1).items.push(item);
    }
    return groups.flatMap(({items})=>{
        const lines=[];
        for(const row of items.sort((a,b)=>a.bbox[0]-b.bbox[0])){
            const prior=lines.at(-1),gap=prior?row.bbox[0]-prior.bbox[2]:Infinity;
            const cell=cellOf(row.bbox);
            const percent=cell&&cell===prior?.cell&&/^%/u.test(row.text)&&/\d\s*$/u.test(prior.text);
            if(prior?.cell!==cell||gap>(percent?7:4)||gap<-.8)lines.push({...row,cell});
            else lines[lines.length-1]={...prior,text:prior.text+(gap>.55?' ':'')+row.text,
                bbox:[prior.bbox[0],Math.min(prior.bbox[1],row.bbox[1]),row.bbox[2],Math.max(prior.bbox[3],row.bbox[3])]};
        }
        return lines;
    });
}
function tokens(text){return [...quantityMatches(text)].map(m=>m[0].replace(/[ \t]+/g,' '));}
const paragraphKinds=new Set(['paragraph','heading','toc']);
const overlaps=(a,b,pad=1)=>a&&b&&Math.min(a[2],b[2])+pad>=Math.max(a[0],b[0])&&Math.min(a[3],b[3])+pad>=Math.max(a[1],b[1]);
function samePlacement(a,b){return a&&b&&a.every((n,i)=>Math.abs(n-b[i])<=1);}
function has(delta){return Object.keys(delta.missing).length||Object.keys(delta.extra).length;}

export function boundFigureOperators(items){
    return new Map([...Map.groupBy(items.filter(i=>i.kind==='picture'&&i.imageKind==='figure'&&i.parts?.length===1&&
        Number.isInteger(i.parts[0].operator)),i=>i.source.page)].map(([page,figures])=>[page,new Set(figures.map(i=>i.parts[0].operator))]));
}

export function compareDirect(raw,inventory,actual){
    const pages=[],issues=[],picturePlacements=[];
    for(const page of raw){
        const n=page.page,expected=inventory.filter(i=>i.source.page===n),written=actual.filter(i=>i.page===n);
        const native=written.filter(i=>paragraphKinds.has(i.kind));
        const sourceText=page.texts.map(t=>t.text).join(' '),targetText=native.map(i=>i.displayText??i.text).join('\n');
        const srcChars=Array.from(compact(sourceText)),dstChars=Array.from(compact(targetText));
        const fields=runningFieldComparison(page.texts,expected,native,written);
        const chars=delta(frequencies(compact(fields.source)),frequencies(compact(fields.target)));
        const quantities=delta(frequencies(tokens(fields.source)),frequencies(tokens(fields.target)));
        const pics=written.filter(i=>i.kind==='picture');
        const hashes=delta(frequencies(page.images.map(i=>i.hash).filter(Boolean)),frequencies(pics.map(i=>i.hash).filter(Boolean)));
        const summary={page:n,sourceCharacters:srcChars.length,targetCharacters:dstChars.length,characters:chars,tokens:quantities,
            fieldReplacements:fields.replacements,sourceImages:page.images.length,targetImages:pics.length,hashes,unreadSourceHashes:page.images.filter(i=>!i.hash).length,
            encodedResources:Object.fromEntries(frequencies(page.images.map(i=>i.encodedStreamHash).filter(Boolean))),
            noEncodedStream:page.images.filter(i=>!i.encodedStreamHash).length,
            unreadTargetHashes:pics.filter(i=>!i.hash).length,
            targetResources:pics.map(i=>({address:i.address,binaryItemId:i.resource,fileHash:i.fileHash,pixelHash:i.hash}))};
        pages.push(summary);
        for(const [flag,code] of [[has(chars),'characterMultiplicity'],[has(quantities),'numericUnitDelta'],
            [has(hashes)||pics.length!==page.images.length,'pictureMultiplicity'],[summary.unreadSourceHashes+summary.unreadTargetHashes,'pixelHashUnavailable'],[summary.noEncodedStream,'encodedStreamUnavailable']])
            if(flag)issues.push({code,source:{page:n}});
        const owners=expected.filter(i=>paragraphKinds.has(i.kind)&&compact(i.text)).flatMap(i=>
            (i.source.fragments||[{text:i.text,bbox:i.source.bbox}]).map(f=>({value:compact(f.text),bbox:f.bbox,claimed:[]})));
        for(const graph of expected.filter(i=>i.kind==='graph'))
            for(const label of graph.labels)owners.push({value:compact(label.text),bbox:label.bbox,claimed:[]});
        for(const t of page.texts){
            const candidates=owners.filter(i=>overlaps(t.bbox,i.bbox));
            const part=compact(t.text);if(!part)continue;
            let assigned=false;
            for(const owner of candidates){
                for(let at=owner.value.indexOf(part);at>=0;at=owner.value.indexOf(part,at+part.length)){
                    const end=at+part.length;
                    if(owner.claimed.some(([a,b])=>at<b&&a<end))continue;
                    owner.claimed.push([at,end]);assigned=true;break;
                }
                if(assigned)break;
            }
            if(!assigned)
                issues.push({code:'unownedSourceText',source:{page:n,bbox:t.bbox},text:t.text});
        }
        const pictureOwners=expected.flatMap(i=>i.parts?i.parts.map(p=>({id:p.id,owner:i,sourceImage:p.id,operator:p.operator,source:{page:n,bbox:p.bbox}})):
            i.kind==='picture'?[i]:[]);
        const used=new Set();
        for(const im of page.images){
            const available=pictureOwners.filter(i=>!used.has(i.id)&&samePlacement(i.source.bbox,im.placedBbox||im.bbox));
            const owner=available.find(i=>i.operator===im.operator)||available[0];
            if(owner)used.add(owner.id);
            else issues.push({code:'unownedSourceImage',source:{page:n,bbox:im.bbox},hash:im.hash,operator:im.operator});
            if(owner&&im.hash){
                const instance=pics.filter(i=>i.sourceImage===owner.sourceImage);
                if(instance.length!==1)continue;
                const eligible=owner.owner?.kind==='picture'&&owner.owner.imageKind==='figure'&&owner.owner.parts?.length===1&&
                    owner.owner.parts[0].operator===im.operator;
                const match=eligible&&im.placed?.find(pixel=>pixel.hash===instance[0].hash);
                if(eligible)picturePlacements.push({id:owner.owner.id,sourcePage:n,sourceImageId:owner.sourceImage,operator:im.operator,
                    address:instance[0].address,rawHash:im.hash,candidateHash:instance[0].hash??null,
                    status:instance[0].hash===im.hash?'raw-match':match?'placed-match':'unconfirmed',reference:match||null});
                if(instance[0].hash!==im.hash&&!match)
                    issues.push({code:'instancePixelMismatch',id:owner.owner?.id||owner.id,kind:owner.owner?.kind||'picture',source:owner.source,address:instance[0].address,expected:im.hash,actual:instance[0].hash??null});
            }
        }
    }
    return {schema:'hwpx-harness-direct-pdf-check/1',method:'PDF text layer and painted image instances vs reopened XML, SHA-256 of dimensions and decoded RGBA',pages,issues,picturePlacements};
}
