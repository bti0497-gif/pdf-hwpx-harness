import fs from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import {
    PDFDocument, StandardFonts, rgb,
    beginText, endText, setFontAndSize, setTextMatrix, setCharacterSqueeze, showText,
} from 'pdf-lib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'examples');
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const LEFT = 62;
const RIGHT = 533;

function drawHeaderFooter(page, font, boldFont, pageNum, runningTitle, bandColor = rgb(0.22, 0.34, 0.52)) {
    // Header text + horizontal band rule
    page.drawText(runningTitle, { x: LEFT, y: PAGE_H - 46, size: 9, font, color: rgb(0.25, 0.25, 0.25) });
    page.drawRectangle({ x: LEFT, y: PAGE_H - 55, width: RIGHT - LEFT, height: 1.5, color: bandColor });
    // Footer rule + centered page number
    page.drawLine({ start: { x: LEFT, y: 54 }, end: { x: RIGHT, y: 54 }, thickness: 0.75, color: rgb(0.45, 0.45, 0.45) });
    const label = `- ${pageNum} -`;
    const lw = font.widthOfTextAtSize(label, 9);
    page.drawText(label, { x: (PAGE_W - lw) / 2, y: 38, size: 9, font: boldFont, color: rgb(0.2, 0.2, 0.2) });
}

function drawGridTable(page, font, boldFont, { topY, colWidths, rows, rowHeight = 20 }) {
    const totalW = colWidths.reduce((a, b) => a + b, 0);
    let y = PAGE_H - topY;
    for (let r = 0; r < rows.length; r++) {
        const rowTop = y;
        const rowBottom = y - rowHeight;
        if (r === 0) {
            page.drawRectangle({ x: LEFT, y: rowBottom, width: totalW, height: rowHeight, color: rgb(0.92, 0.94, 0.97) });
        }
        let x = LEFT;
        for (let c = 0; c < colWidths.length; c++) {
            const w = colWidths[c];
            page.drawRectangle({
                x, y: rowBottom, width: w, height: rowHeight,
                borderColor: rgb(0.35, 0.35, 0.35), borderWidth: 0.75,
            });
            const cellText = String(rows[r][c] ?? '');
            const f = r === 0 ? boldFont : font;
            page.drawText(cellText, { x: x + 6, y: rowBottom + 6, size: 9.5, font: f, color: rgb(0.1, 0.1, 0.1) });
            x += w;
        }
        y = rowBottom;
    }
    return PAGE_H - y;
}

function makeChartPng(title, values, accent = '#2563eb') {
    const canvas = createCanvas(420, 180);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 420, 180);
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.strokeRect(1, 1, 418, 178);
    ctx.fillStyle = '#1e293b';
    ctx.font = 'bold 13px sans-serif';
    ctx.fillText(title, 18, 24);
    // Axes
    ctx.strokeStyle = '#64748b';
    ctx.beginPath();
    ctx.moveTo(42, 42);
    ctx.lineTo(42, 148);
    ctx.lineTo(392, 148);
    ctx.stroke();
    // Curve
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    values.forEach((v, i) => {
        const px = 54 + (i / Math.max(1, values.length - 1)) * 324;
        const py = 142 - v * 90;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        ctx.fillStyle = accent;
    });
    ctx.stroke();
    values.forEach((v, i) => {
        const px = 54 + (i / Math.max(1, values.length - 1)) * 324;
        const py = 142 - v * 90;
        ctx.beginPath();
        ctx.arc(px, py, 3.5, 0, Math.PI * 2);
        ctx.fill();
    });
    return canvas.toBuffer('image/png');
}

function makeBitmapPlatePng() {
    const canvas = createCanvas(440, 140);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 440, 140);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.strokeRect(6, 6, 428, 128);
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(8, 8, 424, 34);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText('SYNTHETIC PANEL READING SUMMARY', 20, 31);
    ctx.font = '15px sans-serif';
    ctx.fillText('Active Power: 42.5 kW    Power Factor: 0.96', 20, 72);
    ctx.fillText('THD Voltage:  2.1 %      Status: Normal', 20, 106);
    return canvas.toBuffer('image/png');
}

async function buildBasicExample() {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

    // Page 1
    const p1 = pdf.addPage([PAGE_W, PAGE_H]);
    drawHeaderFooter(p1, font, bold, 1, 'Chapter 1. Synthetic System Report');
    p1.drawText('1. Technical Inspection Overview', { x: LEFT, y: PAGE_H - 96, size: 15, font: bold, color: rgb(0.08, 0.08, 0.08) });

    const lines1 = [
        'This synthetic multi-page document exercises native text extraction, structured',
        'tables, running headers and footers, figure placement, and reproduction scoring.',
        'All numeric metrics, equipment labels, and trends are purely synthetic test data.',
    ];
    lines1.forEach((line, i) => {
        p1.drawText(line, { x: LEFT, y: PAGE_H - 130 - i * 17, size: 10.5, font });
    });

    p1.drawText('<Table 1-1> Synthetic Equipment Checklist', { x: LEFT, y: PAGE_H - 205, size: 10, font: bold });
    const afterTable1 = drawGridTable(p1, font, bold, {
        topY: 215,
        colWidths: [140, 110, 110, 111],
        rows: [
            ['Unit ID', 'Rated Load', 'Measured', 'Result'],
            ['Unit-A1', '12.0 kW', '11.4 kW', 'Normal'],
            ['Unit-B2', '24.0 kW', '22.8 kW', 'Normal'],
            ['Unit-C3', '18.5 kW', '17.9 kW', 'Normal'],
        ],
    });

    const chart1 = await pdf.embedPng(makeChartPng('Synthetic Load Trend (Series A)', [0.35, 0.52, 0.68, 0.61, 0.78, 0.72, 0.85]));
    const imgTop = afterTable1 + 26;
    p1.drawImage(chart1, { x: LEFT + 45, y: PAGE_H - (imgTop + 165), width: 380, height: 165 });
    p1.drawText('<Figure 1-1> Synthetic Load Trend Profile', { x: LEFT + 135, y: PAGE_H - (imgTop + 183), size: 9.5, font: bold });

    // Page 2
    const p2 = pdf.addPage([PAGE_W, PAGE_H]);
    drawHeaderFooter(p2, font, bold, 2, 'Chapter 1. Synthetic System Report');
    p2.drawText('1.1 Verification Summary', { x: LEFT, y: PAGE_H - 96, size: 13, font: bold });
    const lines2 = [
        'Measured steady-state voltage remains within tolerance across all test buses.',
        'Transient harmonics and unbalance ratios match the reference baseline envelope.',
        'Subsequent periodic checks will track long-term trend stability cleanly.',
    ];
    lines2.forEach((line, i) => {
        p2.drawText(line, { x: LEFT, y: PAGE_H - 128 - i * 17, size: 10.5, font });
    });

    p2.drawText('<Table 1-2> Synthetic Harmonic Summary', { x: LEFT, y: PAGE_H - 205, size: 10, font: bold });
    const afterTable2 = drawGridTable(p2, font, bold, {
        topY: 215,
        colWidths: [160, 150, 161],
        rows: [
            ['Bus', 'V-THD (%)', 'Unbalance (%)'],
            ['Bus-101', '1.8', '0.9'],
            ['Bus-102', '2.2', '1.1'],
            ['Bus-103', '1.6', '0.7'],
        ],
    });

    const chart2 = await pdf.embedPng(makeChartPng('Control Stability Index', [0.80, 0.76, 0.79, 0.82, 0.84, 0.86, 0.88], '#0f766e'));
    const imgTop2 = afterTable2 + 26;
    p2.drawImage(chart2, { x: LEFT + 45, y: PAGE_H - (imgTop2 + 165), width: 380, height: 165 });
    p2.drawText('<Figure 1-2> Synthetic Control Stability Index', { x: LEFT + 130, y: PAGE_H - (imgTop2 + 183), size: 9.5, font: bold });

    await fs.writeFile(join(outDir, 'synthetic-basic.pdf'), await pdf.save());
}

async function buildTypesettingExample() {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

    for (let pageIndex = 1; pageIndex <= 2; pageIndex++) {
        const page = pdf.addPage([PAGE_W, PAGE_H]);
        drawHeaderFooter(page, font, bold, pageIndex, 'Chapter 2. Typesetting & Typography Synthetic Fixture');
        const key = page.node.newFontDictionary(font.name, font.ref);

        page.drawText(pageIndex === 1 ? '2. Layout & Tracking Parameters' : '2.1 List Continuation & Formula Band', {
            x: LEFT, y: PAGE_H - 96, size: 14, font: bold,
        });

        // Emit compressed width ratio + consistent baseline pitch lines for style-fit measurements
        const prose = pageIndex === 1 ? [
            '1) Typography alignment check line one with uniform baseline spacing across paragraphs.',
            'Line two exercises measured glyph height, horizontal squeeze ratio, and right margin.',
            'Line three provides repeated line-pitch samples for style-fit residual calculation.',
            'Line four adds sufficient body density so multi-line envelope detection stabilizes.',
        ] : [
            '1) Hanging list item lead line verifying wrapped alignment with right boundary reserve',
            '   and uniform continuation line spacing across flowing synthetic pages.',
            '2) Second synthetic item confirming table clearance and bottom body boundary fit.',
            '   Additional continuation line checking page footer clearance without overlap.',
        ];

        prose.forEach((line, idx) => {
            const y = PAGE_H - 134 - idx * 20;
            page.pushOperators(
                beginText(),
                setFontAndSize(key, 10.5),
                setCharacterSqueeze(96),
                setTextMatrix(1, 0, 0, 1, LEFT + (line.startsWith('   ') ? 14 : 0), y),
                showText(font.encodeText(line.trim())),
                endText(),
            );
        });

        // Shaded formula box on page 1
        if (pageIndex === 1) {
            const boxTop = 240;
            const boxH = 54;
            page.drawRectangle({ x: LEFT + 30, y: PAGE_H - boxTop - boxH, width: RIGHT - LEFT - 60, height: boxH, color: rgb(0.93, 0.93, 0.93) });
            page.drawLine({ start: { x: LEFT + 50, y: PAGE_H - boxTop - 10 }, end: { x: RIGHT - 50, y: PAGE_H - boxTop - 10 }, thickness: 0.8, color: rgb(0.3, 0.3, 0.3) });
            page.drawLine({ start: { x: LEFT + 50, y: PAGE_H - boxTop - boxH + 10 }, end: { x: RIGHT - 50, y: PAGE_H - boxTop - boxH + 10 }, thickness: 0.8, color: rgb(0.3, 0.3, 0.3) });
            page.drawText('Load Factor (%) = (Average Demand / Peak Demand) x 100', { x: LEFT + 95, y: PAGE_H - boxTop - 31, size: 10.5, font: bold });
        }

        const tableTop = pageIndex === 1 ? 330 : 250;
        page.drawText(`<Table 2-${pageIndex}> Synthetic Margin & Pitch Matrix`, { x: LEFT, y: PAGE_H - tableTop + 10, size: 10, font: bold });
        drawGridTable(page, font, bold, {
            topY: tableTop,
            colWidths: [130, 110, 110, 121],
            rows: [
                ['Parameter', 'Target', 'Measured', 'Status'],
                ['Font Size', '10.5 pt', '10.5 pt', 'Matched'],
                ['Pitch', '20.0 pt', '20.0 pt', 'Matched'],
                ['Width Ratio', '96 %', '96 %', 'Matched'],
                ['Right Inset', '<= 2.0 pt', '0.5 pt', 'Passed'],
            ],
        });
    }

    await fs.writeFile(join(outDir, 'synthetic-typesetting.pdf'), await pdf.save());
}

async function buildMixedFigureExample() {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

    const p1 = pdf.addPage([PAGE_W, PAGE_H]);
    drawHeaderFooter(p1, font, bold, 1, 'Chapter 3. Dual-Panel Figures & Bitmap Plate', rgb(0.15, 0.42, 0.36));
    p1.drawText('3. Multi-Panel Visualization Layout', { x: LEFT, y: PAGE_H - 96, size: 14, font: bold });
    p1.drawText('Side-by-side synthetic chart plates preserve figure captions and panel alignment.', { x: LEFT, y: PAGE_H - 126, size: 10.5, font });

    const leftChart = await pdf.embedPng(makeChartPng('Panel A: Phase L1 Voltage', [0.60, 0.62, 0.61, 0.63, 0.62, 0.60], '#2563eb'));
    const rightChart = await pdf.embedPng(makeChartPng('Panel B: Phase L2 Voltage', [0.58, 0.59, 0.61, 0.60, 0.59, 0.61], '#dc2626'));
    p1.drawImage(leftChart, { x: LEFT, y: PAGE_H - 310, width: 225, height: 140 });
    p1.drawImage(rightChart, { x: LEFT + 246, y: PAGE_H - 310, width: 225, height: 140 });
    p1.drawText('<Figure 3-1> Dual Phase Profile Panels', { x: LEFT + 145, y: PAGE_H - 332, size: 9.5, font: bold });

    p1.drawText('<Table 3-1> Panel Telemetry', { x: LEFT, y: PAGE_H - 372, size: 10, font: bold });
    drawGridTable(p1, font, bold, {
        topY: 382,
        colWidths: [150, 160, 161],
        rows: [
            ['Channel', 'Mean Value', 'Peak Value'],
            ['Phase L1', '220.4 V', '223.1 V'],
            ['Phase L2', '219.8 V', '222.6 V'],
            ['Phase L3', '220.1 V', '222.9 V'],
        ],
    });

    const p2 = pdf.addPage([PAGE_W, PAGE_H]);
    drawHeaderFooter(p2, font, bold, 2, 'Chapter 3. Dual-Panel Figures & Bitmap Plate', rgb(0.15, 0.42, 0.36));
    p2.drawText('3.1 Rasterized Plate & Optical Verification', { x: LEFT, y: PAGE_H - 96, size: 13, font: bold });
    p2.drawText('The synthetic bitmap block below allows picture hash and optional OCR checks.', { x: LEFT, y: PAGE_H - 126, size: 10.5, font });
    const plate = await pdf.embedPng(makeBitmapPlatePng());
    p2.drawImage(plate, { x: LEFT + 25, y: PAGE_H - 295, width: 420, height: 135 });
    p2.drawText('<Figure 3-2> Synthetic Telemetry Summary Plate', { x: LEFT + 120, y: PAGE_H - 318, size: 9.5, font: bold });

    await fs.writeFile(join(outDir, 'synthetic-mixed-figure.pdf'), await pdf.save());
}

await fs.mkdir(outDir, { recursive: true });
await buildBasicExample();
await buildTypesettingExample();
await buildMixedFigureExample();
console.log('Generated 3 synthetic PDF examples in', outDir);
