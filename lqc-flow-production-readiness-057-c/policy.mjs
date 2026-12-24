export const services = Object.freeze([
  'Spot', 'Lending', 'Futures', 'Earn', 'Staking', 'Launchpad', 'Creator', 'Space',
  'LQUSD', 'Intent/Solver', 'Wallet'
]);

const financial = services.filter(service => service !== 'Space');
const priceSensitive = ['Spot', 'Lending', 'Futures', 'Earn', 'Intent/Solver'];
const finalitySensitive = ['LQUSD', 'Intent/Solver', 'Wallet'];
const serviceRules = {
  ORACLE_STALE: ['Oracle', priceSensitive, ['QUOTE', 'SUBMIT'], 'RESTRICTED'],
  ORACLE_MISMATCH: ['Oracle', priceSensitive, ['QUOTE', 'SUBMIT'], 'RESTRICTED'],
  FINALITY_CONFLICT: ['Finality', finalitySensitive, ['SUBMIT', 'CONFIRM', 'SETTLE', 'REFUND', 'RELEASE'], 'STOPPED'],
  INVALID_SIGNATURE: ['QShield', financial, ['SUBMIT'], 'STOPPED'],
  AUTHORITY_EXPIRED: ['Gateway', financial, ['SUBMIT'], 'STOPPED'],
  LEDGER_MISMATCH: ['Ledger', financial, ['SUBMIT', 'CONFIRM', 'SETTLE', 'REFUND', 'RELEASE'], 'STOPPED'],
  BACKUP_TAMPER: ['Backup', services, ['RESTORE'], 'RECOVERY_HOLD']
};
const actions = new Set(['READ', 'QUOTE', 'SUBMIT', 'CONFIRM', 'SETTLE', 'REFUND', 'RELEASE', 'RESTORE']);

export const sources = Object.freeze(['Oracle', 'Finality', 'QShield', 'Gateway', 'Ledger', 'Backup']);
export const chains = Object.freeze([97, 31337]);
export const check = (ok, reason) => { if (!ok) throw Error(reason); };
export const validAction = value => actions.has(value);
export const validService = value => services.includes(value);

export function classify(source, type, service) {
  check(sources.includes(source) && Object.hasOwn(serviceRules, type), 'EVENT_TYPE_DENIED');
  const [owner, allowed, affectedActions, state] = serviceRules[type];
  check(source === owner && (service === null || allowed.includes(service)), 'EVENT_SCOPE_DENIED');
  // Oracle and signing/ledger alarms must identify the affected service.
  check(service !== null || ['Finality', 'Gateway', 'Backup'].includes(source), 'SERVICE_SCOPE_REQUIRED');
  return { affected: service === null ? [...allowed] : [service], actions: [...affectedActions], state };
}

export function streamConflict(source) {
  const policies = Object.values(serviceRules).filter(([owner]) => owner === source);
  return { affected: [...new Set(policies.flatMap(policy => policy[1]))],
    actions: [...new Set(policies.flatMap(policy => policy[2]))], state: 'RECOVERY_HOLD' };
}

export function oracleEvent({ now, observedAtMs, upstreamStatus }) {
  check(Number.isSafeInteger(now) && now >= 0, 'CLOCK_INVALID');
  if (upstreamStatus !== 'consistent') return 'ORACLE_MISMATCH';
  if (!Number.isSafeInteger(observedAtMs) || observedAtMs < 0 ||
      observedAtMs > now || now - observedAtMs > 120_000) return 'ORACLE_STALE';
  return null;
}

export function affects(route, alarm) {
  // Only the configured cross-chain service spans both chains. Wallet
  // observations are tracked separately for each chain.
  const dependencies = route.service === 'Intent/Solver' ? chains : [route.chain];
  return dependencies.includes(alarm.chain) && alarm.affected.includes(route.service) && alarm.actions.includes(route.action);
}
