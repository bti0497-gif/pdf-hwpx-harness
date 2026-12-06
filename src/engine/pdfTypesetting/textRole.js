import {paragraphRole} from '../paragraphRole.js';
import {pdfFontFamily,sourceWeight} from '../pdfFonts.js';

export function printedTextRoles(lines) {
    const sizes=lines.filter(l=>l.text?.trim()&&Number.isFinite(l.size)).map(l=>l.size).sort((a,b)=>a-b);
    const median=sizes[Math.floor(sizes.length/2)];
    return line=>{
        const numbered=paragraphRole(line.text);
        const bold=line.bold??(Boolean(line.runs?.some(r=>r.style?.fontInfo?.weight?.bold||/bold|heavy|black/i.test(r.style?.font||'')))||Boolean(line.fonts?.some(f=>/bold|heavy|black/i.test(f)||sourceWeight(pdfFontFamily(f)).bold)));
        const prominent=sizes.length>=4 && bold && line.size>=median*1.3 &&
            line.text.length<=70 && !/[.!?。]$/.test(line.text.trim()) && !line.vertical;
        return {role:numbered!=='body'?numbered:prominent?'majorHeading':'body',
            reason:numbered!=='body'?'numbered-heading-or-caption':prominent?'larger-bold-line':'ordinary-text',
            sizePt:line.size,medianSizePt:median,bold};
    };
}
