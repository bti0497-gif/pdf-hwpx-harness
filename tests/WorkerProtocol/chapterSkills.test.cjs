const test = require('node:test');
const assert = require('node:assert/strict');
const modulePath = '../../src/engine/chapterSkills.js';
const load = () => import(modulePath);

test('new chapter presets pin the header independently and scoped rules stay local', async () => {
    const {selectAuthoringSkill, createRuleCandidate, promoteApprovedRules, DEFAULT_CHAPTER_SKILL} = await load();
    const value = selectAuthoringSkill({profile:'analysis',header:'standard',fields});
    assert.equal(value.roles.body.sizePt,11);
    assert.equal(value.partRefs.header.id,'part:header-basic');
    assert.ok(value.parts.header.includes(fields.발주처));
    assert.throws(()=>selectAuthoringSkill({profile:'untrusted'}));
    const rule = {id:'spacing',kind:'role-style',role:'body',change:{afterPt:3},reason:'short paragraphs',
        saveScope:'skill-version',appliesTo:{discipline:'electric'}};
    assert.equal(createRuleCandidate({...rule,id:fields.현장명},{fields}).ok,false);
    const registry = {rules:[{...createRuleCandidate(rule).candidate,status:'approved'}]};
    assert.equal(promoteApprovedRules(DEFAULT_CHAPTER_SKILL,registry,{discipline:'mechanical'}).promoted,false);
    assert.equal(promoteApprovedRules(DEFAULT_CHAPTER_SKILL,registry,{discipline:'electric'}).promoted,true);
});

// Synthetic fields only. No real project, site or company values.
const fields = { 사업연도: '2099', 발주처: '가상공사', 시설종류: '정수장', 현장명: '시험섬', 회사명: '합성회사' };
const lead = { connected: true, actor: 'user:lead', lead: 'user:lead', delegations: [] };
const member = { connected: true, actor: 'user:member', lead: 'user:lead', delegations: [] };

test('default skill resolves every role with JUSTIFY body roles and a rendered header', async () => {
    const { resolveChapterSkill, ROLE_KEYS } = await load();
    const result = resolveChapterSkill({ fields });
    assert.equal(result.schema, 'chapter-skill/1');
    assert.equal(result.id, 'skill:report-default');
    assert.equal(result.version, 1);
    assert.deepEqual(Object.keys(result.roles).sort(), [...ROLE_KEYS].sort());
    for (const key of ROLE_KEYS) {
        for (const prop of ['align', 'leftPt', 'indentPt', 'beforePt', 'afterPt', 'sizePt']) assert.ok(prop in result.roles[key], `${key}.${prop}`);
    }
    for (const key of ['body', 'bodyMajor', 'bodySubheading', 'analysis', 'boilerplate']) assert.equal(result.roles[key].align, 'JUSTIFY');
    assert.equal(result.roles.tableBody.align, 'CENTER');
    assert.equal(result.roles.majorHeading.next, 'bodyMajor');
    assert.equal(result.roles.subheading.next, 'bodySubheading');
    assert.equal(result.roles.body.next, 'body');
    assert.ok(result.roles.bodySubheading.leftPt > result.roles.subheading.leftPt);
    assert.equal(typeof result.parts.header, 'string');
    assert.equal(result.parts.header, '2099년도 가상공사 정수장 기술진단 용역(시험섬)');
    assert.deepEqual(result.blocked, []);
    assert.equal(resolveChapterSkill().roles.body.align, 'JUSTIFY');
});

test('body change flows only to inherited props and never to table text', async () => {
    const { resolveChapterSkill } = await load();
    const before = resolveChapterSkill();
    const after = resolveChapterSkill({ authority: lead, overrides: [{ scope: 'project', roles: { body: { sizePt: 13, leftPt: 6 } } }] });
    assert.equal(after.roles.body.sizePt, 13);
    for (const key of ['bodyMajor', 'bodySubheading', 'analysis', 'boilerplate']) {
        assert.equal(after.roles[key].sizePt, 13, key);
        assert.equal(after.roles[key].leftPt, before.roles[key].leftPt, `${key} keeps own leftPt`);
    }
    assert.equal(after.roles.tableBody.sizePt, before.roles.tableBody.sizePt);
    assert.equal(after.provenance['body.sizePt'], 'project');
    assert.equal(after.provenance['analysis.sizePt'], 'inherit:bodySubheading');
    assert.equal(after.provenance['bodyMajor.leftPt'], 'base');
});

test('precedence is base < project < document < user, project locks win', async () => {
    const { resolveChapterSkill } = await load();
    const authority = { ...lead, locks: { roles: ['majorHeading'] } };
    const result = resolveChapterSkill({ authority, overrides: [
        { scope: 'user', roles: { body: { afterPt: 9 }, majorHeading: { sizePt: 20 } } },
        { scope: 'document', roles: { body: { afterPt: 7, beforePt: 2 } } },
        { scope: 'project', roles: { body: { afterPt: 5, indentPt: 3 }, majorHeading: { sizePt: 16 } } },
    ] });
    assert.equal(result.roles.body.afterPt, 9);
    assert.equal(result.roles.body.beforePt, 2);
    assert.equal(result.roles.body.indentPt, 3);
    assert.equal(result.roles.majorHeading.sizePt, 16, 'lead may edit the locked role, the user layer may not');
    assert.deepEqual(result.blocked, [{ scope: 'user', target: 'roles.majorHeading.sizePt', reason: 'project-lock' }]);
});

test('project changes need host permission; delegation and revocation are honoured', async () => {
    const { resolveChapterSkill } = await load();
    const layer = [{ scope: 'project', roles: { body: { sizePt: 14 } } }];
    const denied = resolveChapterSkill({ authority: member, overrides: layer });
    assert.equal(denied.roles.body.sizePt, 12);
    assert.equal(denied.blocked[0].reason, 'project-permission-required');
    assert.equal(denied.authority.canEditProject, false);
    const delegated = { ...member, delegations: [{ to: 'user:member', grantedBy: 'user:lead', at: 't1' }] };
    const allowed = resolveChapterSkill({ authority: delegated, overrides: layer });
    assert.equal(allowed.roles.body.sizePt, 14);
    assert.equal(allowed.authority.via, 'delegation');
    const revoked = { ...member, delegations: [{ to: 'user:member', grantedBy: 'user:lead', at: 't1', revokedAt: 't2' }] };
    assert.equal(resolveChapterSkill({ authority: revoked, overrides: layer }).roles.body.sizePt, 12);
    const selfGranted = { ...member, delegations: [{ to: 'user:member', grantedBy: 'user:member' }] };
    assert.equal(resolveChapterSkill({ authority: selfGranted, overrides: layer }).authority.canEditProject, false);
    const inconsistent = { ...member, canEditProject: true };
    const pair = resolveChapterSkill({ authority: inconsistent, overrides: layer });
    assert.equal(pair.authority.canEditProject, false);
    assert.equal(pair.authority.reason, 'authority-inconsistent');
});

test('missing or disconnected host authority is read-only with a reason', async () => {
    const { resolveChapterSkill } = await load();
    const layers = [{ scope: 'document', roles: { body: { afterPt: 8 } } }, { scope: 'project', roles: { body: { sizePt: 14 } } }];
    for (const [authority, reason] of [[undefined, 'host-authority-unavailable'], [{ connected: false, actor: 'user:lead' }, 'host-disconnected']]) {
        const result = resolveChapterSkill({ authority, overrides: layers, fields });
        assert.equal(result.authority.readOnly, true);
        assert.equal(result.authority.reason, reason);
        assert.equal(result.roles.body.afterPt, 4);
        assert.equal(result.roles.body.sizePt, 12);
        assert.equal(result.blocked.length, 2);
        assert.ok(result.blocked.every(b => b.reason === reason));
        assert.equal(result.parts.header, '2099년도 가상공사 정수장 기술진단 용역(시험섬)');
    }
});

test('missing fields stay as waiting tokens, never 0 or an old value', async () => {
    const { resolveChapterSkill } = await load();
    const result = resolveChapterSkill({ fields: { 사업연도: '2099', 발주처: '', 시설종류: null, 현장명: '  ' } });
    assert.equal(result.parts.header, '2099년도 {발주처} {시설종류} 기술진단 용역({현장명})');
    assert.deepEqual(result.pendingFields.filter(p => p.part === 'header').map(p => p.field), ['발주처', '시설종류', '현장명']);
    assert.ok(!/\b0\b/.test(result.parts.header));
    assert.equal(resolveChapterSkill({ fields: { ...fields, 사업연도: 0 } }).parts.header.startsWith('0년도'), true, 'an explicit 0 is a supplied value');
});

test('only the header is replaced from another skill; other parts and roles stay', async () => {
    const { resolveChapterSkill } = await load();
    const header = { id: 'part:header-band', version: 2, template: '{현장명} · {사업연도}', from: 'skill:other' };
    const base = resolveChapterSkill({ fields });
    const result = resolveChapterSkill({ fields, authority: member, overrides: [{ scope: 'document', parts: { header } }] });
    assert.equal(result.parts.header, '시험섬 · 2099');
    assert.deepEqual(result.partRefs.header, { id: 'part:header-band', version: 2, from: 'skill:other', scope: 'document', template: header.template });
    assert.equal(result.parts.footer, base.parts.footer);
    assert.deepEqual(result.roles, base.roles);
    assert.ok(result.dependencies.some(d => d.kind === 'part' && d.id === 'part:header-band' && d.version === 2 && d.from === 'skill:other'));
});

test('set lock blocks part swaps for members; part version rollback uses stored definitions only', async () => {
    const { resolveChapterSkill, DEFAULT_CHAPTER_SKILL } = await load();
    const swap = [{ scope: 'document', parts: { header: { id: 'part:x', version: 1, template: 'X' } } }];
    const locked = resolveChapterSkill({ fields, authority: { ...member, locks: { set: true } }, overrides: swap });
    assert.equal(locked.partRefs.header.id, 'part:header-basic');
    assert.equal(locked.blocked[0].reason, 'project-lock');
    const base = JSON.parse(JSON.stringify(DEFAULT_CHAPTER_SKILL));
    base.parts.header = { id: 'part:header-basic', version: 3, template: '{현장명} v3' };
    base.partVersions = { header: [{ id: 'part:header-basic', version: 2, template: '{현장명} v2' }] };
    const rolled = resolveChapterSkill({ base, fields, authority: lead, overrides: [{ scope: 'project', parts: { header: { id: 'part:header-basic', version: 2 } } }] });
    assert.equal(rolled.parts.header, '시험섬 v2');
    const missing = resolveChapterSkill({ base, fields, authority: lead, overrides: [{ scope: 'project', parts: { header: { id: 'part:header-basic', version: 1 } } }] });
    assert.equal(missing.parts.header, '시험섬 v3');
    assert.equal(missing.blocked[0].reason, 'part-version-unavailable');
    const clash = resolveChapterSkill({ base, fields, authority: lead, overrides: [{ scope: 'project', parts: { header: { id: 'part:header-basic', version: 2, template: 'overwrite' } } }] });
    assert.equal(clash.parts.header, '시험섬 v3');
    assert.equal(clash.blocked[0].reason, 'part-id-conflict');
});

test('explicit object exceptions need a reason, respect locks and are kept separate from roles', async () => {
    const { resolveChapterSkill } = await load();
    const result = resolveChapterSkill({ authority: { ...member, locks: { roles: ['chapterTitle'] } }, overrides: [
        { scope: 'document', exceptions: [{ objectId: 'obj:p12', role: 'analysis', props: { align: 'LEFT' }, reason: 'list-like table note' }] },
        { scope: 'user', exceptions: [
            { objectId: 'obj:p12', role: 'analysis', props: { align: 'CENTER' }, reason: 'user choice' },
            { objectId: 'obj:p13', role: 'body', props: { sizePt: 11 } },
            { objectId: 'obj:t1', role: 'chapterTitle', props: { sizePt: 20 }, reason: 'x' },
        ] },
    ] });
    assert.deepEqual(result.exceptions, [{ objectId: 'obj:p12', role: 'analysis', props: { align: 'CENTER' }, reason: 'user choice', scope: 'user' }]);
    assert.equal(result.roles.analysis.align, 'JUSTIFY');
    assert.deepEqual(result.blocked.map(b => b.reason), ['exception-reason-required', 'project-lock']);
});

test('page-fit levers, unknown roles, invalid values and inheritance edits are refused', async () => {
    const { resolveChapterSkill } = await load();
    const result = resolveChapterSkill({ authority: lead, overrides: [{ scope: 'project', roles: {
        body: { fillPt: 5, align: 'STRETCH', sizePt: -1, inherits: 'tableBody', charSpacing: -4 },
        footnote: { sizePt: 9 },
    } }] });
    assert.deepEqual(result.blocked.map(b => `${b.target}:${b.reason}`), [
        'roles.body.fillPt:page-fit-forbidden', 'roles.body.align:invalid-value', 'roles.body.sizePt:invalid-value',
        'roles.body.inherits:inheritance-fixed-by-skill', 'roles.body.charSpacing:unsupported-prop', 'roles.footnote:unknown-role',
    ]);
    assert.equal(result.roles.body.align, 'JUSTIFY');
});

test('custom base inheritance cycles and table inheritance from body are reported', async () => {
    const { resolveChapterSkill } = await load();
    const base = { id: 'skill:cyc', version: 1, roles: {
        body: { inherits: 'analysis', align: 'JUSTIFY' }, analysis: { inherits: 'body' }, tableBody: { inherits: 'body' } } };
    const result = resolveChapterSkill({ base });
    assert.ok(result.blocked.some(b => b.reason === 'inheritance-cycle'));
    assert.ok(result.blocked.some(b => b.target === 'roles.tableBody.inherits' && b.reason === 'invalid-inheritance'));
    assert.equal(result.roles.tableBody.sizePt, 10, 'falls back to the default role, not body');
    assert.equal(result.provenance['tableBody.sizePt'], 'default');
});

test('inputs are not mutated and the default skill is frozen', async () => {
    const { resolveChapterSkill, DEFAULT_CHAPTER_SKILL } = await load();
    assert.ok(Object.isFrozen(DEFAULT_CHAPTER_SKILL.roles.body));
    const overrides = [{ scope: 'project', roles: { body: { sizePt: 14 } } }];
    const copy = JSON.stringify(overrides);
    const one = resolveChapterSkill({ authority: lead, overrides, fields });
    const two = resolveChapterSkill({ authority: lead, overrides, fields });
    assert.equal(JSON.stringify(overrides), copy);
    assert.deepEqual(one, two, 'same input and version give the same result');
});

test('rule candidates reject site values, raw text and non-reference evidence', async () => {
    const { createRuleCandidate } = await load();
    const good = { id: 'rule:analysis-justify', kind: 'role-style', role: 'analysis', change: { align: 'JUSTIFY' },
        reason: 'analysis paragraphs read as body', saveScope: 'skill-version', evidence: [{ documentHash: 'sha:abc', objectId: 'obj:p1' }] };
    const ok = createRuleCandidate(good, { fields });
    assert.equal(ok.ok, true);
    assert.equal(ok.candidate.status, 'candidate');
    const leak = createRuleCandidate({ ...good, reason: '시험섬 현장에서 수정' }, { fields });
    assert.deepEqual(leak.rejected, ['site-value-leak']);
    const listed = createRuleCandidate({ ...good, appliesTo: { facility: '가상 배수지 3호' } }, { siteValues: ['배수지 3호'] });
    assert.deepEqual(listed.rejected, ['site-value-leak']);
    const raw = createRuleCandidate({ ...good, text: '원문', evidence: [{ documentHash: 'sha:abc', objectId: 'obj:p1', text: '원문' }] });
    assert.deepEqual(raw.rejected, ['unsupported-key:text', 'evidence-reference-only']);
    assert.ok(createRuleCandidate({ ...good, change: { fillPt: 5 } }).rejected.includes('page-fit-forbidden:fillPt'));
});

test('approval needs host permission and a synthetic regression; rejection is recorded; frequency never promotes', async () => {
    const { createRuleCandidate, createRuleRegistry, addRuleCandidate, decideRule, promoteApprovedRules, DEFAULT_CHAPTER_SKILL } = await load();
    const make = (id, change, count) => createRuleCandidate({ id, kind: 'role-style', role: 'boilerplate', change,
        reason: 'common phrase spacing', saveScope: 'skill-version', count }).candidate;
    let registry = createRuleRegistry();
    registry = addRuleCandidate(registry, make('rule:a', { afterPt: 6 }, 100)).registry;
    registry = addRuleCandidate(registry, make('rule:b', { beforePt: 2 }, 1)).registry;
    assert.equal(addRuleCandidate(registry, make('rule:a', { afterPt: 6 })).reason, 'duplicate-rule');
    assert.equal(promoteApprovedRules(DEFAULT_CHAPTER_SKILL, registry).promoted, false, 'count 100 alone does not promote');
    const regression = { passed: true, synthetic: true, id: 'synthetic:boilerplate' };
    assert.equal(decideRule(registry, { ruleId: 'rule:a', decision: 'approve', authority: member, regression }).reason, 'no-project-permission');
    assert.equal(decideRule(registry, { ruleId: 'rule:a', decision: 'approve', authority: undefined, regression }).reason, 'host-authority-unavailable');
    assert.equal(decideRule(registry, { ruleId: 'rule:a', decision: 'approve', authority: lead }).reason, 'synthetic-regression-required');
    let step = decideRule(registry, { ruleId: 'rule:a', decision: 'approve', authority: lead, regression });
    assert.equal(step.ok, true);
    registry = step.registry;
    step = decideRule(registry, { ruleId: 'rule:b', decision: 'reject', authority: lead });
    registry = step.registry;
    assert.equal(decideRule(registry, { ruleId: 'rule:b', decision: 'approve', authority: lead, regression }).reason, 'already-decided');
    assert.deepEqual(registry.history.map(h => `${h.ruleId}:${h.event}`), ['rule:a:proposed', 'rule:b:proposed', 'rule:a:approved', 'rule:b:rejected']);
    const promoted = promoteApprovedRules(DEFAULT_CHAPTER_SKILL, registry);
    assert.equal(promoted.promoted, true);
    assert.equal(promoted.skill.version, 2);
    assert.equal(promoted.skill.previousVersion, 1);
    assert.deepEqual(promoted.appliedRules, ['rule:a']);
    assert.equal(promoted.skill.roles.boilerplate.afterPt, 6);
    assert.equal(promoted.skill.roles.boilerplate.beforePt, undefined, 'rejected rule not applied');
    assert.equal(DEFAULT_CHAPTER_SKILL.version, 1, 'old version stays for pinned documents');
    assert.equal(promoteApprovedRules(promoted.skill, registry).promoted, false, 'a rule is applied once');
});

test('conflicting approved rules are not applied; promoted version rolls back with a diff', async () => {
    const { createRuleCandidate, createRuleRegistry, addRuleCandidate, decideRule, promoteApprovedRules, rollbackSkill, resolveChapterSkill, DEFAULT_CHAPTER_SKILL } = await load();
    const regression = { passed: true, synthetic: true };
    let registry = createRuleRegistry();
    for (const [id, role, change] of [['r1', 'body', { sizePt: 13 }], ['r2', 'analysis', { indentPt: 4 }], ['r3', 'analysis', { indentPt: 6 }]]) {
        registry = addRuleCandidate(registry, createRuleCandidate({ id, kind: 'role-style', role, change, reason: 'general', saveScope: 'skill-version' }).candidate).registry;
        registry = decideRule(registry, { ruleId: id, decision: 'approve', authority: lead, regression }).registry;
    }
    const promoted = promoteApprovedRules(DEFAULT_CHAPTER_SKILL, registry);
    assert.deepEqual(promoted.appliedRules, ['r1']);
    assert.deepEqual(promoted.conflicts, [{ target: 'analysis.indentPt', rules: ['r2', 'r3'] }]);
    assert.equal(resolveChapterSkill({ base: promoted.skill }).roles.analysis.sizePt, 13, 'inherits the promoted body size');
    const back = rollbackSkill({ versions: [DEFAULT_CHAPTER_SKILL, promoted.skill], current: promoted.skill, version: 1 });
    assert.equal(back.ok, true);
    assert.equal(back.skill.version, 1);
    assert.ok(back.diff.some(d => d.role === 'body' && d.prop === 'sizePt' && d.from === 13 && d.to === 12));
    assert.ok(back.diff.some(d => d.role === 'analysis' && d.prop === 'sizePt'), 'inherited targets are listed as affected');
    assert.equal(rollbackSkill({ versions: [DEFAULT_CHAPTER_SKILL], current: promoted.skill, version: 7 }).reason, 'version-unavailable');
});

test('team chapter assembly checks order, set, odd start, continuity, hashira, toc and references', async () => {
    const { checkChapterAssembly } = await load();
    const projectSet = { id: 'skill:report-default', version: 1 };
    const skill = { ...projectSet };
    const good = [
        { id: 'ch1', number: 1, title: '개요', skill, startPage: 1, pageCount: 4, hashira: '개요', tocTitle: '개요', anchors: ['tbl:1'] },
        { id: 'ch2', number: 2, title: '전기설비', skill, startPage: 5, pageCount: 3, hashira: '전기설비', anchors: ['fig:1'], refs: [{ target: 'tbl:1' }] },
        { id: 'ch3', number: 3, title: '기계설비', skill, startPage: 9, pageCount: 2, hashira: '기계설비', refs: [{ target: 'fig:1' }] },
    ];
    const pass = checkChapterAssembly({ chapters: good, projectSet, book: { oddChapterStart: true, firstPage: 1 } });
    assert.equal(pass.ok, true);
    assert.deepEqual(pass.issues, []);
    assert.deepEqual(pass.unverified, []);
    const bad = [
        good[0],
        { ...good[2], number: 3, startPage: 6, skill: { id: 'skill:report-default', version: 2 }, hashira: '전기설비', reflowConfirmed: false, refs: [{ target: 'fig:9' }] },
        { ...good[1], number: 2, startPage: 11, tocTitle: '전기' },
        { id: 'ch4', number: 2, title: '부록', skill },
    ];
    const fail = checkChapterAssembly({ chapters: bad, projectSet, book: { oddChapterStart: true, firstPage: 1 } });
    assert.equal(fail.ok, false);
    const codes = fail.issues.map(i => `${i.chapterId}:${i.code}:${i.severity}`);
    assert.deepEqual(codes, [
        'ch3:chapter-number-gap:recommended', 'ch3:skill-set-mismatch:required', 'ch3:reflow-check-pending:recommended',
        'ch3:odd-page-start:required', 'ch3:page-continuity:required', 'ch3:hashira-title:required', 'ch3:unresolved-reference:required',
        'ch2:chapter-order:required', 'ch2:page-continuity:required', 'ch2:toc-title:recommended',
        'ch4:duplicate-chapter-number:required',
    ]);
    assert.deepEqual(fail.unverified, [{ chapterId: 'ch4', item: 'pages' }, { chapterId: 'ch4', item: 'hashira' }]);
    const issue = fail.issues.find(i => i.code === 'page-continuity' && i.chapterId === 'ch3');
    assert.deepEqual([issue.stage, issue.objectId, issue.observed, issue.expected, issue.status], ['assembly', 'ch3', 6, 5, 'open']);
});
