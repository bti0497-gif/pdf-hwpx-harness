// Infer running text that lies outside the ordinary header/footer bands.
// A potential match must be an isolated outermost line on three nearby pages.
export function repeatedEdgeText(pages) {
    const matches = new Map();
    const evidence = new Map();
    for (const page of pages) {
        const lines = page.lines.filter(line => line.text?.trim()).sort((a,b) => a.bbox[1]-b.bbox[1]);
        if (lines.length < 2) continue;
        for (const kind of ['header','footer']) {
            const top = kind === 'header';
            const line = top ? lines[0] : lines.at(-1);
            const adjacent = top ? lines[1] : lines.at(-2);
            const [left,y,right,bottom] = line.bbox;
            const edge = top ? y : page.heightPt-bottom;
            const gap = top ? adjacent.bbox[1]-bottom : y-adjacent.bbox[3];
            const text = line.text.trim().normalize('NFKC').replace(/\s+/g,' ');
            if (edge < 0 || edge > Math.min(100,page.heightPt*.14) || gap < line.size ||
                line.size > 14 || line.size > adjacent.size*1.15 || text.length > 100 ||
                /^(?:제?\s*\d+\s*장|\d+[.)]|[<〈\[]?\s*(?:그림|표)\s*\d)/.test(text) ||
                (page.tables||[]).some(({bbox}) => left<bbox[2] && right>bbox[0] && y<bbox[3] && bottom>bbox[1])) continue;
            const signature = text.replace(/\d+/g, n => Number(n)===page.number ? '#' : n);
            if (!/[\p{L}]/u.test(signature)) continue;
            const key = [kind,signature,line.fonts?.join('|')||''].join('\n');
            const rows = matches.get(key) || [];
            rows.push({page:page.number,kind,line,left,right:page.widthPt-right,edge});
            matches.set(key,rows);
        }
    }
    for (const rows of matches.values()) {
        for (const row of rows) {
            const nearby = rows.filter(other =>
                Math.abs(other.page-row.page)<=4 && Math.abs(other.edge-row.edge)<=30 &&
                Math.abs(other.line.size-row.line.size)<=0.5 &&
                (Math.abs(other.left-row.left)<=3 || Math.abs(other.right-row.right)<=3));
            if (nearby.length < 3) continue;
            const entries = evidence.get(row.page) || [];
            entries.push({kind:row.kind,text:row.line.text,bbox:row.line.bbox,origin:'inferred',
                method:'repeated-isolated-edge-text',pages:nearby.map(other=>other.page)});
            evidence.set(row.page,entries);
        }
    }
    return evidence;
}
