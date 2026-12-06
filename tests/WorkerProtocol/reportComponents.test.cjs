const test = require('node:test');
const assert = require('node:assert/strict');
const {strFromU8, strToU8} = require('fflate');
const root = '../../src/engine/';

async function fixture(externalCaption = false) {
    const {packHwpxPackage, indexHwpxSection, readHwpxPackage} = await import(root + 'hwpxPackage.js');
    const {reportComponentSummaries, openReportComponent, editReportComponent} = await import(root + 'reportComponents.js');
    const {engineHash} = await import(root + 'engineContract.js');
    const section = 'Contents/section0.xml', next = 'Contents/section1.xml';
    const markup = `<hs:sec xmlns:hs="urn:section" xmlns:hp="urn:paragraph">
        <hp:p><hp:run><hp:secPr><hp:startNum page="1" pic="1"/></hp:secPr>
        <hp:ctrl><hp:header applyPageType="ODD"><hp:subList>
          <hp:p><hp:run><hp:t>반복 문구</hp:t></hp:run></hp:p>
          <hp:p><hp:run><hp:rect><hp:drawText><hp:subList>
            <hp:p><hp:run charPrIDRef="1"><hp:t>시설</hp:t></hp:run><hp:run charPrIDRef="2"><hp:t>명</hp:t></hp:run></hp:p>
          </hp:subList></hp:drawText></hp:rect></hp:run></hp:p>
        </hp:subList></hp:header></hp:ctrl>
        <hp:ctrl><hp:footer applyPageType="BOTH"><hp:subList>
          <hp:p><hp:run><hp:t>반복 문구</hp:t><hp:ctrl><hp:autoNum num="1" numType="PAGE">
            <hp:autoNumFormat type="DIGIT" prefixChar="[" suffixChar="]"/>
          </hp:autoNum></hp:ctrl><hp:t>끝</hp:t></hp:run></hp:p>
        </hp:subList></hp:footer></hp:ctrl></hp:run></hp:p>
        ${externalCaption ? '<hp:p><hp:run><hp:t>표 5-3 전력품질</hp:t></hp:run></hp:p>' : ''}
        <hp:p><hp:run><hp:tbl rowCnt="2" colCnt="2">
          ${externalCaption ? '' : '<hp:caption><hp:subList><hp:p><hp:run><hp:t>표 1 시설</hp:t></hp:run></hp:p></hp:subList></hp:caption>'}
          <hp:tr><hp:tc><hp:subList><hp:p><hp:run charPrIDRef="3"><hp:t>반복 문구</hp:t></hp:run></hp:p></hp:subList>
            <hp:cellAddr rowAddr="0" colAddr="0"/><hp:cellSpan rowSpan="1" colSpan="2"/>
          </hp:tc></hp:tr>
          <hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t/></hp:run></hp:p></hp:subList>
            <hp:cellAddr rowAddr="1" colAddr="0"/><hp:cellSpan rowSpan="1" colSpan="1"/>
          </hp:tc><hp:tc><hp:subList><hp:p><hp:run><hp:t>다른 값</hp:t></hp:run></hp:p></hp:subList>
            <hp:cellAddr rowAddr="1" colAddr="1"/><hp:cellSpan rowSpan="1" colSpan="1"/>
          </hp:tc></hp:tr>
        </hp:tbl></hp:run></hp:p>
        <hp:p><hp:run><hp:t>측정 전압은 221 V였다.</hp:t></hp:run></hp:p>
        <hp:p><hp:run><hp:t>제6장 기계분야</hp:t></hp:run></hp:p>
        <hp:p><hp:run><hp:t>다른 장의 본문</hp:t></hp:run></hp:p>
    </hs:sec>`;
    const metadata = strToU8(JSON.stringify({sections: [{section, sourcePage: 4, sourcePages: [4,5]}]}));
    const bytes = packHwpxPackage({[section]: strToU8(markup), [next]: strToU8(markup), 'Contents/harness-source.json': metadata,
        'BinData/photo.png': Uint8Array.from([1, 2, 3, 4])});
    const sha = await engineHash(bytes);
    const rows = reportComponentSummaries(indexHwpxSection(markup, section), section, [4,5]);
    const open = row => openReportComponent(bytes, sha, section, row.id);
    const apply = (row, fields) => editReportComponent(bytes, sha, {section, id: row.id, sourceSha256: sha, fields});
    return {rows, markup, section, next, bytes, sha, open, apply, readHwpxPackage};
}

test('the inventory links real furniture, visible numbering, a running-heading frame and a merged table to their section', async () => {
    const {rows, open} = await fixture();
    assert.deepEqual(rows.map(item => item.kind), ['pageNumber','header','running','footer','pageNumber','table']);
    assert.match(rows[1].scope, /구역 1 · 원본 PDF 4–5쪽 · 홀수 쪽/);
    assert.equal(open(rows[2]).fields[0].value, '시설명');
    assert.equal(open(rows[2]).fields.length, 1);
    assert.deepEqual(open(rows[3]).fields.map(field => field.value), ['반복 문구', '끝']);
    const table = open(rows.at(-1));
    assert.deepEqual([table.rows, table.columns], [2, 2]);
    assert.equal(table.cells[0].columnSpan, 2);
    assert.equal(table.fields[0].value, '표 1 시설');
    assert.equal(table.cells[1].fields[0].value, '');
});

test('editing a running heading retains the unchanged spans and separate styles in the native paragraph', async () => {
    const {rows, apply, open, readHwpxPackage, section} = await fixture();
    const running = rows.find(row => row.kind === 'running');
    const [field] = open(running).fields;
    const result = await apply(running, [{id: field.id, expected: field.value, value: '시설 구분 명'}]);
    const xml = strFromU8(readHwpxPackage(result.bytes)[section]);
    assert.match(xml, /charPrIDRef="1"><hp:t>시설<\/hp:t><\/hp:run><hp:run charPrIDRef="2"><hp:t> 구분 명<\/hp:t>/);
});

test('only the selected table accepts edits, and stale or cross-component fields cannot be applied', async () => {
    const {rows, open, apply, readHwpxPackage, section, next, markup} = await fixture();
    const table = rows.at(-1), head = open(rows[1]).fields[0], [cell, empty] = open(table).cells.map(c => c.fields[0]);
    await assert.rejects(apply(table, [{id: head.id, expected: head.value, value: '다시'}]));
    await assert.rejects(apply(table, [{id: cell.id, expected: '늦은 변경', value: '다시'}]));
    const result = await apply(table, [{id: cell.id, expected: cell.value, value: '변경한 셀'},
        {id: empty.id, expected: '', value: '새 값'}]);
    const entries = readHwpxPackage(result.bytes), xml = strFromU8(entries[section]);
    assert.match(xml, /charPrIDRef="3"><hp:t>변경한 셀<\/hp:t>/);
    assert.match(xml, /<hp:t>새 값<\/hp:t>/);
    assert.equal(xml.match(/반복 문구/g).length, 2);
    assert.match(xml, /rowSpan="1" colSpan="2"/);
    assert.equal(strFromU8(entries[next]), markup);
    assert.deepEqual([...entries['BinData/photo.png']], [1,2,3,4]);
});

test('one table edit binds an external caption, measurement and nearby body text to the selected section', async () => {
    const {rows, open, apply, readHwpxPackage, section, next, markup} = await fixture(true);
    const table = rows.at(-1), draft = open(table);
    assert.equal(draft.fields[0].value, '표 5-3 전력품질');
    assert.deepEqual(draft.related.map(f => f.value), ['측정 전압은 221 V였다.']);
    const edits = [draft.fields[0], draft.cells.at(-1).fields[0], draft.related[0]]
        .map((field, i) => ({id: field.id, expected: field.value, value: ['표 5-3 측정 결과', '224 V', '측정 전압은 224 V였다.'][i]}));
    await assert.rejects(apply(table, [{...edits[2], id: edits[2].id.replace(section, next)}]));
    const saved = readHwpxPackage((await apply(table, edits)).bytes);
    for (const change of edits) assert.ok(strFromU8(saved[section]).includes(change.value));
    assert.equal(strFromU8(saved[next]), markup);
});

test('page fields retain automatic numbering when formatting changes and require exact source bytes', async () => {
    const {rows, apply, open, readHwpxPackage, section} = await fixture();
    const number = rows.filter(row => row.kind === 'pageNumber').at(-1);
    const [format, prefix] = open(number).fields;
    await assert.rejects(apply(number, [{id: format.id, expected: format.value, value: 'UNKNOWN'}]));
    const result = await apply(number, [{id: format.id, expected: format.value, value: 'ROMAN_SMALL'},
        {id: prefix.id, expected: prefix.value, value: '<'}]);
    const xml = strFromU8(readHwpxPackage(result.bytes)[section]);
    assert.match(xml, /numType="PAGE"/);
    assert.match(xml, /type="ROMAN_SMALL" prefixChar="&lt;" suffixChar="\]"/);
    const {editReportComponent} = await import(root + 'reportComponents.js');
    const stale = 'e'.repeat(64);
    await assert.rejects(editReportComponent(result.bytes, stale, {
        section, id: number.id, sourceSha256: stale, fields: [{id: format.id, expected: 'ROMAN_SMALL', value: 'DIGIT'}]
    }));
});
