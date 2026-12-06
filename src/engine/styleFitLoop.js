import {compare} from './reproductionScorecard.js';
import {STYLE_FIT_SCHEMA, validateStyleFitProfile} from './styleFitProfile.js';
import {median} from './styleFitMeasurement.js';
import {significantParagraphGap} from './pdfTypesetting/paragraphSpacing.js';

const titleRoles = ['chapterTitle', 'majorHeading', 'subheading'];
const furnitureRoles = ['runningTitle', 'header', 'footer', 'pageNumber'];
const captionRoles = ['caption', 'tableCaption'];
export const styleFitStages = ['paper', 'furniture', 'headings', 'body', 'table', 'figures'];

const roleStage = role => titleRoles.includes(role) ? 'headings' : furnitureRoles.includes(role) ? 'furniture' :
    captionRoles.includes(role) || role === 'picture' ? 'figures' : role === 'tableBody' ? 'table' : 'body';

const pt = (value, min, max) => Math.min(max, Math.max(min, Math.round(value * 100) / 100));
const percent = (value, min, max) => Math.min(max, Math.max(min, Math.round(value)));
const fontKey = value => value.normalize('NFKC').replace(/[\s_-]+/g, '').toLowerCase();
const difference = (source, draft) => typeof source === 'number' ? source - draft : Number(fontKey(source) !== fontKey(draft));
const bodyBoundaries = ['page.bodyTop','page.bodyBottom','page.headerToBody','page.bodyToFooter'];
const matchedBoundaries = [...bodyBoundaries,'page.firstBodyLine','page.lastBodyLine'];
const headerRightFeatures = ['page.headerTextRight','page.headerBandRight','page.headerBandOverflow'];
const compareTypography = /^(glyphHeight|indent|rightInset|top|before|after|paragraphGap|distanceFromHeader|(width|advance|tracking|inkHeight|inkWidth|stroke)(Hangul|digit))$/;

function matchedPages(source, draft) {
    const numberOf = page=>page.printedNumber??-page.page;
    const originals=Map.groupBy(source.pages??[],numberOf), candidates=Map.groupBy(draft.pages??[],numberOf);
    return [...originals].flatMap(([number,rows])=>rows.length===1&&candidates.get(number)?.length===1?
        [{number,first:rows[0],second:candidates.get(number)[0]}]:[]);
}

function pairedBodyFeatures(source,draft,key){
    return matchedPages(source,draft).flatMap(({number,first,second})=>{
        const a=first.features[key]?.value,b=second.features[key]?.value;
        return Number.isFinite(a)&&Number.isFinite(b)?[{number,source:a,draft:b}]:[];
    });
}

export function assessHeaderRight(source, draft) {
    const evidence = matchedPages(source,draft).flatMap(({first,second}) => first.headerEdges && second.headerEdges ?
        [{sourcePage:first.page,draftPage:second.page,source:first.headerEdges,draft:second.headerEdges}] : []);
    return {comparedPages:evidence.length,exceededPages:evidence.filter(row => row.draft.overflow > 2).length,evidence};
}

export function headerRightRegresses(previous, candidate) {
    const previousByPage = new Map(previous.evidence.map(row => [row.sourcePage,row.draft.overflow]));
    const candidatePages = new Set(candidate.evidence.map(row => row.sourcePage));
    return previous.comparedPages > 0 && (previous.evidence.some(row => !candidatePages.has(row.sourcePage)) ||
        candidate.evidence.some(row => row.draft.overflow > Math.max(2,previousByPage.get(row.sourcePage) ?? 0) + .01));
}

function pairedResidualFeatures(source, draft, boundary) {
    const pairs = new Map();
    if (!source.pages || !draft.pages) return pairs;
    const surveyed = new Map(boundary?.evidence?.map(row => [row.page, row]));
    for (const {first,second} of matchedPages(source,draft)) {
        const edge = surveyed.get(first.page);
        function add(key, source, draft) {
            if (!Number.isFinite(source) || !Number.isFinite(draft)) return;
            if (!pairs.has(key)) pairs.set(key, []);
            pairs.get(key).push({source,draft});
        }
        for (const key of matchedBoundaries) {
            if (key === 'page.firstBodyLine' ? !Number.isFinite(edge?.top) :
                edge?.alignment !== 'same' || !Number.isFinite(edge.bottom)) continue;
            add(key,first.features[key]?.value,second.features[key]?.value);
        }
        for (const key of headerRightFeatures) add(key,first.features[key]?.value,second.features[key]?.value);
        const draftLines = new Map(second.typography?.map(line => [line.key,line]));
        const rowPairs=[];
        for (const line of first.typography ?? []) {
            const other = draftLines.get(line.key);
            if (!other) continue;
            if(line.tableRow&&other.tableRow)rowPairs.push({source:line.tableRow,draft:other.tableRow});
            if (line.cellPitch && line.cellPitch.key === other.cellPitch?.key)
                add('tableBody.pitch', line.cellPitch.value, other.cellPitch.value);
            for (const [feature, values] of Object.entries(line.features)) {
                const measured = other.features[feature];
                if (measured?.length)
                    add(feature==='pageRight'?'page.matchedBodyRight':line.role+'.'+feature,median(values),median(measured));
            }
            for (const side of ['before','after']) {
                if (!line[side] || line[side].key !== other[side]?.key) continue;
                if (line.role === 'body') {
                    if (side === 'before' && line[side].key.startsWith('body:') &&
                        significantParagraphGap(Math.max(line[side].value,other[side].value),Math.max(line.features.glyphHeight[0],other.features.glyphHeight[0])))
                        add('body.paragraphGap',line[side].value,other[side].value);
                } else if (['majorHeading','subheading','caption','tableCaption'].includes(line.role)) {
                    add(line.role + '.' + side,line[side].value,other[side].value);
                }
            }
        }
        const byDraft=Map.groupBy(rowPairs,pair=>pair.draft.key);
        for(const [key,rows] of Map.groupBy(rowPairs,pair=>pair.source.key)){
            const pair=rows[0];
            if(rows.every(row=>row.draft.key===pair.draft.key)&&byDraft.get(pair.draft.key).every(row=>row.source.key===key))
                add('tableBody.rowHeight',pair.source.value,pair.draft.value);
        }
    }
    return pairs;
}

function tolerance(feature) {
    if (feature === 'fontFamily') return 0;
    if (feature === 'bold') return .24;
    if (feature.startsWith('tracking')) return 1;
    if (feature.startsWith('stroke')) return .5;
    if (feature.startsWith('ink')) return 1;
    if (/^(width|advance)(Hangul|digit)$/.test(feature)) return .45;
    if (['width', 'height', 'glyphHeight'].includes(feature)) return .6;
    if (feature === 'pitch') return 1;
    return 2;
}

export function styleFitResiduals(source, draft, calibration, boundary) {
    const usePairs = source.pages?.some(page=>page.typography) && draft.pages?.some(page=>page.typography);
    const measurements = pairedResidualFeatures(source,draft,boundary);
    const keys = new Set([...Object.keys(source.features), ...Object.keys(draft.features), ...measurements.keys()]);
    return [...keys].sort().map(key => {
        const [role, feature] = key.split('.');
        const paired = measurements.get(key) ?? (!usePairs&&bodyBoundaries.includes(key)?pairedBodyFeatures(source,draft,key):[]);
        const requirePair = headerRightFeatures.includes(key) || usePairs && (['tableBody.pitch','tableBody.rowHeight'].includes(key) ||
            matchedBoundaries.includes(key) || compareTypography.test(feature));
        const worst = key === 'page.headerBandOverflow' && paired.length ?
            paired.reduce((largest,page) => page.draft > largest.draft ? page : largest) : null;
        const a = paired.length ? {value:worst?.source ?? median(paired.map(page => page.source)),count:paired.length} : requirePair ? null : source.features[key];
        const b = paired.length ? {value:worst?.draft ?? median(paired.map(page => page.draft)),count:paired.length} : requirePair ? null : draft.features[key];
        const sourceValue = a?.value ?? null, draftValue = b?.value ?? null;
        const comparable = a && b && typeof sourceValue === typeof draftValue &&
            (!['fontFamily', 'bold'].includes(feature) || (a.share ?? 1) >= .65 && (b.share ?? 1) >= .65);
        const correction = typeof draftValue === 'number' && !headerRightFeatures.includes(key) ? calibration?.features?.[key] ?? 0 : 0;
        const adjusted = typeof draftValue === 'number' ? draftValue + correction : draftValue;
        return {key, role, feature, stage: headerRightFeatures.includes(key) ? 'furniture' : role === 'page' ? 'paper' : roleStage(role), source: sourceValue, draft: draftValue,
            sourceSamples: a?.count ?? 0, draftSamples: b?.count ?? 0,
            residual: paired.length ? pt((worst ? worst.source-worst.draft : median(paired.map(page => page.source-page.draft)))-correction, -2400, 2400) :
                comparable ? pt(difference(sourceValue, adjusted), -2400, 2400) : null,
            tolerance: tolerance(feature), ...(correction ? {printCorrection: correction} : {})};
    });
}

export function planStyleFit(stage, residuals, current, fixed = {schema: STYLE_FIT_SCHEMA}, feedback = null) {
    const next = structuredClone(fixed), changes = [];
    function propose(path, feature, calculate, minimum = 2) {
        const row = residuals.find(row => row.key === feature);
        const before = path.reduce((value, key) => value?.[key], current);
        if (!row || row.residual === null || Math.abs(row.residual) <= row.tolerance ||
            Math.min(row.sourceSamples, row.draftSamples) < minimum || before === undefined) return;
        const after = calculate(row, before);
        if (after === before || after === undefined || typeof after === 'number' && !Number.isFinite(after)) return;
        let leaf = next;
        for (const key of path.slice(0, -1)) leaf = leaf[key] ??= {};
        leaf[path.at(-1)] = after;
        changes.push({key: feature, field: path.join('.'), before, after});
    }
    if (stage === 'paper') {
        for (const name of ['width', 'height']) propose(['page', name], `page.${name}`, row => row.source, 1);
        const measured = key => residuals.some(row => row.key === `page.${key}` && row.sourceSamples >= 3 && row.draftSamples >= 3);
        for (const [side, feature] of Object.entries({top: measured('bodyTop') ? 'bodyTop' : 'topVisible',
            right: 'rightVisible', bottom: measured('bodyBottom') ? 'bodyBottom' : 'bottomVisible', left: 'leftVisible'}))
            propose(['page', 'margins', side], `page.${feature}`, (row, before) => pt(before + row.residual, 0, 288));
        for (const edge of ['header', 'footer']) propose(['page', `${edge}Offset`], `page.${edge}Rule`,
            (row, before) => pt(before + row.residual, 0, 240));
    }
    const roles = stage === 'headings' ? titleRoles : stage === 'furniture' ? furnitureRoles : stage === 'figures' ? captionRoles :
        stage === 'table' ? ['tableBody'] : stage === 'body' ? ['body'] : [];
    for (const role of roles) {
        const apply = (field, feature, calculate, count) => propose(['roles', role, field], `${role}.${feature}`, calculate, count);
        const min = role === 'chapterTitle' ? 1 : 3;
        const scale = row => row.source / (row.draft + (row.printCorrection ?? 0));
        apply('fontSize', 'glyphHeight', (row, before) => pt(before * scale(row), 4, 144), min);
        apply('lineSpacing', 'pitch', (row, before) => percent(before * scale(row), 50, 400), min);
        const size = current.roles?.[role]?.fontSize;
        const sizeAfter = changes.find(change => change.field === `roles.${role}.fontSize`)?.after ?? size;
        const width = residuals.find(row => row.key === `${role}.widthHangul` && row.sourceSamples >= 6 && row.draftSamples >= 6) ? 'Hangul' : 'digit';
        apply('ratio', `width${width}`, (row, before) => percent(before * scale(row) / (size && sizeAfter ? sizeAfter / size : 1), 50, 200), 6);
        apply('spacing', `tracking${width}`, (row, before) => percent(before + row.residual, -50, 50), 10);
        apply('bold', 'bold', row => row.source >= .8 ? true : row.source <= .2 ? false : undefined, 3);
        apply('fontFamily', 'fontFamily', row => row.source, 8);
        apply('spaceBefore', role === 'chapterTitle' ? 'distanceFromHeader' : role === 'body' ? 'paragraphGap' : 'before',
            (row, before) => pt(before + row.residual, 0, 144), min);
        apply('spaceAfter', 'after', (row, before) => pt(before + row.residual, 0, 144), min);
        apply('indent', 'indent', (row, before) => pt(before + row.residual, -144, 144), min);
        if (role === 'tableBody') apply('rowHeightScale', 'rowHeight', (row, before) => pt(before * scale(row), .5, 2), 4);
        if (captionRoles.includes(role)) apply('captionGap', 'objectGap', (row, before) => pt(before + row.residual, 0, 72), 2);
    }
    if (!changes.length) return {changes, profile: fixed};
    if (feedback) {
        const priority = ['chapterTitle.distanceFromHeader', 'body.pitch', 'page.headerRule', 'page.footerRule', 'tableBody.rowHeight'];
        const winner = priority.map(key => changes.find(change => change.key === key)).find(Boolean) ??
            [...changes].sort((a,b) => errorRatio(residuals.find(row => row.key === b.key)) - errorRatio(residuals.find(row => row.key === a.key)))[0];
        const profile = structuredClone(fixed);
        let leaf = profile;
        const path = winner.field.split('.');
        for (const key of path.slice(0,-1)) leaf = leaf[key] ??= {};
        const evidence = feedback.find(pair => pair.before.key === winner.key && overshot(pair));
        let adjusted = winner;
        if (evidence && typeof winner.after === 'number' && typeof winner.before === 'number') {
            const fraction = evidence.before.residual / (evidence.before.residual - evidence.after.residual);
            const value = winner.before + (winner.after - winner.before) * fraction;
            const after = ['ratio', 'spacing', 'lineSpacing'].includes(path.at(-1)) ? Math.round(value) : pt(value, -2400, 2400);
            if (after !== winner.before && after !== winner.after) adjusted = {...winner, after};
        }
        leaf[path.at(-1)] = adjusted.after;
        try {validateStyleFitProfile(profile);return {changes:[adjusted],profile};}
        catch (error) {return {changes:[],profile:fixed,error:error.message};}
    }
    try { validateStyleFitProfile(next); }
    catch (error) { return {changes: [], profile: fixed, error: error.message}; }
    return {changes, profile: next};
}

export function calibrateStyleFit(native, printed) {
    const features = {};
    for (const [key, a] of Object.entries(native.features)) {
        const b = printed.features[key];
        if (!b || typeof a.value !== 'number' || typeof b.value !== 'number' || Math.min(a.count, b.count) < 3) continue;
        if (native.pageCount !== printed.pageCount && /(?:^page\.|\.top|\.before|\.after|\.distanceFromHeader|\.objectGap)/.test(key)) continue;
        const delta = b.value - a.value;
        if (Math.abs(delta) <= Math.max(10, Math.abs(a.value) * .5)) features[key] = pt(delta, -100, 100);
    }
    return {schema: 'style-fit-calibration/1', nativePages: native.pageCount, printedPages: printed.pageCount, features};
}

function requestedValuesApplied(profile, applied) {
    function contains(request, actual) {
        return actual && Object.entries(request).every(([key,value]) => typeof value === 'object' ? contains(value, actual[key]) :
            typeof value === 'number' ? Number.isFinite(actual[key]) && Math.abs(value - actual[key]) <= .12 : value === actual[key]);
    }
    return contains(profile, applied);
}

const errorRatio = row => row.residual === null ? null : Math.abs(row.residual) / (row.tolerance || 1);
const overshot = pair => typeof pair.before.source === 'number' && Number.isFinite(pair.after?.residual) &&
    Math.sign(pair.before.residual) !== Math.sign(pair.after.residual) && Math.abs(pair.after.residual) > pair.before.tolerance;

function headingPageDisplacement(source, draft) {
    if (!source.pages || source.pages.length !== draft.pages?.length) return null;
    let displacement = 0;
    for (const [index,page] of source.pages.entries()) for (const role of titleRoles) {
        const key = `${role}.top`;
        displacement += Math.abs((page.features[key]?.count ?? 0) - (draft.pages[index].features[key]?.count ?? 0));
    }
    return displacement;
}

function checkResiduals(source, candidate, previous, targets, tracked, calibration) {
    const next = styleFitResiduals(source, candidate, calibration);
    const byKey = new Map(next.map(row => [row.key, row]));
    const prior = new Map(previous.map(row => [row.key, row]));
    const loses = keys => keys.some(key => !byKey.has(key) || errorRatio(byKey.get(key)) === null ||
        errorRatio(byKey.get(key)) > Math.max(1, errorRatio(prior.get(key))) + .25);
    const oldCost = median(targets.map(key => errorRatio(prior.get(key))));
    const newCost = median(targets.map(key => byKey.has(key) ? errorRatio(byKey.get(key)) : null));
    const reason = loses([...tracked]) ? 'earlierStageRegression' : loses(targets) || newCost === null || newCost >= oldCost - .02 ?
        'noResidualImprovement' : null;
    return {reason, next, comparison: targets.map(key => ({before: prior.get(key), after: byKey.get(key)})),
        within: targets.every(key => byKey.has(key) && errorRatio(byKey.get(key)) !== null && errorRatio(byKey.get(key)) <= 1)};
}

export async function runStyleFit({source, baseline, trial, maxPerStage = 1, calibration, retryOnlyMeasuredOvershoot = false, signal, onProgress}) {
    if (!Number.isInteger(maxPerStage) || maxPerStage < 1 || maxPerStage > 3) throw Error('Invalid style fit iteration limit');
    let best = baseline, fixed = baseline.requested ?? {schema: STYLE_FIT_SCHEMA}, unsupported;
    let residuals = styleFitResiduals(source, best.measurement, calibration);
    const initial = residuals, stages = [];
    const tracked = new Set();
    for (const [index, stage] of styleFitStages.entries()) {
        signal?.throwIfAborted();
        const record = {stage, attempts: [], status: 'unmeasured'};
        stages.push(record);
        if (unsupported) {
            Object.assign(record, {status: 'held', reason: unsupported});
            const plan = planStyleFit(stage, residuals, best.applied, fixed);
            if (plan.changes.length) record.attempts.push({changes:plan.changes,beforeScore:best.score.total,accepted:false,reason:unsupported});
            continue;
        }
        let feedback = null;
        for (let iteration = 1; iteration <= maxPerStage; iteration++) {
            signal?.throwIfAborted();
            onProgress?.({stage: `style-fit-${stage}`, current: index + 1, total: styleFitStages.length});
            const plan = planStyleFit(stage, residuals, best.applied, fixed, feedback);
            if (!plan.changes.length) {
                record.status = residuals.some(row => row.stage === stage && row.residual !== null && Math.abs(row.residual) > row.tolerance)
                    ? 'held' : residuals.some(row => row.stage === stage && row.residual !== null) ? 'withinTolerance' : 'unmeasured';
                if (plan.error) record.reason = plan.error;
                break;
            }
            const attempt = {changes: plan.changes, beforeScore: best.score.total, accepted: false};
            record.attempts.push(attempt);
            const targets = [...new Set(plan.changes.map(change => change.key))];
            let probe;
            const canRefine = () => !feedback && iteration < maxPerStage &&
                (probe?.comparison.some(overshot) || !retryOnlyMeasuredOvershoot && plan.changes.length > 1);
            const inspectPageCount = count =>
                Math.abs(source.pageCount - count) > Math.abs(source.pageCount - best.measurement.pageCount) ?
                    'paginationRegression' : null;
            const inspect = (measurement, applied) => {
                if (!requestedValuesApplied(plan.profile, applied)) return 'profileNotApplied';
                const pagination = inspectPageCount(measurement.pageCount);
                if (pagination) return pagination;
                const previousHeadings = headingPageDisplacement(source,best.measurement);
                const nextHeadings = headingPageDisplacement(source,measurement);
                if (previousHeadings != null && nextHeadings != null && nextHeadings > previousHeadings)
                    return 'headingPaginationRegression';
                for (const key of targets.filter(key => bodyBoundaries.includes(key))) {
                    const prior = pairedBodyFeatures(source,best.measurement,key);
                    const next = new Map(pairedBodyFeatures(source,measurement,key).map(page => [page.number,page]));
                    if (prior.some(page => !next.has(page.number) ||
                        Math.abs(page.source-page.draft) <= 2 && Math.abs(page.source-next.get(page.number).draft) > 2))
                        return 'bodyBoundaryRegression';
                }
                probe = checkResiduals(source, measurement, residuals, targets, tracked, calibration);
                return probe.reason;
            };
            const candidate = await trial(plan.profile, best, stage, inspect, inspectPageCount);
            signal?.throwIfAborted();
            if (candidate.error) {
                attempt.reason = candidate.error;
                record.status = 'held';
                if (probe) attempt.comparison = probe.comparison;
                if (candidate.error === 'writerUnavailable') unsupported = candidate.error;
                if (!unsupported && canRefine()) {
                    feedback = probe?.comparison ?? [];
                    continue;
                }
                break;
            }
            const verdict = compare(best.score, candidate.score);
            const rejected = probe ? probe.reason : inspect(candidate.measurement, candidate.applied);
            const positionRegressed = targets.some(key => bodyBoundaries.includes(key)) &&
                candidate.score.metrics?.position?.quality < best.score.metrics?.position?.quality;
            Object.assign(attempt, {candidateSha256: candidate.score.draftSha256, afterScore: candidate.score.total, verdict,
                comparison: probe?.comparison,
                reason: positionRegressed ? 'positionRegression' :
                    verdict.verdict !== 'better' || candidate.score.total <= best.score.total ? 'scorecard' : rejected ?? 'accepted'});
            if (attempt.reason !== 'accepted') {
                record.status = 'held';
                if (canRefine()) {
                    feedback = probe?.comparison ?? [];
                    continue;
                }
                break;
            }
            feedback = null;
            attempt.accepted = true;
            best = candidate;
            fixed = plan.profile;
            residuals = probe.next;
            for (const key of targets) tracked.add(key);
            record.status = probe.within ? 'withinTolerance' : 'improved';
            if (record.status === 'withinTolerance') break;
        }
        for (const row of residuals) if (row.stage === stage && row.residual !== null && errorRatio(row) <= 1)
            tracked.add(row.key);
    }
    return {best, receipt: {schema: 'style-fit-run/1', sourceSha256: baseline.score.sourceSha256,
        baseSha256: baseline.score.draftSha256, bestSha256: best.score.draftSha256, sourcePages: source.pageCount,
        baselinePages: baseline.measurement.pageCount, draftPages: best.measurement.pageCount,
        baselineScore: baseline.score.total, bestScore: best.score.total, initial, residuals, stages, profile: fixed,
        calibration: calibration ?? null, reportReady: false, supervisorAccepted: false}};
}
