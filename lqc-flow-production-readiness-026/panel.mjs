export function createSnapshotPanel(anchor, i18n, placement = 'after') {
  const section = document.createElement('section');
  section.className = 'futures-panel snapshot-panel';
  section.dataset.snapshotPanel = '';
  const heading = document.createElement('h3');
  const facts = document.createElement('dl');
  facts.className = 'estimate';
  section.append(heading, facts);
  anchor[placement](section);
  let current;
  const render = () => {
    if (!current) return;
    const ko = i18n.getLocale() === 'ko';
    const t = (kr, en) => ko ? kr : en;
    const { metadata, status, reason } = current;
    const date = (value) => value == null ? t('기록 없음', 'Unrecorded') :
      i18n.date(value, { dateStyle: 'short', timeStyle: 'long', timeZone: 'Asia/Seoul' });
    const range = metadata?.blockRange;
    heading.textContent = t('데이터 스냅샷 · 읽기 전용', 'Data snapshot · Read only');
    section.dataset.snapshotState = status;
    section.dataset.snapshotKind = metadata?.kind ?? '';
    const state = status === 'review-required' ? t('재구성 검토 · 진단 보류', 'Reorganization review · Diagnostic held') :
      status === 'available' ? t('합성 진단 가능', 'Synthetic diagnostic available') :
      reason === 'quote-expired' || current.expired ? t('만료 · 진단 보류', 'Expired · Diagnostic held') :
      t('근거 부족 · 진단 보류', 'Insufficient evidence · Diagnostic held');
    const kind = metadata?.kind === 'archived-testnet' ? t('보존 테스트넷 · 읽기 전용', 'Archived testnet · Read only') :
      metadata?.kind === 'synthetic' ? t('로컬 합성', 'Local synthetic') : t('미확인', 'Unverified');
    const rows = [
      ['kind', t('자료 구분', 'Data type'), kind],
      ['source', t('출처', 'Source'), metadata?.source ?? t('미확인', 'Unverified')],
      ['observed', t('관측 시각 (KST)', 'Observed (KST)'), date(metadata?.observedAt)],
      ...(metadata?.tradedAt == null ? [] : [['trade', t('마지막 체결 (KST)', 'Last trade (KST)'), date(metadata.tradedAt)]]),
      ['blocks', t('블록 범위', 'Block range'), range ? `${i18n.number(range.first)}–${i18n.number(range.last)}` :
        metadata?.kind === 'synthetic' ? t('해당 없음', 'Not applicable') : t('미확인', 'Unverified')],
      ['expiry', t('유효기간 (KST)', 'Expires (KST)'), date(metadata?.expiresAt)],
      ['status', t('진단 상태', 'Diagnostic status'), state],
      ...Object.entries(current.records ?? {}).map(([domain, record]) => {
        const labels = { liquidity: t('유동성', 'Liquidity'), price: t('가격', 'Price'), cost: t('비용', 'Cost') };
        const label = record.status === 'available' ? t('확인', 'Confirmed') :
          record.status === 'review-required' ? t('재구성 검토', 'Reorganization review') :
          ['quote-expired', 'price-expired', 'cost-expired'].includes(record.reason) ? t('만료', 'Expired') : t('미확인', 'Unverified');
        const basis = record.metadata;
        return [domain, labels[domain], basis
          ? [label, basis.source, date(basis.observedAt), date(basis.expiresAt)].join(' · ') : label];
      }),
    ];
    facts.replaceChildren(...rows.map(([key, label, value]) => {
      const row = document.createElement('div');
      row.dataset.snapshotFact = key;
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = label;
      detail.textContent = value;
      row.append(term, detail);
      return row;
    }));
  };
  window.addEventListener('lqc:localechange', render);
  return (record) => { current = record; render(); };
}
