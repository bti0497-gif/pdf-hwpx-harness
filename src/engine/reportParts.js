export const PDF_WHOLE_PART_ID = 'pdf:whole';

export function pdfWholePart(pdf) {
    return { id: PDF_WHOLE_PART_ID, chapterId: '', kind: 'whole', title: 'PDF 전체', discipline: '',
        pages: pdf.pages.map(page => page.number) };
}

// Use the analyzed page ownership. A selected chapter part cannot widen it.
export function pdfReportParts(chapters, pageTypes) {
    const byId = new Map(chapters.map(chapter => [chapter.id, chapter]));
    const parts = [];
    for (const page of pageTypes) {
        const chapter = byId.get(page.chapterId);
        if (!chapter) continue;
        const kind = ['contents', 'divider', 'blank'].includes(page.kind) ? page.kind
            : chapter.number == null ? (page.page === 1 ? 'cover' : 'front') : 'body';
        const last = parts.at(-1);
        if (last?.kind === kind && last.chapterId === chapter.id &&
            last.pages.length < 300 && last.pages.at(-1) === page.page - 1) {
            last.pages.push(page.page);
            continue;
        }
        const title = ({
            cover: '표지 후보', front: '앞부분 · 속표지 확인', contents: '목차',
            divider: chapter.title + ' · 장 표지', blank: '빈 쪽', body: chapter.title + ' · 본문',
        })[kind];
        parts.push({ id: `part:${page.page}`, chapterId: chapter.id, kind, title,
            discipline: ['cover', 'front', 'contents', 'blank'].includes(kind) ? 'common' : chapter.discipline, pages: [page.page] });
    }
    return parts;
}
