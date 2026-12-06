const hangulCharCount=text=>(String(text||'').match(/[\uAC00-\uD7A3]/gu)||[]).length;

function weightedMedian(pairs){
    const total=pairs.reduce((sum,pair)=>sum+pair.weight,0);
    if(!total)return null;
    const ordered=[...pairs].sort((a,b)=>a.value-b.value);
    let cumulative=0;
    for(const pair of ordered){
        cumulative+=pair.weight;
        if(cumulative>=total/2)return pair.value;
    }
    return ordered.at(-1).value;
}

const isSubheadingRun=run=>Boolean(run.typography?.bold&&(run.typography?.sizePt??0)>=11.5);

/**
 * Unifies non-zero per-glyph PDF tracking jitter (e.g. -3..-7% and +8..+10% pre-space
 * artifacts) onto a body paragraph's dominant compressed Hangul tracking so adjacent runs
 * share one charPr and coalesce cleanly without altering zero-spaced line-wrap boundaries.
 */
export function normalizeBodyRunTracking(runs){
    if(!Array.isArray(runs)||!runs.length)return {runs,changed:false};
    const samples=[];
    for(const run of runs){
        if(run.tabBeforePt||run.sourceTrackingPreserved||isSubheadingRun(run))continue;
        const weight=hangulCharCount(run.text);
        if(!weight)continue;
        samples.push({value:Math.round(run.typography?.spacingPercent??0),weight});
    }
    const dominant=weightedMedian(samples);
    if(dominant==null||dominant>-1)return {runs,changed:false};
    const target=Math.round(dominant);
    let changed=false;
    const next=runs.map(run=>{
        if(run.tabBeforePt||run.sourceTrackingPreserved||isSubheadingRun(run)||!run.text||/^\s+$/.test(run.text))return run;
        const spacing=Math.round(run.typography?.spacingPercent??0);
        if(!spacing||spacing<-12||spacing>12||spacing===target)return run;
        changed=true;
        return {...run,typography:{...run.typography,spacingPercent:target}};
    });
    return {runs:changed?next:runs,changed};
}
