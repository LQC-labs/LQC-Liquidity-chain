import {compareIntentSizes} from '../size-comparison.mjs';

function pathKey(route) {
  return JSON.stringify(route.legs.map(leg => [leg.dex, String(leg.amountIn)]));
}

export function requoteExpiredIntent(previous, available, now, sdk, router) {
  const {snapshot: expired, rows} = previous;
  if (expired.kind !== 'synthetic' || expired.status !== 'failed' || expired.reason !== 'expired' ||
      !Number.isSafeInteger(now) || now < expired.expiresAt) throw new Error('EXPIRED_QUOTE_REQUIRED');
  const oldRow = rows.find(row => row.selected && row.snapshot.quoteId === expired.quoteId);
  if (!oldRow) throw new Error('PREVIOUS_QUOTE_REQUIRED');

  const replacement = compareIntentSizes({
    input: previous.input, from: expired.from, to: expired.to, slippage: expired.slippage,
    seconds: (expired.expiresAt - expired.issuedAt) / 1000, scenario: expired.scenario, available, now
  }, sdk, router);
  if (replacement.snapshot.amount !== expired.amount) throw new Error('QUOTE_AMOUNT_MISMATCH');

  const newRow = replacement.rows.find(row => row.selected);
  const kinds = new Set([...oldRow.routes, ...newRow.routes].map(route => route.kind));
  const changes = [...kinds].map(kind => {
    const before = oldRow.routes.find(route => route.kind === kind);
    const after = newRow.routes.find(route => route.kind === kind);
    const oldPath = expired.routes.find(route => route.kind === kind);
    const newPath = replacement.snapshot.routes.find(route => route.kind === kind);
    return {kind, before, after,
      path: !before ? 'added' : !after ? 'removed' : pathKey(oldPath) === pathKey(newPath) ? 'same' : 'changed'};
  });
  return {...replacement, changes};
}
