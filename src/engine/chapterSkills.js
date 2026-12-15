// Harness 1.0 chapter skills: versioned role styles and page parts shared by new
// reports and restored reports. Pure functions: no I/O, no host, no network.
// Team permissions are decided by the host; this module only consumes the
// authority object the host passes in and never widens it.

export const CHAPTER_SKILL_SCHEMA = 'chapter-skill/1';
export const ROLE_KEYS = Object.freeze(['body', 'majorHeading', 'subheading', 'chapterTitle', 'bodyMajor',
    'bodySubheading', 'analysis', 'boilerplate', 'tableBody']);
export const ROLE_PROPS = Object.freeze(['align', 'leftPt', 'indentPt', 'beforePt', 'afterPt', 'sizePt']);
export const PART_KEYS = Object.freeze(['header', 'footer', 'hashira', 'pageNumber', 'chapterCover']);
export const ALIGNS = Object.freeze(['JUSTIFY', 'LEFT', 'CENTER', 'RIGHT', 'DISTRIBUTE']);
export const SCOPES = Object.freeze(['project', 'document', 'user']);
export const SAVE_SCOPES = Object.freeze(['report', 'project', 'skill-version', 'new-skill', 'parts']);
// Page-fit levers removed from the 1.0 default path (design §2). Never accepted as role values.
const PAGE_FIT_PROPS = new Set(['fillPt', 'targetPages', 'pageFit', 'charSpacingFit', 'ratioFit', 'forcePageBreak',
    'sourceStart', 'observedRemainder', 'blankLines']);
const BODY_ROLES = new Set(['body', 'bodyMajor', 'bodySubheading', 'analysis', 'boilerplate']);

const role = (inherits, props) => inherits ? { inherits, ...props } : { ...props };
// Synthetic default skill. Values are an editable starting point, not a site value.
export const DEFAULT_CHAPTER_SKILL = deepFreeze({
    id: 'skill:report-default', version: 1,
    roles: {
        body: role(null, { align: 'JUSTIFY', leftPt: 10, indentPt: 0, beforePt: 0, afterPt: 4, sizePt: 12, next: 'body' }),
        chapterTitle: role(null, { align: 'CENTER', leftPt: 0, indentPt: 0, beforePt: 0, afterPt: 18, sizePt: 18, next: 'body' }),
        majorHeading: role(null, { align: 'LEFT', leftPt: 0, indentPt: 0, beforePt: 12, afterPt: 6, sizePt: 15, next: 'bodyMajor' }),
        subheading: role(null, { align: 'LEFT', leftPt: 10, indentPt: 0, beforePt: 8, afterPt: 4, sizePt: 13, next: 'bodySubheading' }),
        bodyMajor: role('body', { leftPt: 14, next: 'bodyMajor' }),
        bodySubheading: role('body', { leftPt: 24, next: 'bodySubheading' }),
        analysis: role('bodySubheading', { next: 'analysis' }),
        boilerplate: role('bodySubheading', { next: 'boilerplate' }),
        // Table text is excluded from bulk body changes: no inheritance from body.
        tableBody: role(null, { align: 'CENTER', leftPt: 0, indentPt: 0, beforePt: 0, afterPt: 0, sizePt: 10, next: 'tableBody' }),
    },
    parts: {
        header: { id: 'part:header-basic', version: 1, template: '{사업연도}년도 {발주처} {시설종류} 기술진단 용역({현장명})' },
        footer: { id: 'part:footer-basic', version: 1, template: '{회사명}' },
        hashira: { id: 'part:hashira-basic', version: 1, template: '{장제목}' },
        pageNumber: { id: 'part:page-number-basic', version: 1, template: '- {쪽번호} -' },
        chapterCover: { id: 'part:chapter-cover-basic', version: 1, template: '제{장번호}장 {장제목}' },
    },
    partVersions: {},
    dependencies: [],
});

function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const item of Object.values(value)) deepFreeze(item);
    }
    return value;
}
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const own = (object, key) => object != null && Object.prototype.hasOwnProperty.call(object, key);
const isNum = value => typeof value === 'number' && Number.isFinite(value);

export function validateRoleProp(prop, value) {
    if (PAGE_FIT_PROPS.has(prop)) return 'page-fit-forbidden';
    if (prop === 'next') return ROLE_KEYS.includes(value) ? null : 'invalid-value';
    if (!ROLE_PROPS.includes(prop)) return 'unsupported-prop';
    if (prop === 'align') return ALIGNS.includes(value) ? null : 'invalid-value';
    if (!isNum(value)) return 'invalid-value';
    if (prop === 'sizePt') return value > 0 && value <= 72 ? null : 'invalid-value';
    if (prop === 'beforePt' || prop === 'afterPt') return value >= 0 && value <= 200 ? null : 'invalid-value';
    return value >= -200 && value <= 400 ? null : 'invalid-value';
}

// Host decision is authoritative. Lead/delegation data is only used when the host
// did not send an explicit decision; an inconsistent pair resolves to the restrictive side.
export function resolveAuthority(authority) {
    if (!authority || authority.connected === false) {
        return { actor: authority?.actor ?? null, canEditProject: false, via: null, readOnly: true,
            reason: authority ? 'host-disconnected' : 'host-authority-unavailable', locks: emptyLocks() };
    }
    const actor = authority.actor ?? null;
    let via = null;
    if (actor && actor === authority.lead) via = 'lead';
    else if (actor && (authority.delegations ?? []).some(d => d?.to === actor && !d.revokedAt &&
        d.grantedBy === authority.lead && (!d.scopes || d.scopes.includes('set')))) via = 'delegation';
    let canEditProject = via !== null, reason = via ? null : 'no-project-permission';
    if (typeof authority.canEditProject === 'boolean') {
        if (authority.canEditProject !== canEditProject && authority.lead !== undefined) {
            canEditProject = false; via = null; reason = 'authority-inconsistent';
        } else {
            canEditProject = authority.canEditProject;
            via = canEditProject ? (via ?? 'host') : null;
            reason = canEditProject ? null : 'no-project-permission';
        }
    }
    const locks = authority.locks ?? {};
    return { actor, canEditProject, via, readOnly: false, reason,
        locks: { set: locks.set === true, roles: [...(locks.roles ?? [])], parts: [...(locks.parts ?? [])] } };
}
const emptyLocks = () => ({ set: false, roles: [], parts: [] });

function orderedLayers(overrides, blocked) {
    const list = Array.isArray(overrides) ? overrides : overrides ? [overrides] : [];
    const layers = [];
    list.forEach((layer, index) => {
        if (!layer || !SCOPES.includes(layer.scope)) {
            blocked.push({ scope: layer?.scope ?? null, target: `overrides[${index}]`, reason: 'unknown-scope' });
            return;
        }
        layers.push({ layer, index });
    });
    const rank = scope => SCOPES.indexOf(scope);
    return layers.sort((a, b) => rank(a.layer.scope) - rank(b.layer.scope) || a.index - b.index).map(x => x.layer);
}

// Returns a refusal reason, or null when the layer may change the target.
function permission(scope, kind, key, auth) {
    if (auth.readOnly) return auth.reason;
    if (scope === 'project') return auth.canEditProject ? null : 'project-permission-required';
    if (kind === 'role' && (auth.locks.set || auth.locks.roles.includes(key))) return 'project-lock';
    if (kind === 'part' && (auth.locks.set || auth.locks.parts.includes(key))) return 'project-lock';
    return null;
}

function knownParts(base) {
    const all = [];
    for (const [key, part] of Object.entries(base.parts ?? {})) if (part) all.push({ key, ...part });
    for (const [key, list] of Object.entries(base.partVersions ?? {})) for (const part of list ?? []) all.push({ key, ...part });
    return all;
}

function renderTemplate(template, fields, partKey, pending) {
    return String(template ?? '').replace(/\{([^{}]+)\}/g, (token, name) => {
        const value = fields?.[name];
        if (typeof value === 'string' && value.trim() !== '') return value;
        if (isNum(value)) return String(value);
        // Waiting for input: keep the visible token, never fill 0 or a previous site value.
        if (!pending.some(p => p.part === partKey && p.field === name)) pending.push({ part: partKey, field: name });
        return token;
    });
}

export function resolveChapterSkill({ base, overrides, fields, authority } = {}) {
    const skill = clone(base ?? DEFAULT_CHAPTER_SKILL);
    const blocked = [];
    const auth = resolveAuthority(authority);
    const layers = orderedLayers(overrides, blocked);
    const defaults = DEFAULT_CHAPTER_SKILL.roles;
    const definitions = {};
    const provenance = {};
    for (const key of ROLE_KEYS) {
        const source = own(skill.roles, key) ? skill.roles[key] : defaults[key];
        const from = own(skill.roles, key) ? 'base' : 'default';
        definitions[key] = { inherits: source.inherits ?? null, values: {} };
        for (const [prop, value] of Object.entries(source)) {
            if (prop === 'inherits') continue;
            const reason = validateRoleProp(prop, value);
            if (reason) { blocked.push({ scope: from, target: `roles.${key}.${prop}`, reason }); continue; }
            definitions[key].values[prop] = value;
            provenance[`${key}.${prop}`] = from;
        }
    }
    for (const key of Object.keys(skill.roles ?? {})) {
        if (!ROLE_KEYS.includes(key)) blocked.push({ scope: 'base', target: `roles.${key}`, reason: 'unknown-role' });
    }

    const exceptionMap = new Map();
    const partChoice = {};
    for (const [key, part] of Object.entries(skill.parts ?? {})) {
        if (part) partChoice[key] = { ...part, from: skill.id, scope: 'base' };
    }
    const catalogue = knownParts(skill);

    for (const layer of layers) {
        const scope = layer.scope;
        for (const [key, props] of Object.entries(layer.roles ?? {})) {
            if (!ROLE_KEYS.includes(key)) { blocked.push({ scope, target: `roles.${key}`, reason: 'unknown-role' }); continue; }
            for (const [prop, value] of Object.entries(props ?? {})) {
                const target = `roles.${key}.${prop}`;
                const reason = prop === 'inherits' ? 'inheritance-fixed-by-skill'
                    : validateRoleProp(prop, value) ?? permission(scope, 'role', key, auth);
                if (reason) { blocked.push({ scope, target, reason }); continue; }
                definitions[key].values[prop] = value;
                provenance[`${key}.${prop}`] = scope;
            }
        }
        for (const [key, request] of Object.entries(layer.parts ?? {})) {
            const target = `parts.${key}`;
            if (!PART_KEYS.includes(key)) { blocked.push({ scope, target, reason: 'unknown-part' }); continue; }
            const refused = permission(scope, 'part', key, auth);
            if (refused) { blocked.push({ scope, target, reason: refused }); continue; }
            if (!request?.id || !isNum(request.version)) { blocked.push({ scope, target, reason: 'invalid-part' }); continue; }
            const same = catalogue.filter(p => p.id === request.id && p.version === request.version);
            let template = request.template;
            if (template === undefined) {
                // Version rollback or re-pin: take the stored definition, never invent one.
                if (!same.length) { blocked.push({ scope, target, reason: 'part-version-unavailable' }); continue; }
                template = same[0].template;
            } else if (same.some(p => p.template !== template)) {
                // Same name and version must not overwrite a different definition.
                blocked.push({ scope, target, reason: 'part-id-conflict' });
                continue;
            }
            partChoice[key] = { id: request.id, version: request.version, template, from: request.from ?? skill.id, scope };
        }
        for (const [index, exception] of (layer.exceptions ?? []).entries()) {
            const target = `exceptions[${index}]`;
            if (!exception?.objectId || !ROLE_KEYS.includes(exception.role)) {
                blocked.push({ scope, target, reason: 'invalid-exception' }); continue;
            }
            if (!exception.reason) { blocked.push({ scope, target, reason: 'exception-reason-required' }); continue; }
            const refused = permission(scope, 'role', exception.role, auth);
            if (refused) { blocked.push({ scope, target, reason: refused }); continue; }
            const props = {};
            let bad = null;
            for (const [prop, value] of Object.entries(exception.props ?? {})) {
                bad ??= validateRoleProp(prop, value);
                props[prop] = value;
            }
            if (bad || !Object.keys(props).length) { blocked.push({ scope, target, reason: bad ?? 'invalid-exception' }); continue; }
            exceptionMap.set(`${exception.objectId}\u0000${exception.role}`,
                { objectId: exception.objectId, role: exception.role, props, reason: exception.reason, scope });
        }
    }

    const roles = {};
    const resolving = new Set();
    const resolveRole = key => {
        if (roles[key]) return roles[key];
        const definition = definitions[key];
        let inherited = {};
        const parent = definition.inherits;
        if (parent) {
            if (!ROLE_KEYS.includes(parent) || resolving.has(parent) || (parent === 'body' && key === 'tableBody')) {
                blocked.push({ scope: 'base', target: `roles.${key}.inherits`, reason: resolving.has(parent) ? 'inheritance-cycle' : 'invalid-inheritance' });
            } else {
                resolving.add(key);
                inherited = resolveRole(parent);
                resolving.delete(key);
                for (const prop of Object.keys(inherited)) {
                    if (!own(definition.values, prop)) provenance[`${key}.${prop}`] = `inherit:${parent}`;
                }
            }
        }
        const value = { ...inherited, ...definition.values };
        for (const prop of [...ROLE_PROPS, 'next']) {
            if (!own(value, prop)) {
                value[prop] = defaults[key][prop] ?? resolveDefault(key, prop);
                provenance[`${key}.${prop}`] = 'default';
            }
        }
        roles[key] = value;
        return value;
    };
    for (const key of ROLE_KEYS) resolveRole(key);

    const pendingFields = [];
    const parts = {}, partRefs = {};
    for (const key of Object.keys(partChoice).sort((a, b) => PART_KEYS.indexOf(a) - PART_KEYS.indexOf(b))) {
        const part = partChoice[key];
        parts[key] = renderTemplate(part.template, fields, key, pendingFields);
        partRefs[key] = { id: part.id, version: part.version, from: part.from, scope: part.scope, template: part.template };
    }

    const dependencies = [];
    const pushDependency = dep => {
        if (!dependencies.some(d => d.kind === dep.kind && d.id === dep.id && d.version === dep.version)) dependencies.push(dep);
    };
    for (const dep of skill.dependencies ?? []) pushDependency({ kind: dep.kind ?? 'skill', id: dep.id, version: dep.version });
    for (const [key, ref] of Object.entries(partRefs)) pushDependency({ kind: 'part', key, id: ref.id, version: ref.version, from: ref.from });
    const seen = new Map();
    for (const dep of dependencies) {
        const prior = seen.get(dep.id);
        if (prior !== undefined && prior !== dep.version) blocked.push({ scope: 'dependencies', target: dep.id, reason: 'dependency-version-conflict' });
        seen.set(dep.id, dep.version);
    }

    return {
        schema: CHAPTER_SKILL_SCHEMA, id: skill.id, version: skill.version,
        roles, parts, partRefs, dependencies, pendingFields,
        exceptions: [...exceptionMap.values()], blocked, provenance,
        authority: { actor: auth.actor, canEditProject: auth.canEditProject, via: auth.via, readOnly: auth.readOnly, reason: auth.reason },
    };
}
function resolveDefault(key, prop) {
    if (prop === 'next') return BODY_ROLES.has(key) ? key : 'body';
    return prop === 'align' ? 'LEFT' : prop === 'sizePt' ? 12 : 0;
}

// Only bundled, immutable starting points are selectable for a new document.
// No caller-supplied role, authority, project definition or template is loaded.
export function selectAuthoringSkill({profile='standard', header='default', fields} = {}) {
    if (!['standard','analysis'].includes(profile) || !['default','standard','analysis'].includes(header))
        throw new Error('새 장 스킬과 머리말 버전을 확인하세요.');
    const base = clone(DEFAULT_CHAPTER_SKILL);
    if (profile === 'analysis') {
        base.id = 'skill:analysis';
        base.roles.body.sizePt = 11;
        base.roles.bodySubheading.leftPt = 18;
    }
    const source = header === 'default' ? profile : header;
    if (source === 'analysis') base.parts.header = {
        id: 'part:analysis-header', version: 1, template: '{사업명} · {현장명} · {장제목}'
    };
    return resolveChapterSkill({base, fields});
}

// ---------- approved general learning ----------

const RULE_KEYS = new Set(['id', 'kind', 'targetSkill', 'role', 'change', 'reason', 'saveScope', 'appliesTo', 'evidence', 'count']);
const EVIDENCE_KEYS = new Set(['documentHash', 'objectId']);

function collectStrings(value, out = []) {
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object') for (const item of Object.values(value)) collectStrings(item, out);
    return out;
}

// A correction becomes a candidate only. Site values (fields and caller-listed values),
// raw text, photos, paths and credentials never enter the rule.
export function createRuleCandidate(input = {}, { fields, siteValues } = {}) {
    const rejected = [];
    for (const key of Object.keys(input)) if (!RULE_KEYS.has(key)) rejected.push(`unsupported-key:${key}`);
    if (!input.id) rejected.push('id-required');
    if (input.kind !== 'role-style') rejected.push('unsupported-kind');
    if (!ROLE_KEYS.includes(input.role)) rejected.push('unknown-role');
    const change = input.change ?? {};
    if (!Object.keys(change).length) rejected.push('empty-change');
    for (const [prop, value] of Object.entries(change)) {
        const reason = validateRoleProp(prop, value);
        if (reason) rejected.push(`${reason}:${prop}`);
    }
    if (!input.reason) rejected.push('reason-required');
    const saveScope = input.saveScope ?? 'report';
    if (!SAVE_SCOPES.includes(saveScope)) rejected.push('unknown-save-scope');
    for (const item of input.evidence ?? []) {
        if (!item?.documentHash || !item?.objectId || Object.keys(item).some(k => !EVIDENCE_KEYS.has(k))) rejected.push('evidence-reference-only');
    }
    const secrets = [...Object.values(fields ?? {}), ...(siteValues ?? [])]
        .map(v => isNum(v) ? String(v) : v).filter(v => typeof v === 'string' && v.trim().length >= 2);
    const shared = collectStrings(input);
    if (input.appliesTo != null && (typeof input.appliesTo !== 'object' || Array.isArray(input.appliesTo) ||
        Object.entries(input.appliesTo).some(([key, value]) => !['discipline','facility'].includes(key) ||
            typeof value !== 'string' || !value.trim()))) rejected.push('invalid-scope');
    if (typeof input.reason !== 'string' || typeof input.id !== 'string' ||
        shared.some(text => /(?:https?:\/\/|[a-z]:[\\/]|password\s*=|bearer\s+|<hp:)/i.test(text))) rejected.push('invalid-reference');
    if (secrets.some(secret => shared.some(text => text.includes(secret)))) rejected.push('site-value-leak');
    if (rejected.length) return { ok: false, candidate: null, rejected };
    return { ok: true, rejected, candidate: {
        id: input.id, kind: 'role-style', targetSkill: input.targetSkill ?? null, role: input.role, change: { ...change },
        reason: input.reason, saveScope, appliesTo: clone(input.appliesTo) ?? {}, status: 'candidate',
        evidence: (input.evidence ?? []).map(e => ({ documentHash: e.documentHash, objectId: e.objectId })),
        count: isNum(input.count) ? input.count : 1,
    } };
}

export function createRuleRegistry() { return { rules: [], history: [] }; }

export function addRuleCandidate(registry, candidate) {
    const next = clone(registry ?? createRuleRegistry());
    if (!candidate || candidate.status !== 'candidate') return { ok: false, reason: 'not-a-candidate', registry: next };
    if (next.rules.some(rule => rule.id === candidate.id)) return { ok: false, reason: 'duplicate-rule', registry: next };
    next.rules.push(clone(candidate));
    next.history.push({ ruleId: candidate.id, event: 'proposed' });
    return { ok: true, reason: null, registry: next };
}

// Approval needs the host-granted project permission and a passing synthetic regression.
// Frequency never approves a rule by itself.
export function decideRule(registry, { ruleId, decision, authority, regression, by, at } = {}) {
    const next = clone(registry ?? createRuleRegistry());
    const rule = next.rules.find(r => r.id === ruleId);
    const fail = reason => ({ ok: false, reason, registry: next });
    if (!rule) return fail('unknown-rule');
    if (rule.status !== 'candidate') return fail('already-decided');
    if (decision !== 'approve' && decision !== 'reject') return fail('invalid-decision');
    const auth = resolveAuthority(authority);
    if (!auth.canEditProject) return fail(auth.reason ?? 'project-permission-required');
    if (decision === 'approve' && !(regression?.passed === true && regression?.synthetic === true)) return fail('synthetic-regression-required');
    rule.status = decision === 'approve' ? 'approved' : 'rejected';
    next.history.push({ ruleId, event: rule.status, by: by ?? auth.actor, at: at ?? null,
        regression: decision === 'approve' ? { passed: true, synthetic: true, id: regression.id ?? null } : null });
    return { ok: true, reason: null, registry: next };
}

// Approved skill-version rules become a new frozen skill version. The old version
// stays unchanged so documents pinned to it keep resolving the same way.
export function promoteApprovedRules(skill, registry, context = {}) {
    const current = skill ?? DEFAULT_CHAPTER_SKILL;
    const applied = new Set(current.appliedRules ?? []);
    const eligible = (registry?.rules ?? []).filter(rule => rule.status === 'approved' && rule.saveScope === 'skill-version' &&
        (!rule.targetSkill || rule.targetSkill === current.id) && !applied.has(rule.id) &&
        Object.entries(rule.appliesTo ?? {}).every(([key, value]) => own(context,key) && context[key] === value));
    const byTarget = new Map();
    for (const rule of eligible) for (const [prop, value] of Object.entries(rule.change)) {
        const key = `${rule.role}.${prop}`;
        byTarget.set(key, [...(byTarget.get(key) ?? []), { rule, value }]);
    }
    const conflicts = [], conflicted = new Set();
    for (const [key, list] of byTarget) {
        if (new Set(list.map(x => JSON.stringify(x.value))).size > 1) {
            conflicts.push({ target: key, rules: list.map(x => x.rule.id) });
            list.forEach(x => conflicted.add(x.rule.id));
        }
    }
    const accepted = eligible.filter(rule => !conflicted.has(rule.id));
    if (!accepted.length) return { promoted: false, skill: current, appliedRules: [], conflicts };
    const next = clone(current);
    next.roles ??= {};
    for (const rule of accepted) next.roles[rule.role] = { ...(next.roles[rule.role] ?? clone(DEFAULT_CHAPTER_SKILL.roles[rule.role])), ...rule.change };
    next.previousVersion = current.version;
    next.version = current.version + 1;
    next.appliedRules = [...applied, ...accepted.map(rule => rule.id)];
    return { promoted: true, skill: deepFreeze(next), appliedRules: accepted.map(rule => rule.id), conflicts };
}

export function rollbackSkill({ versions, current, version } = {}) {
    const target = (versions ?? []).find(s => s.id === (current?.id ?? s.id) && s.version === version);
    if (!target) return { ok: false, reason: 'version-unavailable', skill: current ?? null, diff: [] };
    const before = resolveChapterSkill({ base: current }).roles;
    const after = resolveChapterSkill({ base: target }).roles;
    const diff = [];
    for (const key of ROLE_KEYS) for (const prop of [...ROLE_PROPS, 'next']) {
        if (before[key][prop] !== after[key][prop]) diff.push({ role: key, prop, from: before[key][prop], to: after[key][prop] });
    }
    return { ok: true, reason: null, skill: deepFreeze(clone(target)), diff };
}

// ---------- team chapter assembly ----------

const hint = (severity, code, chapterId, observed, expected) =>
    ({ objectId: chapterId, chapterId, stage: 'assembly', severity, code, reason: code, observed, expected, status: 'open' });

export function checkChapterAssembly({ chapters, projectSet, book } = {}) {
    const issues = [], unverified = [];
    const list = chapters ?? [];
    const oddStart = book?.oddChapterStart !== false;
    const anchors = new Set(list.flatMap(c => c.anchors ?? []));
    const numbers = new Set();
    let previous = null;
    for (const chapter of list) {
        const id = chapter.id;
        if (!isNum(chapter.number)) unverified.push({ chapterId: id, item: 'number' });
        else {
            if (numbers.has(chapter.number)) issues.push(hint('required', 'duplicate-chapter-number', id, chapter.number, 'unique'));
            else if (previous && isNum(previous.number)) {
                if (chapter.number < previous.number) issues.push(hint('required', 'chapter-order', id, chapter.number, `> ${previous.number}`));
                else if (chapter.number > previous.number + 1) issues.push(hint('recommended', 'chapter-number-gap', id, chapter.number, previous.number + 1));
            }
            numbers.add(chapter.number);
        }
        if (!projectSet) unverified.push({ chapterId: id, item: 'skill-set' });
        else if (chapter.skill?.id !== projectSet.id || chapter.skill?.version !== projectSet.version) {
            issues.push(hint('required', 'skill-set-mismatch', id, chapter.skill ?? null, { id: projectSet.id, version: projectSet.version }));
        }
        if (chapter.reflowConfirmed === false) issues.push(hint('recommended', 'reflow-check-pending', id, false, true));
        if (!isNum(chapter.startPage) || !isNum(chapter.pageCount)) unverified.push({ chapterId: id, item: 'pages' });
        else {
            if (oddStart && chapter.startPage % 2 === 0) issues.push(hint('required', 'odd-page-start', id, chapter.startPage, 'odd'));
            if (previous && isNum(previous.startPage) && isNum(previous.pageCount)) {
                let expected = previous.startPage + previous.pageCount;
                if (oddStart && expected % 2 === 0) expected += 1;
                if (chapter.startPage !== expected) issues.push(hint('required', 'page-continuity', id, chapter.startPage, expected));
            } else if (!previous && isNum(book?.firstPage) && chapter.startPage !== book.firstPage) {
                issues.push(hint('required', 'page-continuity', id, chapter.startPage, book.firstPage));
            }
        }
        if (chapter.hashira === undefined) unverified.push({ chapterId: id, item: 'hashira' });
        else if (chapter.hashira !== chapter.title) issues.push(hint('required', 'hashira-title', id, chapter.hashira, chapter.title));
        if (chapter.tocTitle !== undefined && chapter.tocTitle !== chapter.title) issues.push(hint('recommended', 'toc-title', id, chapter.tocTitle, chapter.title));
        for (const ref of chapter.refs ?? []) {
            if (!anchors.has(ref.target)) issues.push(hint('required', 'unresolved-reference', id, ref.target, 'existing anchor'));
        }
        previous = chapter;
    }
    return { ok: !issues.some(issue => issue.severity === 'required'), issues, unverified };
}
