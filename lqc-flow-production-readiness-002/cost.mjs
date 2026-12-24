import '../spot-ui-010-f/dex/app/router-sdk.js';

const validAmount = value => typeof value === 'bigint' && value >= 0n;
const validId = value => typeof value === 'string' && value.trim().length > 0;

function reviewRoute(route, scope, now) {
  const incomplete = reason => ({id: route.id, kind: route.kind, status: 'incomplete', reason});
  if (route.scope !== scope || !Number.isSafeInteger(route.expiresAt) || now >= route.expiresAt ||
      !validAmount(route.expectedOut) || route.expectedOut === 0n ||
      !validAmount(route.minimumOut) || route.minimumOut > route.expectedOut ||
      !Array.isArray(route.legs) || (route.kind === 'single' ? route.legs.length !== 1
        : route.kind !== 'split' || route.legs.length < 2)) {
    return incomplete('invalid-or-expired-route');
  }
  const components = new Map();
  for (const leg of route.legs) {
    for (const [kind, fee] of [['gas', leg.gas], ['fee', leg.fee]]) {
      if (!fee || !validId(fee.id) || !validId(fee.source) || !validAmount(fee.amountOut) ||
          fee.scope !== scope || !Number.isSafeInteger(fee.expiresAt) || now >= fee.expiresAt ||
          typeof fee.included !== 'boolean' || (kind === 'gas' && fee.included)) {
        return incomplete('missing-or-expired-cost');
      }
      const key = kind + ':' + fee.id;
      const old = components.get(key);
      if (old && (old.amountOut !== fee.amountOut || old.included !== fee.included ||
                  old.source !== fee.source || old.expiresAt !== fee.expiresAt)) {
        return incomplete('inconsistent-shared-cost');
      }
      components.set(key, {kind, ...fee});
    }
  }
  const costs = [...components.values()];
  const cost = costs.reduce((total, component) => total + (component.included ? 0n : component.amountOut), 0n);
  return {id: route.id, kind: route.kind, status: 'complete', amountOut: route.expectedOut,
    minimumOut: route.minimumOut, cost, costs, netAmountOut: route.expectedOut > cost ? route.expectedOut - cost : 0n};
}

// The scope identifies a single synthetic request, including its output asset and quote snapshot.
export function compareSyntheticRoutes(scope, now, routes) {
  if (!validId(scope) || !Number.isSafeInteger(now) || now <= 0) throw new Error('INVALID_COMPARISON');
  const reviewed = routes.map(route => reviewRoute(route, scope, now));
  if (new Set(reviewed.map(route => route.id)).size !== reviewed.length ||
      reviewed.some(route => !validId(route.id) || route.status !== 'complete')) {
    return {kind: 'synthetic', routes: reviewed, bestRoute: null};
  }
  const [first, second] = globalThis.LQCRouterSDK.rankRouteQuotes(reviewed);
  const bestRoute = second && first.netAmountOut > second.netAmountOut ? first.id : null;
  return {kind: 'synthetic', routes: reviewed, bestRoute};
}
