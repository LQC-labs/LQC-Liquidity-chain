import { createHash } from 'node:crypto';
import { openReadConnection } from '../lqc-flow-production-readiness-049-d/rpc-connection.mjs';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const prices = new Map(Object.entries({
  eth_chainId: 0, eth_getBlockByHash: 20, eth_getBlockByNumber: 20, eth_getProof: 20,
  eth_getCode: 20, eth_getTransactionReceipt: 20, eth_getRawTransactionByHash: 20
}));
const uint = n => Number.isSafeInteger(n) && n >= 0;
const consumedApprovals = new Set();

// The caller supplies a separately authenticated, one-use approval pin and a provider
// quota attestation. This module ships without a network transport or live approval.
export async function openBudgetedRead({ approvalBytes, trustedApprovalSha256, now, clock }, dependencies) {
  if (sha256(approvalBytes) !== trustedApprovalSha256) throw Error('APPROVAL_PIN_MISMATCH');
  const approval = JSON.parse(approvalBytes);
  const { id, expires, plan, quota, limits } = approval;
  if (!id || consumedApprovals.has(id) || !uint(now) || typeof clock !== 'function' ||
      !uint(expires) || now >= expires || plan.chainId !== 97 || plan.retentionConfirmed !== true ||
      !Array.isArray(plan.sequence) || plan.sequence.length === 0 ||
      quota.plan !== 'FREE' || quota.paidFallback !== false || !uint(quota.verifiedAt) ||
      quota.verifiedAt > now || now - quota.verifiedAt > 300 ||
      !uint(quota.remainingCU) || !uint(quota.reservedCU) || !uint(limits.maxCalls) ||
      !uint(limits.maxCU) || limits.maxUSDMicros !== 0) throw Error('READ_APPROVAL_INCOMPLETE');

  const units = plan.sequence.map(({ method }) => prices.get(method));
  if (units.some(cu => cu === undefined)) throw Error('METHOD_NOT_PRICED_OR_AUTHORIZED');
  const total = units.reduce((sum, cu) => sum + cu, 0);
  if (units.length > limits.maxCalls || total > limits.maxCU || total > quota.remainingCU ||
      total > quota.reservedCU) throw Error('PLAN_EXCEEDS_LIMIT');

  consumedApprovals.add(id);
  const connection = await openReadConnection({ ...plan, approval: {
    ...plan, granted: true, zeroAdditionalCharge: true, maxCalls: limits.maxCalls
  } }, dependencies);
  let calls = 0;
  let chargedCU = 0;
  let closed = false;
  let inFlight = false;
  return {
    usage: () => ({ calls, chargedCU, estimatedUSDMicros: 0, closed }),
    async request(method, params) {
      const permitted = plan.sequence[calls];
      const requestTime = clock();
      if (closed || inFlight || !permitted || JSON.stringify(permitted) !== JSON.stringify({ method, params }) ||
          !uint(requestTime) || requestTime < now || requestTime >= expires || calls + 1 > limits.maxCalls ||
          chargedCU + units[calls] > limits.maxCU || chargedCU + units[calls] > quota.reservedCU) {
        closed = true;
        throw Error('REQUEST_BLOCKED_BEFORE_TRANSPORT');
      }
      // Charge dispatch attempts before awaiting the result. Ambiguous delivery consumes budget.
      chargedCU += units[calls];
      calls += 1;
      closed = calls === units.length;
      inFlight = true;
      try {
        return await connection.request(method, params);
      } catch (error) {
        closed = true;
        throw error;
      } finally {
        inFlight = false;
      }
    }
  };
}
