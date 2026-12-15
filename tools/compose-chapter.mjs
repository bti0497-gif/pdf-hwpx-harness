import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas';
import { newChapterPlan } from '../src/engine/chapterModel.js';
import { resolveChapterSkill } from '../src/engine/chapterSkills.js';
import { writeChapterStages } from '../src/engine/chapterStages.js';
import { pdfAuthoringPlan, writePdfHwpx } from '../src/engine/chapterHwpxWriter.js';
import { renderChapter } from '../src/worker/node-chapter-render.mjs';

const [input, out, extra] = process.argv.slice(2);
const type = extname(input ?? '').toLowerCase();
if (!out || extra || !['.pdf', '.json'].includes(type))
    throw new Error('Usage: node tools/compose-chapter.mjs <input.pdf|chapter.json> <new output directory>');

Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
const projectId = 'project:chapter';
const options = {};
let plan;
if (type === '.pdf') {
    const { analyzePdfReport } = await import('../src/engine/pdfAnalysis.js');
    const { extractNodePdfPictures } = await import('../src/worker/node-pictures.mjs');
    const bytes = new Uint8Array(await readFile(input));
    const analysis = await analyzePdfReport(bytes, basename(input), projectId);
    const pages = analysis.pages.map(page => page.number);
    plan = pdfAuthoringPlan(analysis, { pages, harnessVersion: 1 }, projectId, 'reference');
    options.pictures = await extractNodePdfPictures(bytes, analysis, pages);
} else {
    const { items, fields = {} } = JSON.parse(await readFile(input, 'utf8'));
    if (!Array.isArray(items) || new Set(items.map(item => item.id)).size !== items.length)
        throw new Error('Supply an items array with unique IDs.');
    plan = await newChapterPlan({ projectId, items, skill: resolveChapterSkill({ fields }) });
}
const result = await writeChapterStages(plan, options, { write: writePdfHwpx, render: renderChapter });
const review = result.review.chapterReview;
await mkdir(dirname(out), { recursive: true });
await mkdir(out);
await writeFile(join(out, 'chapter.hwpx'), result.bytes, { flag: 'wx' });
await writeFile(join(out, 'review.json'), JSON.stringify(review, null, 2) + '\n', { flag: 'wx' });
console.log(`Stages: ${review.stages.length}, review hints: ${review.hints.length}. See ${out}`);
