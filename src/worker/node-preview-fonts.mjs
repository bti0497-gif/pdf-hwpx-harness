const hangul = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]/u;
const aliases = new Map([
    ['HY울릉도M', 'HYwulM'], ['HY견고딕', 'HYGothic-Extra'], ['HY헤드라인M', 'HYHeadLine-Medium'],
    ['맑은 고딕', 'Malgun Gothic'], ['함초롬바탕', 'HCR Batang'], ['함초롬돋움', 'HCR Dotum'],
    ['함초롬바탕 확장', 'HCR Batang Ext'], ['함초롬바탕 확장B', 'HCR Batang ExtB'],
    ['바탕', 'Batang'], ['돋움', 'Dotum'], ['굴림', 'Gulim'], ['궁서', 'Gungsuh'],
    ['나눔고딕', 'NanumGothic'], ['나눔명조', 'NanumMyeongjo'],
]);
const koreanFamily = /^(?:HYwul[MB]|HYGothic-Extra|HYHeadLine-Medium)$|malgun|(?:noto |source han ).*(?:\bkr\b|\bkorean\b|\bk\b)|hcr |batang|dotum|gulim|gungsuh|kopub|nanum|pretendard/i;
const fallbackFamilies = ['Malgun Gothic', 'Noto Sans CJK KR', 'Noto Sans KR', 'HCR Batang', 'Batang'];
const unquote = value => value.replace(/&apos;|&#39;|&quot;|&#34;/g, '').replace(/&amp;/g, '&').replace(/^["']|["']$/g, '').trim();
const escapeAttribute = value => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// RHWP emits these rules when a package embeds a font. Preview uses installed
// fonts and does not pass package fonts or CSS to the SVG decoder.
export function stripEmbeddedPreviewFontFaces(svg) {
    const rule = /@font-face\s*\{\s*font-family:\s*"[^"\\<>\x00-\x1f]{1,160}";\s*src:\s*url\("data:font\/ttf;base64,[A-Za-z0-9+/]+={0,2}"\)\s*format\("truetype"\);\s*\}/g;
    return svg.replace(/<style>([\s\S]*?)<\/style>/g, (block,css) => {
        const remaining = css.replace(rule,'');
        return remaining !== css && remaining.trim() === '' ? '' : block;
    });
}

// The canvas SVG decoder uses the first available family without per-glyph fallback.
// Keep each glyph's position and attributes, and give Korean glyphs one installed face.
export function resolvePreviewFonts(svg, families) {
    const installed = new Map(families.map(({family}) => [family.toLowerCase(), family]));
    const find = name => installed.get((aliases.get(name) ?? name).toLowerCase());
    const supportsHangul = face => face && (hangul.test(face) || koreanFamily.test(face));
    const fallback = fallbackFamilies.map(find).find(Boolean);
    return svg.replace(/(<text\b[^<>]*?\s)font-family=(["'])(.*?)\2([^<>]*>)([^<>]+)(?=<\/text>)/g,
        (original, start, _quote, list, end, text) => {
            const requested = list.split(',').map(unquote);
            const primary = find(requested[0]);
            const face = hangul.test(text)
                ? requested.map(find).find(supportsHangul) ?? fallback
                : aliases.has(requested[0]) ? primary : null;
            return face ? `${start}font-family="${escapeAttribute(face)}"${end}${text}` : original;
        });
}
