const midpoint = box => (box[0] + box[2]) / 2;
const areaIntersects = (a, b) =>
    Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 1 &&
    Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 1;

// A regular group of original figures with one centred title above each one.
// Leave irregular illustrations, diagram labels and ambiguous matches in place.
export function groupPdfFigureGrid(entries, page) {
    const figures = entries.filter(block => block.kind === 'picture');
    if (figures.length < 3 || figures.length > 48 ||
        figures.some(block => block.images.length !== 1 || block.images[0].kind !== 'figure' ||
            block.images[0].bbox[2] - block.images[0].bbox[0] < 48 ||
            block.images[0].bbox[3] - block.images[0].bbox[1] < 48)) return entries;

    const rows = [];
    const ordered = figures.map(block => ({block, image: block.images[0]}))
        .sort((a, b) => a.image.bbox[1] - b.image.bbox[1]);
    for (const figure of ordered) {
        const row = rows.at(-1);
        if (row && figure.image.bbox[1] - row[0].image.bbox[1] <= 3) row.push(figure);
        else rows.push([figure]);
    }
    const columns = rows[0].length;
    if (rows.length < 2 || columns < 2 || columns > 4 ||
        rows.slice(0, -1).some(row => row.length !== columns) || rows.at(-1).length > columns) return entries;

    const centres = rows[0].map(figure => midpoint(figure.image.bbox)).sort((a, b) => a - b);
    const edges = [centres[0] - (centres[1] - centres[0]) / 2,
        ...centres.slice(1).map((centre, column) => (centres[column] + centre) / 2),
        centres.at(-1) + (centres.at(-1) - centres.at(-2)) / 2];
    if (edges[0] < 12 || edges.at(-1) > page.widthPt - 12 ||
        edges.some((edge, index) => index > 0 && edge - edges[index - 1] < 64)) return entries;

    const consumed = new Set(figures), pairedRows = [];
    for (const row of rows) {
        const cells = new Map();
        for (const {image} of row) {
            const box = image.bbox;
            const column = centres.findIndex(centre => Math.abs(centre - midpoint(box)) <= 8);
            if (column < 0 || cells.has(column) || box[0] < edges[column] + 2 || box[2] > edges[column + 1] - 2) return entries;
            const labels = entries.filter(entry => {
                if (entry.kind !== 'paragraph' || entry.vertical || entry.pairedParagraph || !entry.text ||
                    entry.text.length > 100 || !Number.isInteger(entry.source?.line)) return false;
                const label = entry.source.bbox, gap = box[1] - label[3];
                return gap >= 2 && gap <= 22 && Math.abs(midpoint(label) - midpoint(box)) <= 10 &&
                    label[0] >= edges[column] + 2 && label[2] <= edges[column + 1] - 2;
            });
            if (labels.length !== 1 || consumed.has(labels[0])) return entries;
            cells.set(column, {image, label: labels[0]});
            consumed.add(labels[0]);
        }
        const titles = [...cells.values()].map(cell => cell.label.source.bbox[1]);
        if (Math.max(...titles) - Math.min(...titles) > 3) return entries;
        pairedRows.push({cells, top: Math.min(...titles), bottom: Math.max(...row.map(({image}) => image.bbox[3]))});
    }
    const rowPitch = pairedRows[1].top - pairedRows[0].top;
    if (pairedRows.slice(1).some((row, index) => row.top - pairedRows[index].bottom < 5 ||
        Math.abs(row.top - pairedRows[index].top - rowPitch) > rowPitch * .15)) return entries;

    const bbox = [edges[0], pairedRows[0].top, edges.at(-1), pairedRows.at(-1).bottom + 3];
    if (bbox[3] > page.heightPt - 38 ||
        entries.some(entry => !consumed.has(entry) && entry.source?.bbox && areaIntersects(entry.source.bbox, bbox)) ||
        [...(page.decorationFills || []), ...(page.vectorPaths || [])].some(shape => areaIntersects(shape.bbox, bbox)) ||
        (page.decorationLines || []).some(line => line.axis === 'h'
            ? line.at > bbox[1] && line.at < bbox[3] && line.start < bbox[2] && line.end > bbox[0]
            : line.at > bbox[0] && line.at < bbox[2] && line.start < bbox[3] && line.end > bbox[1])) return entries;

    const columnWidths = centres.map((_, column) => edges[column + 1] - edges[column]);
    const bandSizes = pairedRows.map(({cells, top}, index) => {
        const titleHeight = Math.min(...[...cells.values()].map(({image}) => image.bbox[1] - top));
        const end = (pairedRows[index + 1]?.top ?? bbox[3]) - 4;
        return {titleHeight, pictureHeight: end - top - titleHeight, end};
    });
    // Separate two-row tables let a row of titles and its pictures move as a unit.
    // Use the same fitting box throughout the group, with room around every picture.
    const pictureFrame = {width: Math.min(...columnWidths) * .64, height: Math.min(...bandSizes.map(size => size.pictureHeight)) - 12};
    if (pictureFrame.height < 32) return entries;
    const bands = pairedRows.map(({cells, top}, index) => {
        const {titleHeight, pictureHeight, end} = bandSizes[index];
        const bounds = [bbox[0], top, bbox[2], end];
        const tableCells = [0, 1].flatMap(row => centres.map((_, column) => {
            const pair = cells.get(column);
            return {row, column, rowSpan: 1, colSpan: 1, text: row === 0 ? pair?.label.text || '' : '',
                label: row === 0 ? pair?.label : undefined, image: row === 1 ? pair?.image : undefined};
        }));
        return {
            kind: 'table', y: top,
            table: {figureGrid: true, bbox: bounds, rows: 2, columns, cells: tableCells, columnWidths,
                rowHeights: [titleHeight, pictureHeight], pictureFrame},
            source: {page: page.number, bbox: bounds, figures: [...cells.entries()].sort(([a],[b]) => a-b)
                .map(([column,{image,label}]) => ({column, titleRow: 0, imageRow: 1, imageId: image.id, titleLine: label.source.line}))}
        };
    });
    return [...entries.filter(entry => !consumed.has(entry)), ...bands];
}
