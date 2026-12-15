// The PDF writer and fit loop share this policy. Never rewrite imported HWPX
// styles, the generic fitter's inputs or the caller's saved role profile.
export const reproductionLineSpacing = 180;
export const reproductionPitch = size => size * reproductionLineSpacing / 100;

export function reproductionProfile(profile) {
    if (!profile?.roles) return profile;
    // A profile can carry paper geometry and source page/row breaks. Even
    // valid role overrides from an older trial can replace measured runs,
    // stretch table rows or insert paragraph gaps. Keep analyzer data on
    // the plan as the sole source of role formatting during reproduction.
    return {...profile, roles: {}};
}

export function reproductionSpec(spec) {
    // Legacy requests can supply the same overrides outside styleFitProfile.
    const source = {...spec, lineSpacingPercent: reproductionLineSpacing};
    for (const key of ['fontFamily', 'fontSizePt', 'widthPercent', 'spacingPercent']) delete source[key];
    if (source.styleFitProfile) source.styleFitProfile = reproductionProfile(source.styleFitProfile);
    return source;
}
