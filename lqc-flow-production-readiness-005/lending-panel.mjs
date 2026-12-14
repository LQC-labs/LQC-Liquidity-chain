import {dataStatus} from '../lqc-flow-production-readiness-004/data-status.mjs';
import {createOracleRehearsal} from '../lqc-flow-production-readiness-002/oracle.mjs';
import {reviewLendingPrice} from './lending-price-review.mjs';

const fixtureClock = Date.UTC(2026, 11, 12, 3);
const market = {base: 'BNB', quote: 'USD', scale: 2, maxConfidenceBps: 100};

function lendingFixture(overlap = false) {
  const manifests = new Map(['primary', 'secondary'].map(version => [
    version, new Map([1, 2, 3].map(index => {
      const id = version + index;
      return [id, {roots: [id]}];
    }))
  ]));
  if (overlap) manifests.get('secondary').get('secondary1').roots = ['primary1'];
  const primaryEngine = createOracleRehearsal(market, manifests, 'primary');
  const secondaryEngine = createOracleRehearsal(market, manifests, 'secondary');

  function read(engine, version, priceAtoms, publishedAtMs, now) {
    const rows = priceAtoms === null ? [] : [...manifests.get(version).keys()].map(sourceId => ({
      ...market, version: 1, kind: 'synthetic', sourceId, configVersion: version,
      publishedAtMs, receivedAtMs: now, priceAtoms,
      confidence: {measure: 'absolute-half-width', atoms: '1'}
    }));
    return engine.review(now, new Map([[version, rows]]));
  }

  return (now, publishedAt, primaryPrice, secondaryPrice, expiredAt = null) => {
    const primary = read(primaryEngine, 'primary', primaryPrice, publishedAt, now);
    const secondary = read(secondaryEngine, 'secondary', secondaryPrice, publishedAt, now);
    const result = reviewLendingPrice({primary, secondary, manifests, now, market: 'BNB/USD', scale: 2,
      maxDeviationBps: 500, baseScale: 2, collateralAtoms: 150n, debtAtoms: 25n});
    const provenance = dataStatus({
      id: 'lending-price-diagnostic', kind: 'synthetic', source: 'LQC Flow', observedAt: now,
      expiresAt: result.expiresAt ?? expiredAt
    });
    return {result, reportedZero: primaryPrice === '0', provenance};
  };
}

export function sampleLendingReview(scenario, now) {
  const stale = scenario === 'stale';
  return lendingFixture(scenario === 'overlap')(now, stale ? now - 120_001 : now,
    scenario === 'zero' ? '0' : '60001', '62001', stale ? now - 1 : null);
}

export function createLendingTimeline({includePartial = false} = {}) {
  const review = lendingFixture();
  const expiredAt = fixtureClock + 120_000;
  const steps = [
    ['initial', () => review(fixtureClock, fixtureClock, '60001', '62001')],
    ['expired', () => review(expiredAt + 1, fixtureClock, null, null, expiredAt)],
    ['replayed', () => review(expiredAt + 2, fixtureClock, '60001', '62001', expiredAt)],
    ...(includePartial ? [
      ['partial', () => review(expiredAt + 3, expiredAt + 3, '60501', null, expiredAt)]
    ] : []),
    ['refreshed', () => review(expiredAt + 4, expiredAt + 4, '61001', '63001')]
  ];
  let next = 0;
  return () => {
    if (next >= steps.length) return null;
    const [phase, evaluate] = steps[next++];
    return {phase, position: next, total: steps.length, ...evaluate()};
  };
}

export function mountLendingReview(anchor, i18n) {
  const element = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const section = element('section');
  section.dataset.lendingReview = '';
  const heading = element('h3');
  const select = element('select');
  for (const value of ['healthy', 'stale', 'zero', 'overlap']) {
    const option = element('option');
    option.value = value;
    select.append(option);
  }
  const advance = element('button');
  advance.type = 'button';
  advance.dataset.lendingStep = '';
  const reset = element('button');
  reset.type = 'button';
  reset.dataset.lendingReset = '';
  const facts = element('dl');
  facts.className = 'estimate';
  facts.setAttribute('aria-live', 'polite');
  section.append(heading, select, advance, reset, facts);
  let timeline = null;
  let step = null;
  anchor.after(section);

  function render() {
    const ko = i18n.getLocale() === 'ko';
    const tr = (kr, en) => ko ? kr : en;
    heading.textContent = tr('Lending 가격 진단 · 합성 BNB/USD', 'Lending price diagnostic · Synthetic BNB/USD');
    select.setAttribute('aria-label', tr('가격 진단 표본', 'Price diagnostic fixture'));
    [tr('정상 가격', 'Eligible prices'), tr('가격 관측 만료', 'Expired observation'),
      tr('원천 가격 0 관측', 'Observed source value 0'),
      tr('상류 공급원 중복', 'Overlapping upstream sources')].forEach((label, index) => {
      select.options[index].textContent = label;
    });
    select.disabled = Boolean(step);
    advance.textContent = step ? tr('다음 합성 관측', 'Next synthetic observation') : tr('장애·복구 검토', 'Review outage and recovery');
    advance.disabled = step?.phase === 'refreshed';
    reset.hidden = !step;
    reset.textContent = tr('표본으로 돌아가기', 'Return to fixtures');
    const {result, reportedZero, provenance} = step ?? sampleLendingReview(select.value, fixtureClock);
    const phase = {
      initial: tr('정상 가격 관측', 'Initial eligible observations'),
      expired: tr('관측 만료 · 평가 보류', 'Observations expired · Valuation withheld'),
      replayed: tr('이전 관측 재전달 · 평가 보류', 'Old observations replayed · Valuation withheld'),
      partial: tr('한쪽만 새 관측 · 평가 보류', 'Only one new input · Valuation withheld'),
      refreshed: tr('새 적격 관측 · 진단 갱신', 'New eligible observations · Diagnostic refreshed')
    };
    const date = value => i18n.date(value, {dateStyle: 'short', timeStyle: 'long', timeZone: 'Asia/Seoul'});
    const reasons = {
      'independence-unverified': tr('가격 미확인 · 상류 공급원 중복 · 평가 보류',
        'Price unverified · Overlapping upstream sources · Valuation withheld'),
      'secondary-active-price-unavailable': tr('가격 미확인 · 두 번째 독립 관측 대기 · 평가 보류',
        'Price unverified · Awaiting second independent observation · Valuation withheld'),
      'primary-active-price-unavailable': tr('가격 미확인 · 관측 만료 · 평가 보류',
        'Price unverified · Observation expired · Valuation withheld')
    };
    const fields = result.status === 'diagnostic' ? [
      [tr('담보 가격', 'Collateral price'), i18n.amount(result.collateralPriceAtoms, 2, 'USD')],
      [tr('부채 가격', 'Debt price'), i18n.amount(result.debtPriceAtoms, 2, 'USD')],
      [tr('담보 평가액 (1.50 BNB)', 'Collateral value (1.50 BNB)'), i18n.amount(result.collateralValueAtoms, 2, 'USD')],
      [tr('부채 평가액 (0.25 BNB)', 'Debt value (0.25 BNB)'), i18n.amount(result.debtValueAtoms, 2, 'USD')],
      [tr('유효기간', 'Validity'), tr('원천 발행 시각부터 120초 · 합성 시계', '120 seconds from source publication · Simulated clock')]
    ] : [[tr('평가 상태', 'Valuation status'), reportedZero
      ? tr('관측값 0 USD · 부적격 가격 · 평가 보류', 'Observed 0 USD · Ineligible price · Valuation withheld')
      : reasons[result.reason] ?? tr('가격 미확인 · 평가 보류', 'Price unverified · Valuation withheld')]];
    if (step) fields.unshift(
      [tr('합성 세션 단계', 'Synthetic session step'), step.position + ' / ' + step.total],
      [tr('진단 갱신 상태', 'Diagnostic update'), phase[step.phase]]
    );
    fields.push(
      [tr('금융 실행 상태', 'Financial execution'), tr('보류 · 읽기 전용 진단', 'On hold · Read-only diagnostic')],
      [tr('데이터 출처', 'Data source'), provenance.source + ' · ' + tr('로컬 합성 관측 두 집합', 'Two local synthetic observation sets')],
      [tr('조회 시각 (합성 KST)', 'Observed at (simulated KST)'), date(provenance.observedAt)],
      [tr('만료 시각 (합성 KST)', 'Expires at (simulated KST)'), provenance.expiresAt === null
        ? tr('유효 가격 없음', 'No eligible price') : date(provenance.expiresAt)]
    );
    facts.replaceChildren(...fields.map(([label, value]) => {
      const row = element('div');
      row.append(element('dt', label), element('dd', value));
      return row;
    }));
  }
  function returnToFixtures() {
    timeline = null;
    step = null;
    render();
  }
  select.addEventListener('change', returnToFixtures);
  reset.addEventListener('click', returnToFixtures);
  advance.addEventListener('click', () => {
    timeline ??= createLendingTimeline({includePartial: true});
    step = timeline();
    render();
  });
  window.addEventListener('lqc:localechange', render);
  render();
}
