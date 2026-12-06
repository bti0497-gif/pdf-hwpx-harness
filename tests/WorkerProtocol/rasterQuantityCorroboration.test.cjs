const test = require('node:test');
const assert = require('node:assert/strict');
const report = '../../src/engine/';

function table(id, symbol, values) {
    return {id, cells: values.flatMap((value, column) => [
        {row: 0, column, colSpan: 1, text: `Usage (${symbol})`},
        {row: 1, column, colSpan: 1, text: value}
    ])};
}

function line(text, top = 110) {
    return {text, bbox: [60, top, 380, top + 12], rasterSourceIds: [`strip-${top}`],
        runs: [{text, style: {size: 10, widthPercent: 95}}]};
}

test('native table row corroborates damaged OCR units only with distinct repeated quantities', async () => {
    const {nativeUnitRows, corroborateRasterUnits} = await import(report + 'pdfRasterUnits.js');
    const reading = [line('2,017[k\u2167J/\uC6D4], 3,041[k\u2165W\uC6D4]'),
        line('4,083[k\u2167\uAC00/\uC6D4], 997[kW/\uC6D4]', 131)];
    const measurements = () => ({widthPercent: 96});
    const values = ['2017', '3041', '4083'];
    const rows = nativeUnitRows([table('nearby', 'kWh', values)]);
    assert.equal(corroborateRasterUnits([line('4,083[k\u2167\uAC00/\uC6D4]')], rows, measurements).length, 0);
    assert.equal(corroborateRasterUnits(reading, [...rows, ...nativeUnitRows([table('other', 'kV', values)])], measurements).length, 0);

    const evidence = corroborateRasterUnits(reading, rows, measurements);
    assert.deepEqual(reading.map(row => row.text), ['2,017[kWh/\uC6D4], 3,041[kWh/\uC6D4]', '4,083[kWh/\uC6D4], 997[kW/\uC6D4]']);
    assert.equal(evidence.length, 3);
    assert(evidence.every(item => item.tableId === 'nearby'));
    assert(reading.every(row => row.runs[0].text === row.text && row.runs[0].style.widthPercent === 96));
});

test('only multirow numeric scales keep their measured line positions in parallel tables', async () => {
    const {cellHasNumericScale} = await import(report + 'pdfTableFlow.js');
    const values = ['40', '32', '22.4', '1.12'];
    const scale = {rowSpan: 4, bbox: [10, 50, 40, 110], text: values.join('\n'),
        lines: values.map((text, index) => ({text, size: 10, baseline: 60 + index * 12}))};
    assert.equal(cellHasNumericScale(scale), true);
    assert.equal(cellHasNumericScale({...scale, rowSpan: 1}), false);
    assert.equal(cellHasNumericScale({...scale, lines: [...scale.lines, {text: 'Other'}]}), false);
});

test('a tied OCR unit repair proves the exact saved text change', async () => {
    const {zipSync,strToU8}=require('fflate');
    const {countEquivalentRasterUnitRepairs}=await import('../../src/worker/node-raster-unit-repair.mjs');
    const source={sha256:'a'.repeat(64)};
    const priorText='k\u2167\uAC00/\uC6D4', text='kWh/\uC6D4';
    const repair={page:2,priorText,text,tableId:'witness-table',sourceImageIds:['strip']};
    const packageWithUnits=(content,unitRepairs,reference=source)=>zipSync({
        'Contents/section0.xml':strToU8(`<sec><p id="1"><run><t>${content}</t></run></p></sec>`),
        'Contents/harness-source.json':strToU8(JSON.stringify({source:reference,rasterOcr:{unitRepairs}}))
    });
    const previous=packageWithUnits(`5,741[${priorText}] 3 units`,[]);
    const current=packageWithUnits(`5,741[${text}] 3 units`,[repair]);
    assert.equal(countEquivalentRasterUnitRepairs(previous,current),1);
    assert.equal(countEquivalentRasterUnitRepairs(current,current),0);
    assert.equal(countEquivalentRasterUnitRepairs(previous,packageWithUnits(`5,714[${text}] 3 units`,[repair])),0);
    assert.equal(countEquivalentRasterUnitRepairs(previous,packageWithUnits(`5,741[${text}] 3 units`,[repair],{sha256:'b'.repeat(64)})),0);
});

test('OCR bracket aliases are repaired only around a numeric quantity and a complete known unit', async () => {
    const {recognizeUnitBrackets}=await import(report+'pdfRasterUnits.js');
    const reading=recognizeUnitBrackets('8.40CkVARI, 7［m³l, 19[kVA], 3CXL, 2CkW1 and 6CkWhIextra');
    assert.equal(reading.text,'8.40[kVAR], 7[m³], 19[kVA], 3CXL, 2CkW1 and 6CkWhIextra');
    assert.deepEqual(reading.changes.map(change=>[change.before,change.after]),[['CkVARI','[kVAR]'],['［m³l','[m³]']]);
});

test('a missing sentence period requires an independently matched reading of the line end', async () => {
    const {terminalPeriodCandidate,corroborateTerminalPeriod}=await import(report+'pdfRasterUnits.js');
    const line='최근 기술 검토 결과는 기록의 내용과 같다';
    const witness={text:'결 과 는 기 록 의 내 용 과 같 다.',confidence:93};
    assert.equal(terminalPeriodCandidate(line),true);
    assert.equal(corroborateTerminalPeriod(line,witness).after.endsWith('같다.'),true);
    assert.equal(corroborateTerminalPeriod(line,{...witness,confidence:65}),null);
    assert.equal(corroborateTerminalPeriod(line,{...witness,text:'최근 기록의 수준과 같다.'}),null);
    assert.equal(corroborateTerminalPeriod(line+'.',witness),null);
});
