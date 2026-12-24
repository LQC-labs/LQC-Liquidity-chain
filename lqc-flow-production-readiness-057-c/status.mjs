import { showRecovery } from '../lqc-flow-production-readiness-054-p/recovery-panel.mjs';

const labels = { NORMAL: '정상', RESTRICTED: '제한', STOPPED: '정지', RECOVERY_HOLD: '복구 대기' };

// Register only after the existing authenticated-session boundary. The candidate
// returns aggregate status, not incident IDs, accounts or proof payloads.
export function readStatus({ monitor, session, method, chain }) {
  if (!session?.authenticated || !['USER', 'OPERATOR'].includes(session.role)) {
    return { status: 403, body: { error: 'FORBIDDEN' } };
  }
  if (method !== 'GET') return { status: 405, body: { error: 'READ_ONLY' } };
  if (chain !== 97 && chain !== 31337) return { status: 400, body: { error: 'CHAIN_UNSUPPORTED' } };
  return { status: 200, body: monitor.view(chain) };
}

export function showRiskStatus(container, body) {
  if (body.scope !== 'LOCAL_MONITOR_ONLY') throw Error('RISK_STATUS_SCOPE');
  showRecovery(container, { scope: 'LOCAL_RECOVERY_ONLY', executionAllowed: false,
    operationalFinality: body.operationalFinality, generation: '확인 대기', operations: [] });
  for (const [service, row] of Object.entries(body.services)) {
    const name = container.ownerDocument.createElement('dt');
    const status = container.ownerDocument.createElement('dd');
    name.textContent = service;
    status.textContent = labels[row.state] ?? labels.RECOVERY_HOLD;
    container.append(name, status);
  }
}
