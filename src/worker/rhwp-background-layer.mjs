// RHWP 0.8.7 can emit a paragraph-anchored behind-text fill after the body glyphs.
// Only move a solid rectangle matched to a unique native shape and covered text.
export function behindTextFills(doc, page) {
    const {controls} = JSON.parse(doc.getPageControlLayout(page));
    const fills = [];
    for (const {type, plane, x, y, w, h, secIdx, paraIdx, controlIdx, cellPath} of controls) {
        if (type !== 'shape' || plane !== 2 || cellPath?.length || w <= 0 || h <= 0) continue;
        let shape;
        try { shape = JSON.parse(doc.getShapeProperties(secIdx, paraIdx, controlIdx)); }
        catch { continue; }
        if (shape.textWrap !== 'BehindText' || shape.vertRelTo !== 'Para' || shape.fillType !== 'solid' ||
            shape.rotationAngle !== 0 || shape.horzFlip || shape.vertFlip || shape.hasCaption) continue;
        const color = shape.fillBgColor;
        const rgb = [color & 255, color >> 8 & 255, color >> 16 & 255].map(n => n.toString(16).padStart(2,'0')).join('');
        fills.push({box: [x,y,w,h], fill: '#' + rgb});
    }
    return fills;
}

const textPosition = attrs => {
    if (!attrs.transform && attrs.x != null && attrs.y != null) return [Number(attrs.x),Number(attrs.y)];
    const match = /^translate\(([-.\d]+)[, ]+([-.\d]+)\)(?: scale\([-.\d]+[, ]+[-.\d]+\))?$/.exec(attrs.transform ?? '');
    return match ? [Number(match[1]),Number(match[2])] : [];
};

export function backgroundLayerMoves(nodes, fills) {
    const inBody = node => /^url\(#body-clip-\d+\)$/.test(node.parent?.attrs['clip-path'] ?? '');
    const body = nodes.filter(inBody);
    const rects = body.filter(node => node.name === 'rect' && !node.attrs.transform);
    const positions = new Map(body.map((node,index) => [node,index]));
    const moves = [];
    for (const {box, fill} of fills) {
        const candidates = rects.filter(({attrs}) => attrs.fill?.toLowerCase() === fill &&
            ['x','y','width','height'].every((name,i) => attrs[name] != null && Math.abs(Number(attrs[name])-box[i]) < .11));
        if (candidates.length !== 1) continue;
        const [rect] = candidates;
        const [left,top,width,height] = box;
        const before = body.find(node => {
            if (node.parent !== rect.parent || node.name !== 'text' || positions.get(node) >= positions.get(rect)) return false;
            const [x,y] = textPosition(node.attrs);
            return x >= left && x < left+width && y > top && y < top+height;
        });
        if (before) moves.push({rect,before});
    }
    return moves.filter(move => moves.filter(other => other.rect === move.rect).length === 1);
}
