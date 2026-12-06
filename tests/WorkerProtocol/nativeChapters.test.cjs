const {test} = require('node:test');
const assert = require('node:assert/strict');

test('a single electrical chapter can be divided by major headings while minor headings, table cells and TOC entries stay in their owner', async () => {
    const {buildWorkflowAnalysis} = await import('../../src/engine/workflowAnalysis.js');
    const source = ['제5장 전기분야', '5.1 전력 사용 .......... 10', '5.1 전력 사용', '5.1.1 계측 지점',
        '5.2 전력 품질', '전압 분석 결과', '제8장 셀 문구'];
    const paragraphs = source.map((text, index) => ({id: 'p' + index, index, textSlots: [{text}],
        anchor: {section: 'Contents/section0.xml'}, area: 'body', tableId: index === 6 ? 'tbl' : null}));
    const result = buildWorkflowAnalysis({material: {sha256: 'a'.repeat(64)}, projectId: 'project:synthetic',
        document: {format: 'hwpx', paragraphs, tables: []}});
    assert.deepEqual(result.chapters.map(row => row.title), ['제5장 전기분야 · 도입부', '5.1 전력 사용', '5.2 전력 품질']);
    assert.ok(result.chapters.every(row => row.discipline === 'electrical'));
    assert.deepEqual(result.chapters[2].paragraphScope.map(p => p.index), [4, 5, 6]);
});

test('a repeated chapter title has its own divider scope and the body retains its cells and evidence', async () => {
    const {buildWorkflowAnalysis} = await import('../../src/engine/workflowAnalysis.js');
    const source = ['제5장 전 기 분 야','제5장 전기분야','제6장에서 비교한다.','22.9 kV로 측정되었다.',
        '3.1 전압 분석 결과','정기적으로 전압을 점검한다.','측정 전압 224 V는 양호하다.',''];
    const paragraphs = source.map((text,index) => ({id:'p'+index,index,area:'body',anchor:{section:'s'},textSlots:[{text}],
        tableId:index===7?'t':null}));
    const matrix = [['번호','전압(V)','허용 기준','기타','판정'],['1','224','230','77','양호']];
    const cells = matrix.flatMap((values,row)=>values.map((text,column)=>({row,column,id:`c${row}${column}`,text})));
    const a = buildWorkflowAnalysis({material:{sha256:'a'.repeat(64)},projectId:'test',
        document:{format:'hwpx',paragraphs,tables:[{id:'t',cells}]}});
    assert.deepEqual(a.chapters.map(c=>c.partRole),['divider','bodyAfterDivider']);
    assert.deepEqual(a.chapters[0].paragraphScope.map(p=>p.index),[0]);
    assert.deepEqual(a.chapters[1].paragraphScope.map(p=>p.index),[1,2,3,4,5,6,7]);
    const rows = new Map(a.sections.map(r=>[r.id,r]));
    assert.equal(rows.get('p3').formatRole,'body');
    assert.equal(rows.get('p4').contentRole,'heading');
    assert.equal(rows.get('p5').contentRole,'management');
    assert.equal(rows.get('p6').contentRole,'diagnosis');
    assert.match(rows.get('c11').dataEvidence,/2행 2열 · 전압\(V\)/);
    assert.equal(rows.get('c14').contentRole,'diagnosis');
    assert.match(rows.get('c13').uncertainEvidence,/2행 4열/);
    assert.deepEqual(a.sections.filter(r=>r.dataEvidence).map(r=>r.id),['p3','p6','c11']);
    assert.ok(a.inventory.items.some(r=>r.id==='c11' && r.target.cellId==='c11'));
    const separated = [...paragraphs];
    separated.splice(1, 0, {id:'other',textSlots:[{text:'별도 사업장에 대한 진단 본문이다.'}],area:'body'});
    const other = buildWorkflowAnalysis({material:{sha256:'a'.repeat(64)},projectId:'test',
        document:{format:'hwpx',paragraphs:separated,tables:[]}});
    assert.equal(other.chapters.filter(c=>c.number===5).length,2);
    const shared = paragraphs.map((p,i)=>i<2 ? {...p,rootParagraphIndex:0} : p);
    const anchored = buildWorkflowAnalysis({material:{sha256:'a'.repeat(64)},projectId:'test',
        document:{format:'hwpx',paragraphs:shared,tables:[{id:'t',cells}]}});
    assert.equal(anchored.chapters.length,1);
    assert.equal(anchored.chapters[0].repeatedHeading,true);
});

test('an embedded matrix uses the nearest analyte row and leaves a value spanning two analytes for review', async () => {
    const {classifyContent,tableEvidence} = await import('../../src/engine/contentClassification.js');
    const cells = [[0,0,1,'시설명'],[0,1,3,'처리시설'],[1,0,1,'수질'],[1,1,1,'BOD'],[1,2,1,'SS'],[1,3,1,'TOC'],
        [2,0,1,'법정 기준'],[2,1,1,'30'],[3,0,1,'방류수'],[3,1,1,'0.8'],[3,2,2,'0.9']]
        .map(([row,column,colSpan,text])=>({row,column,colSpan,text}));
    const evidence = tableEvidence({cells});
    const classify = cell => classifyContent(cell.text, 'tableBody', evidence(cell));
    assert.equal(classify(cells[7]).dataEvidence,undefined);
    assert.match(classify(cells[9]).dataEvidence,/BOD/);
    assert.equal(classify(cells[10]).dataEvidence,undefined);
    assert.ok(classify(cells[10]).uncertainEvidence);
});
