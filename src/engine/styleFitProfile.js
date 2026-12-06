import {typographyRoles} from './paragraphRole.js';

export const STYLE_FIT_SCHEMA = 'style-fit/1';

const roleNumbers = {
    fontSize: [4, 144], ratio: [50, 200], spacing: [-50, 50], lineSpacing: [50, 400],
    spaceBefore: [0, 144], spaceAfter: [0, 144], indent: [-144, 144],
    rowHeightScale: [0.5, 2], captionGap: [0, 72], flowSpacingScale: [0.9, 1.1],
    gapBeforeAdjustment: [-4, 4], gapAfterAdjustment: [0, 4]
};
const pageNumbers = {width: [144, 2400], height: [144, 2400], headerOffset: [0, 240], footerOffset: [0, 240], openingHeaderOffset: [0, 240]};
const marginNumbers = {top: [0, 288], bottom: [0, 288], left: [0, 288], right: [0, 288]};

function record(value, keys, path) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some(key => !keys.includes(key))) throw new Error(`Invalid style fit profile: ${path}`);
}

function numbers(values, bounds, path) {
    for (const [key, [min, max]] of Object.entries(bounds)) {
        if (Object.hasOwn(values, key) && (!Number.isFinite(values[key]) || values[key] < min || values[key] > max ||
            (['ratio', 'spacing', 'lineSpacing'].includes(key) && !Number.isInteger(values[key]))))
            throw new Error(`Invalid style fit profile: ${path}.${key}`);
    }
}

export function validateStyleFitProfile(profile) {
    record(profile, ['schema', 'page', 'roles', 'pageStartClearance', 'keepOcrRowBreaks', 'preserveSourcePageStarts'], 'profile');
    if (profile.schema !== STYLE_FIT_SCHEMA) throw new Error('Unsupported style fit profile schema');
    if (Object.hasOwn(profile, 'pageStartClearance') && typeof profile.pageStartClearance !== 'boolean')
        throw new Error('Invalid style fit profile: pageStartClearance');
    if (Object.hasOwn(profile, 'keepOcrRowBreaks') && typeof profile.keepOcrRowBreaks !== 'boolean')
        throw new Error('Invalid style fit profile: keepOcrRowBreaks');
    if (Object.hasOwn(profile, 'preserveSourcePageStarts') && typeof profile.preserveSourcePageStarts !== 'boolean')
        throw new Error('Invalid style fit profile: preserveSourcePageStarts');
    if (Object.hasOwn(profile, 'page')) {
        record(profile.page, [...Object.keys(pageNumbers), 'margins'], 'page');
        numbers(profile.page, pageNumbers, 'page');
        if (Object.hasOwn(profile.page, 'margins')) {
            const {margins} = profile.page;
            record(margins, Object.keys(marginNumbers), 'page.margins');
            numbers(margins, marginNumbers, 'page.margins');
            if ((margins.left ?? 0) + (margins.right ?? 0) > (profile.page.width ?? Infinity) - 85 ||
                (margins.top ?? 0) + (margins.bottom ?? 0) > (profile.page.height ?? Infinity) - 114)
                throw new Error('Style fit margins leave insufficient space for the body');
        }
    }
    if (Object.hasOwn(profile, 'roles')) {
        record(profile.roles, typographyRoles, 'roles');
        for (const [role, values] of Object.entries(profile.roles)) {
            record(values, [...Object.keys(roleNumbers), 'fontFamily', 'bold', 'preserveLeadingAtPageStart', 'printCompatibleTracking'], `roles.${role}`);
            numbers(values, roleNumbers, `roles.${role}`);
            if (Object.hasOwn(values, 'bold') && typeof values.bold !== 'boolean' ||
                Object.hasOwn(values, 'fontFamily') && (typeof values.fontFamily !== 'string' ||
                    !values.fontFamily.trim() || values.fontFamily.length > 100 || /[\p{C}<>]/u.test(values.fontFamily)) ||
                Object.hasOwn(values, 'rowHeightScale') && role !== 'tableBody' ||
                Object.hasOwn(values,'printCompatibleTracking') && (role!=='body'||typeof values.printCompatibleTracking!=='boolean') ||
                Object.hasOwn(values, 'captionGap') && !['caption', 'tableCaption'].includes(role) ||
                Object.hasOwn(values, 'flowSpacingScale') && role !== 'body' ||
                Object.hasOwn(values,'gapBeforeAdjustment') && !['body','majorHeading','subheading','tableBody'].includes(role) ||
                Object.hasOwn(values,'gapAfterAdjustment') && !['majorHeading','subheading','tableBody'].includes(role) ||
                Object.hasOwn(values,'gapBeforeAdjustment') && Object.hasOwn(values,'spaceBefore') ||
                role==='body' && Object.hasOwn(values,'gapBeforeAdjustment') && Object.hasOwn(values,'spaceAfter') ||
                Object.hasOwn(values,'gapAfterAdjustment') && Object.hasOwn(values,'spaceAfter') ||
                Object.hasOwn(values,'preserveLeadingAtPageStart') &&
                    (!['majorHeading','subheading'].includes(role)||typeof values.preserveLeadingAtPageStart!=='boolean'))
                throw new Error(`Invalid style fit profile: roles.${role}`);
        }
    }
    return profile;
}
