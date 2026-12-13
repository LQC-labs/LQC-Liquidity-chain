// All timestamps are Unix milliseconds. A null expiration means none was recorded.
export function dataStatus({id, source, kind, observedAt = null, expiresAt = null}) {
  if (![id, source].every(value => typeof value === 'string' && value.trim()) ||
      !['archived-testnet', 'synthetic', 'live-on-hold'].includes(kind) ||
      ![observedAt, expiresAt].every(value => value === null || (Number.isSafeInteger(value) && value > 0)) ||
      (kind === 'archived-testnet' && observedAt === null) ||
      (kind === 'live-on-hold' && (observedAt !== null || expiresAt !== null))) {
    throw new Error('INVALID_DATA_STATUS');
  }
  const connection = { 'archived-testnet': 'archive-only', synthetic: 'local-only', 'live-on-hold': 'on-hold' }[kind];
  return Object.freeze({id, source, kind, observedAt, expiresAt, connection});
}

export function validityAt(record, now) {
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error('INVALID_REVIEW_TIME');
  return record.expiresAt === null ? 'unrecorded' : now >= record.expiresAt ? 'expired' : 'within-window';
}
