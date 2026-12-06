const numberText=/^\d[\d,]*(?:\.\d+)?$/u;
const quantity=/(\d[\d,]*(?:\.\d+)?)\s*\[([^\]\r\n]{2,20})\]/gu;
const unitSymbol=/^[A-Za-zµμ][A-Za-zµμ²³0-9]{0,9}$/u;
const damaged=/[\p{Script=Hangul}\u2160-\u2188]/u;
const number=text=>text.replaceAll(',','');

// Both the quantity and the complete unit must be visible. Accept only bracket
// lookalikes around known unit expressions, and never treat a digit as a bracket.
const dictionary=new Map(['W','kW','MW','Wh','kWh','MWh','VA','kVA','var','kvar','VAR','kVAR','V','kV','A','mA','Hz','kHz',
    '%','‰','원','원/월','원/일','원/년','m','mm','cm','m²','m³','m³/일','m³/h','L','L/min','kg','mg/L','kPa','MPa','℃','ppm','NTU']
    .map(unit=>[unit,unit]));
for(const [alias,unit] of [['㎥','m³'],['㎥/일','m³/일'],['㎡','m²'],['㎾','kW']])dictionary.set(alias,unit);
const escaped=value=>value.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
const units=[...dictionary.keys()].sort((a,b)=>b.length-a.length).map(escaped).join('|');
const unitBrackets=new RegExp(`(?<![\\p{Letter}\\d.,])(-?\\d+(?:,\\d{3})*(?:\\.\\d+)?)([ \\t]*)([\\[［C])(${units})([\\]］Il|])(?![\\p{Script=Latin}\\d])`,'gu');

export function recognizeUnitBrackets(text){
    const changes=[];
    const output=text.replace(unitBrackets,(full,value,space,open,unit,close)=>{
        if(open==='['&&close===']')return full;
        const before=open+unit+close,after=`[${dictionary.get(unit)}]`;
        changes.push({before,after,priorText:before,text:after,reasons:['ocr-unit-brackets']});
        return value+space+after;
    });
    return {text:output,changes};
}

const normalized=text=>text.normalize('NFC').replace(/\s/gu,'');
export const terminalPeriodCandidate=text=>/[가-힣]다$/u.test(text)&&normalized(text).length>=12;
export function corroborateTerminalPeriod(text,reading){
    if(!terminalPeriodCandidate(text)||!(reading?.confidence>=85))return null;
    const tail=normalized(text).slice(-10);
    const independent=normalized(reading.text);
    if(!independent.endsWith(tail+'.'))return null;
    const before=normalized(text).slice(-28),after=before+'.';
    return {before,after,text:after,priorText:before,reasons:['independent-terminal-period']};
}

export function applyRasterTextCorrection(line,text,measure){
    line.text=text;
    const run=line.runs[0];
    run.text=text;
    run.style.widthPercent=measure(text,run.style.size,line.bbox[2]-line.bbox[0]).widthPercent;
}

// A repeated numeric row in a nearby native table is independent of the OCR
// line. Require two different values in columns carrying the same printed unit.
export function nativeUnitRows(tables){
    return tables.flatMap(table=>{
        const units=new Map();
        for(const cell of table.cells){
            if(cell.row>3||cell.colSpan!==1)continue;
            const symbol=/[\[(]([^\])]+)[\])]\s*$/u.exec(cell.text)?.[1]?.trim();
            if(!symbol||!unitSymbol.test(symbol))continue;
            const prior=units.get(cell.column);
            units.set(cell.column,prior&&prior.symbol!==symbol?{symbol:null,row:cell.row}:{symbol,row:cell.row});
        }
        return [...Map.groupBy(table.cells,cell=>cell.row).values()].flatMap(cells=>{
            const values=new Map();
            for(const cell of cells){
                const label=units.get(cell.column),text=cell.text.trim();
                if(!label?.symbol||label.row>=cell.row||cell.colSpan!==1||!numberText.test(text))continue;
                if(!values.has(label.symbol))values.set(label.symbol,new Set());
                values.get(label.symbol).add(number(text));
            }
            return [...values].filter(([,matches])=>matches.size>=2).map(([symbol,matches])=>({table:table.id,symbol,matches}));
        });
    });
}

export function corroborateRasterUnits(lines,rows,measure){
    if(!rows.length)return [];
    const readings=lines.map(line=>[...line.text.matchAll(quantity)]);
    const evidence=[];
    for(const [index,line] of lines.entries()){
        const local=lines.flatMap((neighbor,j)=>Math.abs(neighbor.bbox[1]-line.bbox[1])<=
            2.6*(line.bbox[3]-line.bbox[1])&&Math.abs(neighbor.bbox[0]-line.bbox[0])<=45?readings[j]:[]);
        const corroborated=rows.filter(row=>new Set(local.filter(match=>
            match[2][0]===row.symbol[0]&&row.matches.has(number(match[1]))).map(match=>number(match[1]))).size>=2);
        if(!corroborated.length||!readings[index].length)continue;
        const text=line.text.replace(quantity,(full,value,raw)=>{
            const options=corroborated.filter(row=>row.matches.has(number(value))&&raw[0]===row.symbol[0]);
            const symbols=new Set(options.map(row=>row.symbol));
            if(symbols.size!==1)return full;
            const [{symbol,table}]=options;
            const explicit=/^([A-Za-z][^/]*?)\s*\/\s*([가-힣]{1,3})$/u.exec(raw);
            const joined=/^([A-Za-z][^/]*?)(월|년|일|시간|분|초)$/u.exec(raw);
            const parts=explicit??joined;
            if(!parts||!damaged.test(parts[1])||!explicit&&local.filter(match=>match[2].endsWith('/'+parts[2])).length<2)return full;
            const replacement=`${symbol}/${parts[2]}`;
            evidence.push({text:replacement,priorText:raw,bbox:line.bbox,sourceImageIds:line.rasterSourceIds,
                reasons:['native-table-unit-corroboration'],tableId:table});
            return full.replace(raw,replacement);
        });
        if(text===line.text)continue;
        applyRasterTextCorrection(line,text,measure);
    }
    return evidence;
}
