// Deterministic numeric+unit token extraction and physical-quantity metadata
// shared by reviseAnalyze and reviseReview.

const UNIT_ENTRIES = [
    // Temperature
    { unit: '℃', canonical: '℃', quantity: 'temperature', variantGroup: 'celsius' },
    { unit: '°C', canonical: '℃', quantity: 'temperature', variantGroup: 'celsius' },
    { unit: '℉', canonical: '℉', quantity: 'temperature', variantGroup: 'fahrenheit' },
    { unit: '°F', canonical: '℉', quantity: 'temperature', variantGroup: 'fahrenheit' },
    // Percentage
    { unit: '%', canonical: '%', quantity: 'percent', variantGroup: 'percent' },
    // Voltage
    { unit: 'kV', canonical: 'kV', quantity: 'voltage', variantGroup: 'voltage' },
    { unit: 'mV', canonical: 'mV', quantity: 'voltage', variantGroup: 'voltage' },
    { unit: 'V', canonical: 'V', quantity: 'voltage', variantGroup: 'voltage' },
    // Current
    { unit: 'kA', canonical: 'kA', quantity: 'current', variantGroup: 'current' },
    { unit: 'mA', canonical: 'mA', quantity: 'current', variantGroup: 'current' },
    { unit: 'A', canonical: 'A', quantity: 'current', variantGroup: 'current' },
    // Apparent / reactive / active power & energy
    { unit: 'MVA', canonical: 'MVA', quantity: 'apparentPower', variantGroup: 'apparentPower' },
    { unit: 'kVA', canonical: 'kVA', quantity: 'apparentPower', variantGroup: 'apparentPower' },
    { unit: 'VA', canonical: 'VA', quantity: 'apparentPower', variantGroup: 'apparentPower' },
    { unit: 'Mvar', canonical: 'Mvar', quantity: 'reactivePower', variantGroup: 'reactivePower' },
    { unit: 'kvar', canonical: 'kvar', quantity: 'reactivePower', variantGroup: 'reactivePower' },
    { unit: 'var', canonical: 'var', quantity: 'reactivePower', variantGroup: 'reactivePower' },
    { unit: 'MWh', canonical: 'MWh', quantity: 'energy', variantGroup: 'energy' },
    { unit: 'kWh', canonical: 'kWh', quantity: 'energy', variantGroup: 'energy' },
    { unit: 'Wh', canonical: 'Wh', quantity: 'energy', variantGroup: 'energy' },
    { unit: 'MW', canonical: 'MW', quantity: 'power', variantGroup: 'power' },
    { unit: 'kW', canonical: 'kW', quantity: 'power', variantGroup: 'power' },
    { unit: 'W', canonical: 'W', quantity: 'power', variantGroup: 'power' },
    // Frequency
    { unit: 'MHz', canonical: 'MHz', quantity: 'frequency', variantGroup: 'frequency' },
    { unit: 'kHz', canonical: 'kHz', quantity: 'frequency', variantGroup: 'frequency' },
    { unit: 'Hz', canonical: 'Hz', quantity: 'frequency', variantGroup: 'frequency' },
    // Resistance
    { unit: 'GΩ', canonical: 'GΩ', quantity: 'resistance', variantGroup: 'resistance' },
    { unit: 'MΩ', canonical: 'MΩ', quantity: 'resistance', variantGroup: 'resistance' },
    { unit: 'kΩ', canonical: 'kΩ', quantity: 'resistance', variantGroup: 'resistance' },
    { unit: 'mΩ', canonical: 'mΩ', quantity: 'resistance', variantGroup: 'resistance' },
    { unit: 'Ω', canonical: 'Ω', quantity: 'resistance', variantGroup: 'resistance' },
    { unit: 'Mohm', canonical: 'MΩ', quantity: 'resistance', variantGroup: 'resistance' },
    { unit: 'kohm', canonical: 'kΩ', quantity: 'resistance', variantGroup: 'resistance' },
    { unit: 'ohm', canonical: 'Ω', quantity: 'resistance', variantGroup: 'resistance' },
    // Capacitance
    { unit: 'mF', canonical: 'mF', quantity: 'capacitance', variantGroup: 'capacitance' },
    { unit: 'μF', canonical: 'μF', quantity: 'capacitance', variantGroup: 'capacitance' },
    { unit: 'uF', canonical: 'μF', quantity: 'capacitance', variantGroup: 'capacitance' },
    { unit: 'nF', canonical: 'nF', quantity: 'capacitance', variantGroup: 'capacitance' },
    { unit: 'pF', canonical: 'pF', quantity: 'capacitance', variantGroup: 'capacitance' },
    // Concentration / process
    { unit: 'mg/L', canonical: 'mg/L', quantity: 'concentration', variantGroup: 'concentration' },
    { unit: '㎎/ℓ', canonical: 'mg/L', quantity: 'concentration', variantGroup: 'concentration' },
    { unit: 'ppm', canonical: 'ppm', quantity: 'concentration', variantGroup: 'ppm' },
    { unit: 'ppb', canonical: 'ppb', quantity: 'concentration', variantGroup: 'ppb' },
    // Flow
    { unit: 'm³/일', canonical: 'm³/일', quantity: 'flow', variantGroup: 'flowDay' },
    { unit: 'm3/일', canonical: 'm³/일', quantity: 'flow', variantGroup: 'flowDay' },
    { unit: '㎥/일', canonical: 'm³/일', quantity: 'flow', variantGroup: 'flowDay' },
    { unit: 'm³/hr', canonical: 'm³/h', quantity: 'flow', variantGroup: 'flowHour' },
    { unit: 'm³/h', canonical: 'm³/h', quantity: 'flow', variantGroup: 'flowHour' },
    { unit: '㎥/h', canonical: 'm³/h', quantity: 'flow', variantGroup: 'flowHour' },
    { unit: 'm³/min', canonical: 'm³/min', quantity: 'flow', variantGroup: 'flowMin' },
    { unit: 'L/min', canonical: 'L/min', quantity: 'flow', variantGroup: 'flowLmin' },
    // Pressure & mechanical
    { unit: 'MPa', canonical: 'MPa', quantity: 'pressure', variantGroup: 'pressure' },
    { unit: 'kPa', canonical: 'kPa', quantity: 'pressure', variantGroup: 'pressure' },
    { unit: 'Pa', canonical: 'Pa', quantity: 'pressure', variantGroup: 'pressure' },
    { unit: 'bar', canonical: 'bar', quantity: 'pressure', variantGroup: 'pressureBar' },
    { unit: 'kgf/cm²', canonical: 'kgf/cm²', quantity: 'pressure', variantGroup: 'pressureKgf' },
    { unit: 'kg/cm²', canonical: 'kgf/cm²', quantity: 'pressure', variantGroup: 'pressureKgf' },
    { unit: 'mm/s', canonical: 'mm/s', quantity: 'vibration', variantGroup: 'vibration' },
    { unit: 'rpm', canonical: 'rpm', quantity: 'speed', variantGroup: 'speed' },
    { unit: 'dB', canonical: 'dB', quantity: 'sound', variantGroup: 'sound' },
    { unit: 'lux', canonical: 'lux', quantity: 'illuminance', variantGroup: 'illuminance' },
    { unit: 'lx', canonical: 'lux', quantity: 'illuminance', variantGroup: 'illuminance' },
];

export const UNIT_TABLE = Object.freeze(UNIT_ENTRIES);

const UNIT_BY_LOWER = new Map(UNIT_ENTRIES.map(entry => [entry.unit.toLowerCase(), entry]));

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SORTED_UNITS = [...UNIT_ENTRIES]
    .sort((a, b) => b.unit.length - a.unit.length)
    .map(entry => escapeRegex(entry.unit));

const VALUE_TOKEN_PATTERN = new RegExp(
    `([+−-]?\\d{1,3}(?:,\\d{3})*(?:\\.\\d+)?|[+−-]?\\d+(?:\\.\\d+)?)\\s*(${SORTED_UNITS.join('|')})(?![A-Za-z0-9_])`,
    'gu'
);

const HEADER_UNIT_PATTERN = new RegExp(
    `[(（\\[]\\s*(${SORTED_UNITS.join('|')})\\s*[)）\\]]`,
    'u'
);

const BARE_NUMERIC = /^[+−-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?$|^[+−-]?\d+(?:\.\d+)?$/;

export function lookupUnit(rawUnit) {
    if (typeof rawUnit !== 'string') return null;
    const trimmed = rawUnit.trim().replace(/\s+/g, '');
    return UNIT_BY_LOWER.get(trimmed.toLowerCase()) || null;
}

export function extractUnitFromHeader(headerText) {
    if (!headerText) return null;
    const match = HEADER_UNIT_PATTERN.exec(String(headerText));
    return match ? lookupUnit(match[1]) : null;
}

export function parseNumberText(rawNumber) {
    const normalized = String(rawNumber).trim().replace(/−/g, '-').replace(/,/g, '');
    const value = Number(normalized);
    if (!Number.isFinite(value)) return null;
    const dot = normalized.indexOf('.');
    const precision = dot >= 0 ? normalized.length - dot - 1 : 0;
    return { normalized, value, precision };
}

export function parseValueToken(rawToken) {
    if (typeof rawToken !== 'string') return null;
    const trimmed = rawToken.trim();
    const match = new RegExp(
        `^([+−-]?\\d{1,3}(?:,\\d{3})*(?:\\.\\d+)?|[+−-]?\\d+(?:\\.\\d+)?)\\s*(${SORTED_UNITS.join('|')})$`,
        'u'
    ).exec(trimmed);
    if (!match) return null;
    const num = parseNumberText(match[1]);
    const info = lookupUnit(match[2]);
    if (!num || !info) return null;
    return {
        token: `${match[1].replace(/−/g, '-')} ${match[2]}`,
        raw: trimmed,
        numberText: num.normalized,
        value: num.value,
        precision: num.precision,
        unit: match[2],
        canonicalUnit: info.canonical,
        quantity: info.quantity,
        variantGroup: info.variantGroup,
    };
}

export function extractValueTokenDetails(text) {
    const source = String(text ?? '');
    if (!source) return [];
    const results = [];
    for (const match of source.matchAll(VALUE_TOKEN_PATTERN)) {
        const index = match.index ?? 0;
        const numberPart = match[1];
        const unitPart = match[2];
        const prev = index > 0 ? source[index - 1] : '';
        // Skip identifiers like MCC-2A, TR-1V, B2V, or fractional parts after dot.
        if (/[A-Za-z0-9._]/.test(prev)) continue;
        if (prev === '-' && index >= 2 && /[A-Za-z0-9]/.test(source[index - 2])) continue;
        if ((numberPart.startsWith('-') || numberPart.startsWith('+')) && index > 0 && /[A-Za-z0-9가-힣]/.test(prev)) continue;
        const parsed = parseNumberText(numberPart);
        const info = lookupUnit(unitPart);
        if (!parsed || !info) continue;
        results.push({
            token: `${numberPart.replace(/−/g, '-')} ${unitPart}`,
            raw: match[0],
            index,
            end: index + match[0].length,
            numberText: parsed.normalized,
            value: parsed.value,
            precision: parsed.precision,
            unit: unitPart,
            canonicalUnit: info.canonical,
            quantity: info.quantity,
            variantGroup: info.variantGroup,
        });
    }
    return results;
}

export function extractValueTokens(text) {
    const seen = new Set();
    const tokens = [];
    for (const item of extractValueTokenDetails(text)) {
        if (seen.has(item.token)) continue;
        seen.add(item.token);
        tokens.push(item.token);
    }
    return tokens;
}

export function extractTableValueTokenDetails(table, cellEvidenceFn) {
    const details = [];
    const referenceHeader = /법정|설계|허용|정격|기준(?:치|값|전압|범위)?/;
    const measuredHeader = /실측|측정(?:값|치)?/;
    for (const cell of table.cells || []) {
        const text = String(cell.text ?? '').trim();
        if (!text) continue;
        const ev = cellEvidenceFn ? cellEvidenceFn(cell) : null;
        if (ev?.isHeader) continue;
        const isRefOnly = ev && referenceHeader.test(ev.column || '') && !measuredHeader.test(ev.column || '');
        const explicit = extractValueTokenDetails(text);
        if (explicit.length) {
            for (const item of explicit) {
                details.push({ ...item, fromTable: true, isReferenceCell: Boolean(isRefOnly), column: ev?.column || '', row: cell.row, col: cell.column });
            }
            continue;
        }
        if (isRefOnly) continue;
        if (BARE_NUMERIC.test(text) && ev && !ev.ambiguous) {
            const headerUnit = extractUnitFromHeader(ev.column) || extractUnitFromHeader(ev.row);
            if (!headerUnit) continue;
            const parsed = parseNumberText(text);
            if (!parsed) continue;
            details.push({
                token: `${text.replace(/−/g, '-')} ${headerUnit.unit}`,
                raw: text,
                numberText: parsed.normalized,
                value: parsed.value,
                precision: parsed.precision,
                unit: headerUnit.unit,
                canonicalUnit: headerUnit.canonical,
                quantity: headerUnit.quantity,
                variantGroup: headerUnit.variantGroup,
                fromTable: true,
                isReferenceCell: false,
                column: ev.column || '',
                row: cell.row,
                col: cell.column,
            });
        }
    }
    return details;
}

export function parseEvidenceValues(rawList) {
    if (!Array.isArray(rawList)) return null;
    const entries = [];
    for (const item of rawList) {
        if (typeof item === 'number') {
            if (!Number.isFinite(item)) return null;
            entries.push({ value: item, canonicalUnit: null, numberText: String(item) });
            continue;
        }
        if (typeof item === 'string') {
            const trimmed = item.trim();
            if (!trimmed) continue;
            const parsedToken = parseValueToken(trimmed);
            if (parsedToken) {
                entries.push({
                    value: parsedToken.value,
                    canonicalUnit: parsedToken.canonicalUnit,
                    quantity: parsedToken.quantity,
                    numberText: parsedToken.numberText,
                });
                continue;
            }
            const parsedNum = parseNumberText(trimmed);
            if (parsedNum) {
                entries.push({ value: parsedNum.value, canonicalUnit: null, numberText: parsedNum.normalized });
            }
            continue;
        }
        if (item && typeof item === 'object' && !Array.isArray(item)) {
            const rawVal = item.displayValue ?? item.rawValue ?? item.value;
            const rawUnit = item.unit ?? item.rawUnit ?? '';
            if (rawVal == null) continue;
            const combined = rawUnit ? `${rawVal} ${rawUnit}` : String(rawVal);
            const parsedToken = parseValueToken(combined);
            if (parsedToken) {
                entries.push({
                    value: parsedToken.value,
                    canonicalUnit: parsedToken.canonicalUnit,
                    quantity: parsedToken.quantity,
                    numberText: parsedToken.numberText,
                });
                continue;
            }
            const parsedNum = parseNumberText(String(rawVal));
            if (parsedNum) {
                const u = lookupUnit(String(rawUnit));
                entries.push({
                    value: parsedNum.value,
                    canonicalUnit: u?.canonical ?? null,
                    quantity: u?.quantity ?? null,
                    numberText: parsedNum.normalized,
                });
            }
            continue;
        }
        return null;
    }
    return entries;
}

export function matchesEvidenceValue(tokenDetail, evidenceEntries) {
    if (!evidenceEntries || !tokenDetail) return false;
    return evidenceEntries.some(ev => {
        if (Math.abs(ev.value - tokenDetail.value) > 1e-6) return false;
        if (ev.canonicalUnit && tokenDetail.canonicalUnit) {
            return ev.canonicalUnit === tokenDetail.canonicalUnit;
        }
        return true;
    });
}
