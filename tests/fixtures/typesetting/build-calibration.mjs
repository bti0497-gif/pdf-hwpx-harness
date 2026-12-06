import {readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {strToU8} from 'fflate';
import init,{HwpDocument} from '@rhwp/core';
import base from '../../../src/engine/assets/hwpxBase.json' with {type:'json'};
import {readHwpxPackage,packHwpxPackage} from '../../../src/engine/hwpxPackage.js';

// Controlled input for Hancom PDF printing. Do not derive the expected geometry
// from the PDF reconstruction writer we are calibrating.
export async function calibrationHwpx(footerProbe=false) {
    const entries={
        mimetype:strToU8('application/hwp+zip'),
        'version.xml':strToU8('<?xml version="1.0" encoding="UTF-8"?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.4" application="HWPX Reproduction Harness" appVersion="1"/>'),
        'META-INF/container.xml':strToU8('<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>'),
        'META-INF/manifest.xml':strToU8('<?xml version="1.0" encoding="UTF-8"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>'),
    };
    const mm=n=>Math.round(n*7200/25.4);
    const pages=[
        {orientation:'WIDELY',top:20,header:10},
        {orientation:'WIDELY',top:30,header:10},
        {orientation:'WIDELY',top:20,header:15},
        {orientation:'NARROWLY',top:20,header:10}
    ];
    let header=base.header.replace(/secCnt="\d+"/,`secCnt="${pages.length}"`);
    function addShapes(collection,tag,values,modify) {
        const original=header.match(new RegExp(`<hh:${tag}\\b[^>]*id="0"[^>]*>[\\s\\S]*?</hh:${tag}>`))[0];
        const next=Math.max(...[...header.matchAll(new RegExp(`<hh:${tag}\\b[^>]*id="(\\d+)"`,'g'))].map(m=>Number(m[1])))+1;
        const shapes=values.map((value,i)=>modify(original.replace('id="0"',`id="${next+i}"`),value));
        header=header.replace(new RegExp(`(<hh:${collection} itemCnt=")(\\d+)`),(_,prefix,n)=>prefix+(Number(n)+shapes.length))
            .replace(`</hh:${collection}>`,shapes.join('')+`</hh:${collection}>`);
        return new Map(values.map((v,i)=>[v,next+i]));
    }
    const chars=addShapes('charProperties','charPr',[8,10,12,14],(xml,n)=>xml.replace(/height="\d+"/,`height="${n*100}"`));
    const paras=addShapes('paraProperties','paraPr',[100,150,200],(xml,n)=>xml.replace('snapToGrid="1"','snapToGrid="0"')
        .replace(/<hh:lineSpacing\b[^>]*\/>/g,`<hh:lineSpacing type="PERCENT" value="${n}" unit="HWPUNIT"/>`));
    entries['Contents/header.xml']=strToU8(header);
    let id=1;
    const para=(text,size=10,spacing=100,controls='')=>
        `<hp:p id="${id++}" paraPrIDRef="${paras.get(spacing)}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${chars.get(size)}">${controls}<hp:t>${text}</hp:t></hp:run></hp:p>`;
    const items=[],spine=[];
    for(const [i,p] of pages.entries()) {
        const bottom=footerProbe&&i%2===1?30:20,footer=footerProbe&&i>=2?20:10;
        const sec=base.sectionProperties.replace(/<hp:pagePr\b[^>]*>/,`<hp:pagePr landscape="${footerProbe?'WIDELY':p.orientation}" width="${mm(210)}" height="${mm(297)}" gutterType="LEFT_ONLY">`)
            .replace(/<hp:margin\b[^>]*\/>/,`<hp:margin header="${mm(footerProbe?10:p.header)}" footer="${mm(footer)}" gutter="0" left="${mm(20)}" right="${mm(20)}" top="${mm(footerProbe?20:p.top)}" bottom="${mm(bottom)}"/>`);
        const furniture=`<hp:ctrl><hp:header id="${id++}" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para('HEADER '+(i+1))}</hp:subList></hp:header></hp:ctrl>`;
        let body=para(`BODY ${i+1} / ${p.orientation} / TOP ${p.top} mm / HEADER ${p.header} mm`,10,100,sec+base.columns+furniture);
        if(footerProbe){
            const running=furniture.replaceAll('hp:header','hp:footer').replace('HEADER '+(i+1),'FOOTER '+(i+1));
            body=para('Probe '+(i+1)+' row 0',10,150,sec+base.columns+furniture+running);
            for(let row=1;row<65;row++)body+=para('Probe '+(i+1)+' row '+row,10,150);
        }else if(i===0) for(const size of chars.keys()) for(const spacing of paras.keys()) {
            body+=para([1,2,3].map(n=>`S${size} L${spacing} R${n} 한글 기준선`).join('<hp:lineBreak/>'),size,spacing);
        }
        entries[`Contents/section${i}.xml`]=strToU8(base.sectionOpen+body+'</hs:sec>');
        items.push(`<opf:item id="s${i}" href="Contents/section${i}.xml" media-type="application/xml"/>`);
        spine.push(`<opf:itemref idref="s${i}" linear="yes"/>`);
    }
    entries['Contents/content.hpf']=strToU8(`<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="1.0" unique-identifier="" id=""><opf:metadata><opf:title>조판 실측</opf:title><opf:language>ko</opf:language></opf:metadata><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>${items.join('')}</opf:manifest><opf:spine><opf:itemref idref="header"/>${spine.join('')}</opf:spine></opf:package>`);
    // The minimal package opens in RHWP. Use the complete envelope that was
    // also opened and printed in Hancom 2020 for this calibration fixture.
    await init({module_or_path:await readFile(new URL(import.meta.resolve('@rhwp/core/rhwp_bg.wasm')))});
    const document=new HwpDocument(packHwpxPackage(entries));
    try {
        return document.exportHwpx();
    } finally {
        document.free();
    }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
    if(!process.argv[2]) throw new Error('새 HWPX 출력 경로를 지정하세요.');
    await writeFile(process.argv[2],await calibrationHwpx(process.argv[3]==='--footer'),{flag:'wx'});
}
