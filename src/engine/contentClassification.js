const quantity = /전압|전류|전력|역률|주파수|절연저항|접지저항|불평형률|왜형률|고조파|THD|온도|유량|농도|부하율|효율|BOD|COD|TOC|\bSS\b|T-[NP]/i;
const numeric = /^[+−-]?\d[\d,]*(?:\.\d+)?$/;
const numberWithUnit = /\d\s*(?:%|℃|°C|[kM]?Ω|[kM]?Wh|[kM]?W|[mk]?V|m?A|Hz|mg\s*\/\s*L|m[³3]\/일|㎎\/ℓ)(?![a-z])/i;
const reference = /법정|설계|허용|정격|기준(?:치|값|전압|범위|은|는|으로|\s|[:(]|$)/;
const observation = /실측|측정(?:값|치|한|된|결과|\s*결과)|관측|기록된|나타났|확인되|확인된/;
const result = /양호|불량|부적합|초과|미달|이상\s*없|판정되|판단되|진단\s*결과|분석\s*결과/;
const management = /주기적|정기적|관리\s*(?:방안|요령|포인트)|점검할|청소|유지관리|점검이\s*필요/;
const instruction = /(?:작업|운전|가동|점검)\s*(?:전|후)(?:에는|에)?\s.*(?:확인|점검|착용|차단)(?:한다|해야|하여야|하거나)/;
const headings = new Set(['chapterTitle','majorHeading','subheading','tableCaption','caption','header','footer','runningTitle','pageNumber']);

// Index header bands once per table. A spanning header applies only inside its column range.
export function tableEvidence(table) {
    const headers = [], rowLabels = new Map(), bands = new Map();
    let bandEnd = 1;
    for (const cell of table.cells) if (cell.row === 0) bandEnd = Math.max(bandEnd, cell.rowSpan || 1);
    for (const cell of table.cells) {
        if (!bands.has(cell.row)) bands.set(cell.row, []);
        bands.get(cell.row).push(cell);
        if (cell.row < bandEnd && cell.text?.trim()) headers.push(cell);
        if (cell.column === 0 && cell.text?.trim() && !numeric.test(cell.text.trim())) {
            for (let r = cell.row; r < cell.row + (cell.rowSpan || 1); r++) rowLabels.set(r, cell.text.trim());
        }
    }
    // A single native table can contain a facility card followed by a separate measurement matrix.
    const matrices = [...bands].filter(([row,cells]) => row >= bandEnd &&
        cells.filter(c => quantity.test(c.text) && c.text.length < 32).length >= 2 &&
        cells.every(c => !numeric.test(c.text?.trim()) && !numberWithUnit.test(c.text))).sort((a,b) => a[0]-b[0]);
    return cell => {
        const matrix = matrices.findLast(([row]) => row <= cell.row);
        const labels = (matrix?.[1] || headers).filter(h => h !== cell && h.row < cell.row && h.text?.trim() &&
            h.column < cell.column + (cell.colSpan || 1) && cell.column < h.column + (h.colSpan || 1));
        const column = labels.map(h => h.text.trim()).join(' · ');
        const row = cell.column > 0 ? rowLabels.get(cell.row) || '' : '';
        const ambiguous = labels.some((h,i) => quantity.test(h.text) && labels.slice(i+1).some(j => h.row===j.row && quantity.test(j.text)));
        return {column, row, ambiguous, isHeader:cell.row < bandEnd || matrix?.[0]===cell.row, location: `${cell.row+1}행 ${cell.column+1}열`};
    };
}

export function classifyContent(value, formatRole, cell) {
    const text = value.trim();
    if (headings.has(formatRole)) return {contentRole:'heading'};
    const axis = cell ? [cell.column, cell.row].filter(Boolean).join(' · ') : '';
    const valueWithUnit = numberWithUnit.test(text);
    const date = /(?:19|20)\d{2}\s*(?:년\s*\d{1,2}\s*월|[./-]\s*\d{1,2}(?:[./-]\s*\d{1,2})?)/.test(text);
    const standard = reference.test(text) || reference.test(axis);
    const measured = !standard || observation.test(text) || /실측|측정값|측정치/.test(cell?.column || '');
    const bareMeasurement = cell && !cell.ambiguous && numeric.test(text) && quantity.test(axis) && !/번호|순번|수량|대수/.test(cell.column);
    const raw = measured && (valueWithUnit || bareMeasurement || date);
    if (cell?.isHeader && !raw && !/^(?:양호|불량|부적합)$/.test(text)) return {contentRole:'label'};
    const evidence = cell ? [cell.location, axis].filter(Boolean).join(' · ') : date ? '원문 날짜' : '원문 수치·단위';
    const data = raw ? {dataEvidence:evidence} : {};
    if (result.test(text) || /분석하였|측정\s*결과\s*분석|(?:분석한|점검한|점검)\s*결과/.test(text)) return {contentRole:'diagnosis', ...data};
    if (raw) return {contentRole:'measurement', ...data};
    if (standard) return {contentRole:'label'};
    if ((management.test(text) || instruction.test(text)) && !observation.test(text) &&
        !/(?:하였다|했다|했으며|하였으며|되었다|되었으며)/.test(text)) return {contentRole:'management'};
    if (/개선|공사비|교체할|문제점|보완|증설/.test(text)) return {contentRole:'improvement'};
    if (cell && numeric.test(text) && !/번호|순번|수량|대수/.test(cell.column)) return {contentRole:'context',
        uncertainEvidence:cell.location + ' · 머리글에서 측정 항목을 특정할 수 없음'};
    if (cell || /^(?:전압|전류|전력|역률|온도|측정일)(?:\s*\([^)]*\))?$/.test(text)) return {contentRole:'label'};
    return {contentRole:'context'};
}
