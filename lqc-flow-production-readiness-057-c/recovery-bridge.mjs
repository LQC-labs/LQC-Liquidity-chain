import { sha } from '../lqc-flow-production-readiness-057-b/authority.mjs';

export const permitBinding = ({ incident, permit }) => Buffer.from(JSON.stringify({
  incident, restoreId: permit.restoreId, epoch: permit.epoch, permitDigest: sha(permit.permit)
}));

// Only a local control-plane caller supplies the sealed fixture evidence and
// the separate recovery authority. This bridge never issues a send capability.
export function recoveryBridge({ finality, ledger, currentRecovery }) {
  const { chainId } = JSON.parse(finality);
  return ({ approval, evidence, incident }) => {
    if (!Buffer.isBuffer(evidence?.finality) || !Buffer.isBuffer(evidence.ledger) ||
        sha(finality) !== approval.finalityPin || sha(evidence.finality) !== approval.finalityPin ||
        sha(ledger) !== approval.ledgerPin || sha(evidence.ledger) !== approval.ledgerPin ||
        approval.chain !== chainId || incident.id !== approval.incident) return false;
    const { authority, lease, permit } = currentRecovery();
    if (!permit || permit.epoch !== approval.epoch ||
        sha(permitBinding({ incident: incident.id, permit })) !== approval.recoveryPin) return false;
    const result = authority.consumeMock(lease, permit);
    return result.state === 'MOCK_ADMISSION_CONSUMED' && result.financialExecutionAuthorized === false;
  };
}
