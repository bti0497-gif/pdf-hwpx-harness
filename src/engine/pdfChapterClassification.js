import {pdfFurnitureRegion} from './pdfRestoration.js';

const compact = text => text.normalize('NFKC').replace(/\s+/g, '');
const chapterHeading = /^(?:제\s*)?([1-9]\d{0,2})\s*장\s*[.:·]?\s*(.+)$/;
const contentsHeading = /^(?:(?:표|그림|사진)?목차|차례)$/;
const leader = /[.·…]{4,}/;
const chapterTitle = text => {
    const match = chapterHeading.exec(text.normalize('NFKC').trim());
    if (!match || match[2].length > 120 || !/\p{L}/u.test(match[2]) || leader.test(match[2])) return null;
    return {number: Number(match[1]), name: match[2]};
};

function discipline(text) {
    const value = compact(text);
    if (/전기|계측제어|전력/.test(value)) return 'electrical';
    if (/기계|회전기기/.test(value)) return 'mechanical';
    if (/공정|수질|처리공법|운영관리/.test(value)) return 'process';
    if (/개요|총괄|종합|일반현황|시설현황|결론|개선계획|부록/.test(value)) return 'common';
    return 'unknown';
}

function pageEvidence(page) {
    const isBody = item => !pdfFurnitureRegion(item.bbox, page, item.text);
    const bodyLines = page.lines.filter(isBody);
    const contents = bodyLines.slice(0, 4).some(line => contentsHeading.test(compact(line.text))) ||
        bodyLines.filter(line => leader.test(compact(line.text))).length >= 3;
    if (contents) return {contents, bodyLines};

    // The leading body lines can repeat the chapter heading after a physical divider.
    const heading = bodyLines.slice(0, 4).map(line => ({line, title: chapterTitle(line.text)}))
        .find(({line, title}) => title && (bodyLines.length === 1 || line.bbox[1] < page.heightPt * .35) &&
            !page.tables.some(({bbox}) => line.bbox[0] >= bbox[0] && line.bbox[2] <= bbox[2] &&
                line.bbox[1] >= bbox[1] && line.bbox[3] <= bbox[3]));
    const divider = heading && bodyLines.every(line => compact(line.text) === compact(heading.line.text)) &&
        !page.tables.some(isBody) && !page.images.some(isBody);
    const strong = heading && (divider || heading.line.size >= 15 ||
        bodyLines.some(line => line !== heading.line && new RegExp(`^${heading.title.number}\\.\\d`).test(line.text)));
    return {heading, divider, strong};
}

function tocTitles(evidence) {
    const titles = new Map();
    for (const {contents, bodyLines} of evidence) {
        if (!contents) continue;
        for (const {text} of bodyLines) {
            const title = chapterTitle(text.split(leader, 1)[0]);
            if (!title) continue;
            const key = `${title.number}:${compact(title.name)}`;
            if (!titles.has(key)) titles.set(key, title.name);
        }
    }
    return titles;
}

export function classifyPdfPages(pages, previous = {}) {
    const evidence = pages.map(pageEvidence);
    const toc = tocTitles(evidence);
    let chapter = previous.chapter || '', activeNumber = chapterTitle(chapter)?.number || 0;
    let activeDiscipline = previous.discipline || 'unknown';
    return pages.map((page, index) => {
        const {contents, heading, divider, strong} = evidence[index];
        const title = heading?.title;
        const key = title && `${title.number}:${compact(title.name)}`;
        const matchedToc = key && toc.get(key);
        const startsChapter = title && title.number > activeNumber && (strong || matchedToc);
        if (startsChapter) {
            activeNumber = title.number;
            let name = matchedToc || title.name;
            // A letter-spaced divider can be corroborated by the first body heading.
            if (/^(?:[가-힣]\s+){2,}[가-힣]$/.test(name)) {
                const bodyHeading = evidence.slice(index + 1, index + 4).map(item => item.heading?.title)
                    .find(item => item?.number === activeNumber && compact(item.name) === compact(name));
                if (bodyHeading) name = bodyHeading.name;
            }
            chapter = `제${activeNumber}장 ${name}`;
            activeDiscipline = discipline(name);
        }
        const {lines} = page;
        const kind = contents ? 'contents' : startsChapter && divider ? 'divider' : lines.length ? 'body'
            : page.images.length || page.drawings > 2 ? 'scan' : 'blank';
        const field = contents ? 'common' : activeDiscipline;
        const headings = lines.filter(l => /^(?:제\s*\d+\s*장|\d+(?:\.\d+){1,4}\.?\s|[가-힣]\s*\.)/.test(l.text) &&
            l.text.length < 160 && !/^[-–]?\s*\d+\s*[-–]?$/.test(l.text));
        const classificationReason = contents ? '차례 페이지'
            : startsChapter ? `장 제목${matchedToc ? ' · 목차 일치' : ''}: ${chapter}`
            : title && title.number === activeNumber ? `본문의 반복 장 제목: ${chapter}`
            : chapter ? `앞 장 제목에서 이어짐: ${chapter}` : '장 제목 근거를 찾지 못했습니다.';
        return {...page, discipline: field, chapter, kind, headings, classificationReason, warnings: [...page.warnings,
            ...(kind === 'scan' ? ['텍스트가 없는 이미지 쪽입니다. OCR 또는 수동 전사가 필요합니다.'] : []),
            ...(field === 'unknown' ? ['분야를 확인해 지정하세요.'] : [])]};
    });
}
