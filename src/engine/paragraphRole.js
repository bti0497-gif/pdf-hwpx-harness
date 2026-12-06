export const typographyRoles = ['body','subheading','majorHeading','chapterTitle','caption','tableCaption','tableBody',
    'runningTitle','header','footer','pageNumber'];

export function paragraphRole(text,inCell=false){
    if(inCell)return 'tableBody';
    text=String(text||'').trimStart();
    if(/^제\s*\d+\s*장(?:에서|으로|을\s|의\s|과\s|에\s)/.test(text))return 'body';
    if(/^(?:제\s*)?\d+\s*장(?:\s|[.·:：]|$)/.test(text)||/^제\s*\d+\s*장/.test(text))return 'chapterTitle';
    if(/^[<〈[(]?\s*(?:표|그림|사진)\s*\d+(?:\s*[.\-–]\s*\d+)*(?:\s*[>〉\])]\s*)?(?:에서(?:는|도)?|으로(?:는|도)?|와|과|을|를|에(?:는|도)?)(?=\s|[.,]|$)/.test(text))return 'body';
    if(/^[<〈[(]?\s*표\s*\d/.test(text))return 'tableCaption';
    if(/^[<〈[(]?\s*(?:그림|사진)\s*\d/.test(text))return 'caption';
    if(/^\d+\.\d+\s+(?:[mk]?V|m?A|[kM]?W(?:h)?|Hz|℃|%|mg\/L)(?![a-z])/i.test(text))return 'body';
    if(/^\d+\.\d+\.?\s+\S/.test(text))return 'majorHeading';
    if(/^(?:\d+(?:\.\d+){2,}\.?\s|[가-힣]\s*[.)]\s)/.test(text))return 'subheading';
    return 'body';
}

export function nativeTypographyRole(paragraph, styleName='', text=paragraph.textSlots.map(slot=>slot.text).join('')){
    const name=styleName.replace(/[\s_-]+/g,'').toLowerCase();
    if(/하시라|running(?:title|head)/.test(name))return 'runningTitle';
    if(/^(?:쪽번호|페이지번호|pagenumber)$/.test(name))return 'pageNumber';
    if(paragraph.furnitureArea)return paragraph.furnitureArea;
    if(paragraph.captionKind)return paragraph.captionKind==='tbl'?'tableCaption':'caption';
    if(paragraph.inTableCell)return 'tableBody';
    if(/^(?:장제목|제목1|heading1)$/.test(name))return 'chapterTitle';
    if(/^(?:큰제목|대제목|제목2|heading2)$/.test(name))return 'majorHeading';
    if(/^(?:중간제목|소제목|제목[3-9]|heading[3-9])$/.test(name))return 'subheading';
    if(/^(?:표제목|표캡션|tablecaption)$/.test(name))return 'tableCaption';
    if(/^(?:캡션|그림제목|그림캡션|사진제목|caption)$/.test(name))return 'caption';
    return paragraphRole(text);
}
