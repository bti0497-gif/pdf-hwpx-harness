import {paragraphRole} from '../paragraphRole.js';

const names={bodyMajor:'큰 제목 본문',bodySubheading:'소제목 본문',analysis:'분석 결과',boilerplate:'공통 설명',body:'보고서 본문',chapterTitle:'장 제목',majorHeading:'큰 제목',subheading:'소제목',
    tableCaption:'표 제목',caption:'그림 캡션',tableBody:'표 본문',
    runningTitle:'하시라',header:'보고서 머리말',footer:'보고서 꼬리말',pageNumber:'쪽 번호'};

export function documentRoleStyles(header) {
    const start=Math.max(...Array.from(header.matchAll(/<hh:style\b[^>]*\bid="(\d+)"/g),m=>Number(m[1])))+1;
    const styles=new Map();
    const evidence=[];
    function bind(role,text,para,char,source) {
        // Empty cells, field-only footers and object anchor paragraphs retain their role.
        role=role||paragraphRole(text);
        if(!styles.has(role))styles.set(role,{id:start+styles.size,samples:new Map()});
        const style=styles.get(role);
        const key=para+':'+char;
        const weight=source?.styleException||source?.protected?0:text?.trim()?1:0;
        style.samples.set(key,(style.samples.get(key)||0)+weight);
        if(source)evidence.push({role,styleId:style.id,sourcePage:source.page,line:source.line,bbox:source.bbox,
            tableId:source.tableId,cellId:source.cellId,observation:source.roleEvidence,
            reason:source.roleEvidence?.reason ?? (role==='body'?'ordinary-text':role==='header'||role==='footer'?'running-text-region':'label-or-container')});
        return style.id;
    }
    function apply(xml) {
        const definitions=[];
        for(const [role,style] of styles){
            const [key]=[...style.samples].sort((a,b)=>b[1]-a[1])[0];
            const [para,char]=key.split(':');
            const nextRole=({majorHeading:'bodyMajor',subheading:'bodySubheading',chapterTitle:'body'})[role]??role;
            const next=styles.get(nextRole)??styles.get('body')??style;
            definitions.push(`<hh:style id="${style.id}" type="PARA" name="${names[role]}" engName="Report ${role}" paraPrIDRef="${para}" charPrIDRef="${char}" nextStyleIDRef="${styles.has('bodyMajor')||styles.has('bodySubheading')?next.id:styles.get('body')?.id??style.id}" langID="1042" lockForm="0"/>`);
        }
        return xml.replace(/(<hh:styles itemCnt=")(\d+)/,(_,prefix,n)=>prefix+(Number(n)+styles.size))
            .replace('</hh:styles>',definitions.join('')+'</hh:styles>');
    }
    return {bind,apply,evidence};
}
