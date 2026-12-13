import {createSnapshotPanel} from '../lqc-flow-production-readiness-026/panel.mjs';
import {reviewSyntheticSnapshot} from '../lqc-flow-production-readiness-025/snapshot.mjs';
import {reviewSupply, activeSupplyObservations} from '../lqc-flow-production-readiness-002-a/review.mjs';

const panel = document.querySelector('[data-oracle-review]');
const scenario = panel.querySelector('select');
const display = panel.querySelector('output');
const showSnapshot = createSnapshotPanel(panel, window.LQCI18N);
const observedAt = Date.now();
function render() {
  const ko = window.LQCI18N.getLocale() === 'ko';
  const now = scenario.value === 'stale' ? Math.max(Date.now(), observedAt + 120_001) : Date.now();
  const {active, candidates: [candidate]} = reviewSupply(now - observedAt > 120_000 ? 'stale' : 'current', now);
  const price = activeSupplyObservations('current', observedAt);
  const snapshot = reviewSyntheticSnapshot({price}, now).price;
  const row = price.rows[0];
  showSnapshot({...snapshot, expired: now - observedAt > 120_000, metadata: snapshot.metadata ?? {
    kind: 'synthetic', source: 'local Oracle aggregation', observedAt: row.publishedAtMs,
    expiresAt: row.publishedAtMs + 120_000,
  }});
  const state = status => status === 'accepted' ? (ko ? '적격' : 'Eligible') : (ko ? '사용 불가' : 'Unavailable');
  panel.querySelector('strong').textContent = ko
    ? 'Oracle 가격 상태 · 합성 BNB/USD · 읽기 전용' : 'Oracle price status · Synthetic BNB/USD · Read-only';
  scenario.setAttribute('aria-label', ko ? '합성 관측 시나리오' : 'Synthetic observation scenario');
  scenario.options[0].textContent = ko ? '정상 관측' : 'Current observations';
  scenario.options[1].textContent = ko ? '활성 관측 만료' : 'Expired active observations';
  display.textContent = ko
    ? `활성: ${state(active.status)} · 후보: ${state(candidate.status)} (교체 검토) · 유효 기준 120초`
    : `Active: ${state(active.status)} · Candidate: ${state(candidate.status)} (review only) · Validity 120 seconds`;
}
scenario.addEventListener('change', render);
window.addEventListener('lqc:localechange', render);
render();
setTimeout(render, 120_001);

if (document.querySelector('#marketsTitle')) {
  const {mountLendingReview} = await import('../lqc-flow-production-readiness-005/lending-panel.mjs');
  mountLendingReview(panel, window.LQCI18N);
}
