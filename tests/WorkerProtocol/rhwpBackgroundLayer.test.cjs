const test = require('node:test');
const assert = require('node:assert/strict');

test('RHWP preview paints an identified behind-text fill before covered body glyphs', async () => {
    const {correctPreviewBackground} = await import('../../src/worker/node-preview-background.mjs');
    const first = '<text x="25" y="33" font-size="10">editable formula</text>';
    const fill = '<rect x="20.03" y="21" width="180.02" height="22" fill="#d4d4d4"/>';
    const foreground = '<rect x="20" y="21" width="180" height="22" fill="#ff0000"/>';
    const svg = `<svg><g clip-path="url(#body-clip-1)">${first}${fill}${foreground}</g></svg>`;
    const document = {
        getPageControlLayout: () => JSON.stringify({controls: [{
            type: 'shape', plane: 2, x: 20, y: 21, w: 180, h: 22, secIdx: 0, paraIdx: 2, controlIdx: 0
        }]}),
        getShapeProperties: () => JSON.stringify({
            textWrap: 'BehindText', vertRelTo: 'Para', fillType: 'solid', fillBgColor: 0xd4d4d4, rotationAngle: 0
        })
    };
    assert.equal(correctPreviewBackground(svg, document, 0),
        `<svg><g clip-path="url(#body-clip-1)">${fill}${first}${foreground}</g></svg>`);
    assert.equal(correctPreviewBackground(svg.replace(fill, fill + fill), document, 0), svg.replace(fill, fill + fill));
});
