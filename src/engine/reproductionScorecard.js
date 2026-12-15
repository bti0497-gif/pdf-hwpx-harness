import {engineHash} from './engineContract.js';
import {compact, indexCandidate} from './harnessNative.js';

const schema = 'hwpx-harness-reproduction-scorecard/1';
const sum = values => values.reduce((total, value) => total + value, 0);
const occurrences = counts => sum(Object.values(counts ?? {}));
const round = number => Number(number.toFixed(6));
const ratio = (good, total) => total ? Math.max(0, Math.min(1, good / total)) : 1;
const location = address => address.section + ':' + address.offset;
const textKinds = new Set(['paragraph', 'heading', 'toc']);
const fontKey = font => font.normalize('NFC').toLowerCase().replace(/^[a-z]{6}\+|[\s_-]+/gu, '');
const flags = {reportReady: false, supervisorAccepted: false};

function textMetric(pages, name) {
    if (!pages) return null;
    const perPage = pages.map(page => ({page: page.page, expected: occurrences(page[name].source),
        missing: occurrences(page[name].missing), extra: occurrences(page[name].extra)}));
    const expected = sum(perPage.map(page => page.expected));
    const missing = sum(perPage.map(page => page.missing));
    const extra = sum(perPage.map(page => page.extra));
    return {expected, missing, extra, perPage, quality: ratio(expected - missing, expected + extra)};
}

function structureMetric(counts, kinds) {
    const byKind = Object.fromEntries(kinds.map(kind => [kind, counts[kind] ?? {}]));
    const totals = Object.fromEntries(['expected', 'linked', 'missing', 'duplicate', 'uneditable', 'unconfirmed', 'unexpected']
        .map(key => [key, sum(Object.values(byKind).map(kind => kind[key] ?? 0))]));
    return {...totals, byKind, quality: ratio(totals.linked, totals.expected + totals.unexpected)};
}

function layoutMetrics(visual, sourcePages) {
    if (!visual?.layoutEvidence) return {pagination: null, position: null};
    const {pageCount, correspondence, positionErrors} = visual.layoutEvidence;
    const groups = Map.groupBy(correspondence, item => item.sourcePage);
    const pairs = sourcePages.map((sourcePage, index) => {
        const votes = (groups.get(sourcePage) ?? []).sort((a, b) => b.anchors - a.anchors || a.page - b.page);
        const page = votes.length === 1 || votes[0]?.anchors > votes[1]?.anchors ? votes[0].page : null;
        return {sourcePage, expectedPage: index + 1, page, votes};
    });
    const exact = pairs.filter(pair => pair.page === pair.expectedPage).length;
    const mapped = pairs.filter(pair => pair.page !== null).length;
    const matchingPages = new Set(pairs.filter(pair => pair.page === pair.expectedPage).map(pair => pair.sourcePage));
    const errors = positionErrors.filter(p => matchingPages.has(p.sourcePage) && p.page === sourcePages.indexOf(p.sourcePage) + 1)
        .map(p => Math.hypot(p.dx, p.dy)).sort((a, b) => a - b);
    const meanPt = errors.length ? round(sum(errors) / errors.length) : null;
    return {
        pagination: {renderer: visual.renderer, expected: sourcePages.length, pageCount, exact, mapped, pairs,
            quality: .5 * ratio(Math.min(pageCount, sourcePages.length), Math.max(pageCount, sourcePages.length)) +
                .5 * ratio(exact, sourcePages.length)},
        position: errors.length ? {renderer: visual.renderer, samples: errors.length, meanPt,
            p95Pt: round(errors[Math.ceil(errors.length * .95) - 1]), quality: 1 / (1 + meanPt / 12)} : null
    };
}

function typographyMetric(inventory, links, native, eligible, matches) {
    const addresses = new Map(links.map(link => [link.id, native.get(location(link.address))]));
    const observed = inventory.items.filter(eligible);
    const results = observed.map(item => matches(item.facts, addresses.get(item.itemId)));
    const measured = results.filter(result => result !== undefined).length;
    const matched = results.filter(Boolean).length;
    return {expected: observed.length, measured, matched, quality: observed.length ? ratio(matched, observed.length) : null};
}

function lcs(left, right) {
    const positions = Map.groupBy(right.map((value, index) => ({value, index})), item => item.value);
    const ends = [];
    for (const value of left) {
        for (const {index} of (positions.get(value) ?? []).toReversed()) {
            let lo = 0, hi = ends.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (ends[mid] < index) lo = mid + 1;
                else hi = mid;
            }
            ends[lo] = index;
        }
    }
    return ends.length;
}

function structureSequence(items) {
    const cells = Map.groupBy(items.filter(item => item.kind === 'cell'), item => item.parent);
    return items.filter(item => item.kind === 'table').map(item => JSON.stringify([item.rows, item.columns,
        (cells.get(item.key) ?? []).map(cell => [cell.row, cell.column, cell.rowSpan, cell.colSpan])
            .sort((a, b) => a[0] - b[0] || a[1] - b[1])]));
}

async function truthMetrics(truth, candidate) {
    if (!truth?.bytes) return null;
    const reference = await indexCandidate(truth.bytes);
    if (!truth.sections?.length)
        return {sha256: reference.candidateSha256, status: 'scope-unavailable'};
    const sections = new Set(truth.sections);
    const all = reference.items.map(item => item.address.section);
    if ([...sections].some(section => !all.includes(section))) throw Error('Unknown reference HWPX section');
    const expected = reference.items.filter(item => sections.has(item.address.section));
    const paragraphs = items => items.filter(item => textKinds.has(item.kind) && !item.area).map(item => compact(item.text)).filter(Boolean);
    function aligned(expected, draft) {
        const matched = lcs(expected, draft);
        return {expected: expected.length, actual: draft.length, matched, agreement: round(ratio(matched, Math.max(expected.length, draft.length)))};
    }
    const pictures = items => items.filter(item => item.kind === 'picture' && !item.area).length;
    return {sha256: reference.candidateSha256, status: 'measured', sections: [...sections],
        paragraphs: aligned(paragraphs(expected), paragraphs(candidate.items)),
        tables: aligned(structureSequence(expected), structureSequence(candidate.items)),
        pictures: {expected: pictures(expected), actual: pictures(candidate.items)}};
}

const legacyWeights = {
    characters: 20, tokens: 15, table: 12, cell: 8, pictures: 12, captions: 5, furniture: 5, overlaps: 10,
    pagination: 4, position: 3, font: 2, weight: 2, rasterRecovery: 2, editable: 0, hancom: 0, pictureHashes: 0
};

export async function scoreReproduction({pdfBytes, pages, draftBytes, inventory, harness, truth, hancom, preservation, natural=false}) {
    const weights=natural?{...legacyWeights,pagination:0,position:0}:legacyWeights;
    const sourceSha256 = await engineHash(pdfBytes);
    const index = await indexCandidate(draftBytes);
    const draftSha256 = index.candidateSha256;
    if (!Array.isArray(pages) || !pages.length || pages.some((page, i) => !Number.isSafeInteger(page) || page < 1 || (i && page <= pages[i - 1])) ||
        inventory?.sourceFormat !== 'pdf' || inventory.scope !== 'pdf-pages/' + pages.join(',') ||
        index.source.source?.sha256 !== sourceSha256 || inventory.sourceSha256 !== sourceSha256 || harness?.sourceSha256 !== sourceSha256 ||
        inventory.draftSha256 !== draftSha256 || harness.candidateSha256 !== draftSha256)
        throw Error('Scorecard evidence does not match the PDF, range and reopened draft');
    for (const check of [hancom, preservation]) {
        if (check && (check.draftSha256 !== draftSha256 || !['passed', 'failed'].includes(check.status)))
            throw Error('External check does not match the exact draft');
    }
    const direct = harness.independent?.pages;
    if (direct && (direct.length !== pages.length || direct.some((page, i) => page.page !== pages[i])))
        throw Error('Independent audit page range differs');
    const partition = harness.regionText?.pages;
    if (partition && (partition.length !== pages.length || partition.some((page, i) => page.page !== pages[i])))
        throw Error('Region text audit page range differs');
    const raster = partition?.flatMap(page => page.regions);
    const rasterRecovery = raster?.length ? {
        expected: raster.length,
        read: raster.filter(row => row.references.length).length,
        matched: raster.filter(row => row.quality === 1).length,
        charactersMatched: sum(raster.map(row => row.matched - (row.numbers?.matched ?? 0))),
        numericTokensForReview: sum(raster.map(row => Math.max(row.numbers?.expected.length ?? 0, row.numbers?.actual.length ?? 0))),
        corroboratedNumericTokens: sum(raster.map(row => row.numbers?.matched ?? 0)),
        quality: sum(raster.map(row => row.quality)) / raster.length
    } : null;
    const native = new Map(index.items.map(item => [location(item.address), item]));
    const visual = harness.visual?.find(report => report.renderer === 'RHWP 0.8.7');
    const preliminary=visual?.provisionalBaseline;
    // Independent numeric OCR corroboration can improve the raster score.
    // Use its ceiling when rejecting a page-mismatched baseline with deferred ink.
    if(preliminary&&rasterRecovery)rasterRecovery.quality=1;
    const objectOverlaps = visual?.findings?.filter(item => item.kind === 'overlap').length;
    const lines = harness.lineLayout?.count;
    const visible = inventory.items.filter(item => item.kind === 'textRegion' || item.facts.imageKind === 'text-raster');
    const rasterIssues = new Set(harness.issues.filter(issue => issue.code === 'rasterTextNotEditable' ||
        issue.code === 'rasterRecognitionReview' || issue.code === 'ocrTextBindingReview').map(issue => issue.id));
    const textLinks = new Set(harness.links.filter(link => link.status === 'linked').map(link => link.id));
    const editable = visible.filter(item => !rasterIssues.has(item.itemId) && textLinks.has(item.itemId)).length;
    const metrics = {
        characters: textMetric(partition ?? direct, 'characters'), tokens: textMetric(partition ?? direct, 'tokens'),
        rasterRecovery,
        pictureHashes: textMetric(direct, 'hashes'),
        table: structureMetric(harness.counts, ['table']), cell: structureMetric(harness.counts, ['cell']),
        pictures: structureMetric(harness.counts, ['picture', 'graph']), captions: structureMetric(harness.counts, ['caption']),
        furniture: structureMetric(harness.counts, ['header', 'footer', 'pageNumber']),
        overlaps: {lines: lines ?? null, objects: objectOverlaps ?? null, quality: lines == null ? null : 1 / (1 + (lines + (objectOverlaps ?? 0)) / pages.length)},
        ...layoutMetrics(visual, pages),
        font: typographyMetric(inventory, harness.links, native, item => !!item.facts.sourceFontFamily,
            (facts, target) => target?.fontFamily ? fontKey(facts.sourceFontFamily) === fontKey(target.fontFamily) : undefined),
        weight: typographyMetric(inventory, harness.links, native, item => typeof item.facts.sourceWeight?.bold === 'boolean',
            (facts, target) => typeof target?.characterBold === 'boolean' ? facts.sourceWeight.bold === target.characterBold : undefined),
        editable: {expected: visible.length, editable, uneditable: visible.length - editable, quality: ratio(editable, visible.length)},
        hancom: hancom ?? null
    };
    const scored = Object.entries(metrics).filter(([key, metric]) => weights[key] && metric?.quality != null);
    const measuredWeight = sum(scored.map(([key]) => weights[key]));
    const total = round(100 * sum(scored.map(([key, metric]) => weights[key] * metric.quality)) / measuredWeight);
    const critical = {
        missingCharacters: metrics.characters?.missing ?? null, missingTokens: metrics.tokens?.missing ?? null,
        missingTables: metrics.table.missing, missingCells: metrics.cell.missing,
        missingPictures: metrics.pictures.byKind.picture.missing ?? 0, missingGraphs: metrics.pictures.byKind.graph.missing ?? 0,
        lineOverlaps: lines ?? null, objectOverlaps: objectOverlaps ?? null
    };
    // Candidate SHA has been recomputed from the saved package. Optional separate
    // save/round-trip evidence can fail the gate even when that SHA matches.
    return {schema, sourceSha256, draftSha256, pages, metrics, weights, total, measuredWeight, critical,
        ...(preliminary?{provisionalBaseline:preliminary}:{}),
        pictureAudit: Array.isArray(harness.independent?.picturePlacements) ? 'pdf-placement/1' : 'raw/1',
        textAudit: partition ? 'region-text/1' : 'raw/1',
        preservation: preservation ?? {status: 'reopened', draftSha256},
        truth: await truthMetrics(truth, index), ...flags};
}

export function compare(previous, next) {
    const weights=next.weights?.pagination===0?{...legacyWeights,pagination:0,position:0}:legacyWeights;
    const reasons = [];
    const refuse = reason => ({verdict: 'worse', reasons: [reason], ...flags});
    if (previous.schema !== schema || next.schema !== schema || previous.sourceSha256 !== next.sourceSha256 ||
        previous.pages.join(',') !== next.pages.join(','))
        return refuse({code: 'scopeMismatch'});
    if ((previous.pictureAudit ?? 'raw/1') !== (next.pictureAudit ?? 'raw/1'))
        return refuse({code: 'pictureAuditVersion'});
    if ((previous.textAudit ?? 'raw/1') !== (next.textAudit ?? 'raw/1'))
        return refuse({code: 'textAuditVersion'});
    if (next.preservation.status === 'failed' || previous.preservation.status === 'passed' && next.preservation.status !== 'passed')
        reasons.push({code: 'savePreservation', before: previous.preservation.status, after: next.preservation.status});
    if (previous.metrics.hancom?.status === 'passed' && next.metrics.hancom?.status === 'failed')
        reasons.push({code: 'hancomOpen', before: 'passed', after: 'failed'});
    for (const [key, before] of Object.entries(previous.critical)) {
        const after = next.critical[key];
        if (before != null && (after == null || after > before)) reasons.push({code: key, before, after: after ?? null});
    }
    for (const [key, metric] of Object.entries(previous.metrics)) {
        if (weights[key] && metric?.quality != null && next.metrics[key]?.quality == null)
            reasons.push({code: 'measurementUnavailable', metric: key});
    }
    const common = Object.keys(weights).filter(key => weights[key] && previous.metrics[key]?.quality != null && next.metrics[key]?.quality != null);
    const delta = round(100 * sum(common.map(key => weights[key] * (next.metrics[key].quality - previous.metrics[key].quality))) /
        sum(common.map(key => weights[key])));
    if (reasons.length) return {verdict: 'worse', reasons, delta, ...flags};
    for (const key of common) {
        const before = previous.metrics[key].quality, after = next.metrics[key].quality;
        if (round(after - before) !== 0) reasons.push({code: 'metricChanged', metric: key, before: round(before), after: round(after)});
    }
    if (!reasons.length) reasons.push({code: 'noMeasuredChange'});
    return {verdict: delta > 0 ? 'better' : delta < 0 ? 'worse' : 'same', reasons, delta, ...flags};
}
