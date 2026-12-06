import {join} from 'node:path';
import {readFile, writeFile} from 'node:fs/promises';
import {compare, scoreReproduction} from '../src/engine/reproductionScorecard.js';

const labels = {
    characters: '그림 밖 텍스트층 문자', tokens: '그림 밖 수치·단위 토큰', table: '표', cell: '셀', pictures: '그림·그래프',
    captions: '캡션', furniture: '머리말·꼬리말·쪽 번호', overlaps: '줄·개체 겹침',
    pagination: '쪽 대응', position: '위치', font: '글꼴', weight: '굵기', editable: '그림 글자 편집',
    rasterRecovery: '그림 글자 복구', pictureHashes: '변환 전 원시 그림 픽셀 해시', hancom: '한글 2020 열기'
};

function detail(key, metric) {
    if (!metric) return '미확인';
    if ('missing' in metric && 'linked' in metric)
        return `연결 ${metric.linked}/${metric.expected}, 누락 ${metric.missing}, 중복 ${metric.duplicate}, 미확인 ${metric.unconfirmed}, 추가 ${metric.unexpected}`;
    if ('missing' in metric) return `기대 ${metric.expected}, 누락 ${metric.missing}, 추가 ${metric.extra}`;
    if ('measured' in metric) return `일치 ${metric.matched}/${metric.measured}, 근거 ${metric.expected}`;
    if (key === 'overlaps') return `줄 ${metric.lines ?? '미확인'}, 개체 ${metric.objects ?? '미확인'}`;
    if (key === 'pagination') return `원본 ${metric.expected}쪽, 작성본 ${metric.pageCount}쪽, 같은 순번 ${metric.exact}쪽, 대응 ${metric.mapped}쪽 (${metric.renderer})`;
    if (key === 'position') return `표본 ${metric.samples}, 평균 ${metric.meanPt.toFixed(2)}pt, 95백분위 ${metric.p95Pt.toFixed(2)}pt`;
    if (key === 'editable') return `편집 가능 ${metric.editable}/${metric.expected}`;
    if (key === 'rasterRecovery') return `영역 일치 ${metric.matched}/${metric.expected}, 숫자·단위 확인 필요 ${metric.numericTokensForReview}개, 독립 판독 일치 ${metric.corroboratedNumericTokens}개`;
    return metric.status ?? '미확인';
}

export async function writeCompletionScorecard({out, pages, pdfBytes, draftBytes, review, args}) {
    const truth = args.truth && {bytes: await readFile(args.truth),
        sections: args['truth-sections']?.split(',').map(section => {
            if (!/^\d+$/.test(section)) throw Error('Invalid truth section index');
            return `Contents/section${section}.xml`;
        })};
    let hancom;
    if (args['hancom-result']) {
        const result = JSON.parse((await readFile(args['hancom-result'], 'utf8')).replace(/^\uFEFF/, ''));
        if (result.eventReadError || !Array.isArray(result.events) || !['finished', 'action-failed', 'hancom-event'].includes(result.outcome))
            throw Error('Hancom test did not record a verified outcome');
        hancom = {draftSha256: result.sha256?.toLowerCase(), status: result.outcome === 'finished' && !result.events.length ? 'passed' : 'failed',
            basis: 'test-hancom-open.ps1', condition: result.condition};
    }
    const score = await scoreReproduction({pdfBytes, pages, draftBytes, inventory: review.inventory, harness: review.harness, truth, hancom});
    score.writer = review.engineVersion;
    if (args.previous) {
        const previous = JSON.parse(await readFile(args.previous, 'utf8'));
        score.comparison = compare(previous, score);
        const a=previous.truth,b=score.truth;
        if(a?.status==='measured'&&b?.status==='measured'&&a.sha256===b.sha256&&a.sections.join(',')===b.sections.join(','))
            score.truthChange={paragraphs:b.paragraphs.agreement-a.paragraphs.agreement,
                tables:b.tables.agreement-a.tables.agreement,
                pictureCountError:Math.abs(b.pictures.actual-b.pictures.expected)-Math.abs(a.pictures.actual-a.pictures.expected)};
    }
    const rows = Object.entries(labels).map(([key, label]) => {
        const item = score.metrics[key];
        return `| ${label} | ${score.weights[key]} | ${item?.quality == null ? '—' : (100 * item.quality).toFixed(2)} | ${detail(key, item)} |`;
    });
    const truthSummary = score.truth?.status === 'measured'
        ? `정답 HWPX의 문단 정렬 일치율 ${score.truth.paragraphs.agreement}, 표 구조 일치율 ${score.truth.tables.agreement}, 그림 ${score.truth.pictures.actual}/${score.truth.pictures.expected}.`
        : score.truth ? '정답 HWPX에서 해당 PDF 본문 범위에 대응하는 구역을 확정할 수 없어 정답 지표를 보류했다.' : '정답 HWPX를 사용하지 않았다.';
    const markdown = [
        '# 보고서 재현 점수표', '',
        `PDF ${pages[0]}–${pages.at(-1)}쪽 · ${score.writer} · **${score.total.toFixed(2)}/100** · 측정 가중치 ${score.measuredWeight}`, '',
        '| 항목 | 가중치 | 점수 | 측정 |', '|---|---:|---:|---|', ...rows, '',
        truthSummary, '',
        '그림 밖 문자·토큰은 PDF 텍스트층과 다시 연 HWPX를 쪽별로 비교한다. 그림 글자는 원본 영역 전사와 대조한다. 복구한 숫자·단위는 독립 판독이 일치한 값만 점수에 반영하고 모두 확인 목록에 남긴다.',
        '위치는 같은 순번으로 대응하는 쪽의 바운딩 박스 시작점에서 계산한다. 물리 조판 측정은 RHWP 기준이다.',
        `원본 SHA-256 \`${score.sourceSha256}\``, '',
        `작성본 SHA-256 \`${score.draftSha256}\``, '',
        `reportReady=${score.reportReady}, supervisorAccepted=${score.supervisorAccepted}`
    ];
    if (score.comparison) markdown.push('', `직전 판 대비 ${score.comparison.verdict} (${score.comparison.delta ?? '—'}점)`,
        ...score.comparison.reasons.map(reason => `- ${reason.metric ?? reason.code}${reason.before == null ? '' : ` ${reason.before} → ${reason.after}`}`));
    if(score.truthChange)markdown.push('',`정답 대비 변화 · 문단 ${(100*score.truthChange.paragraphs).toFixed(2)}%p · 표 ${(100*score.truthChange.tables).toFixed(2)}%p · 그림 개수 오차 ${score.truthChange.pictureCountError}개`);
    await writeFile(join(out, 'scorecard.json'), JSON.stringify(score, null, 2));
    await writeFile(join(out, 'scorecard.md'), markdown.join('\n') + '\n');
    process.stdout.write(`${out} ${score.total.toFixed(2)}\n`);
}
