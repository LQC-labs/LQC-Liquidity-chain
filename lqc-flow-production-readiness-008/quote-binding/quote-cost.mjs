import {compareSyntheticRoutes} from '../../lqc-flow-production-readiness-002/cost.mjs';

let nextId = 0;
const scopeFor = snapshot => JSON.stringify([
  snapshot.quoteId, snapshot.from, snapshot.to, String(snapshot.amount),
  snapshot.slippage, snapshot.scenario, snapshot.issuedAt, snapshot.expiresAt
]);
const routeKey = route => JSON.stringify([
  route.kind, String(route.expected), String(route.minimum),
  route.legs.map(leg => [leg.dex, String(leg.amountIn), String(leg.feeOut), leg.feeIncluded])
]);

// Bind only at quote construction. Review consumes these original records without re-stamping them.
export function bindSyntheticQuote(snapshot, issuedAt, comparable) {
  if (snapshot.kind !== 'synthetic' || snapshot.status !== 'review' ||
      !Number.isSafeInteger(issuedAt) || issuedAt < 0 || snapshot.expiresAt <= issuedAt) {
    throw new Error('INVALID_SYNTHETIC_QUOTE');
  }
  const quote = {...snapshot, quoteId: ++nextId, issuedAt};
  const scope = scopeFor(quote);
  const evidence = {scope, expiresAt: quote.expiresAt, source: 'intent-synthetic-quote'};
  return {
    quote,
    bound: {
      scope, comparable,
      routes: quote.routes.map(route => ({
        id: route.kind, routeKey: routeKey(route),
        nativeGas: {...evidence, amount: route.gasNative},
        legs: route.legs.map((leg, index) => ({
          gas: {...evidence, id: route.kind + '-gas', amountOut: route.costOut, included: false},
          fee: {...evidence, id: route.kind + '-fee-' + index, amountOut: leg.feeOut, included: true}
        }))
      }))
    }
  };
}

function componentState(items, scope, now, expiresAt) {
  if (!items.length || items.some(item => item?.scope !== scope ||
      typeof item.amount !== 'bigint' || item.amount < 0n || !Number.isSafeInteger(item.expiresAt))) {
    return 'unverified';
  }
  return now >= expiresAt || items.some(item => now >= item.expiresAt) ? 'expired' : 'confirmed';
}

export function reviewBoundCosts(quote, bound, now) {
  const scope = scopeFor(quote);
  const matched = quote.kind === 'synthetic' && bound?.scope === scope && now >= quote.issuedAt;
  const diagnostics = new Map();
  const routes = compareSyntheticRoutes(scope, now, quote.routes.map(route => {
    const evidence = matched ? bound.routes.find(item => item.id === route.kind && item.routeKey === routeKey(route)) : null;
    const legs = evidence?.legs ?? [];
    const state = items => componentState(items, scope, now, quote.expiresAt);
    const statuses = {
      fees: state(legs.map(leg => leg.fee && {...leg.fee, amount: leg.fee.amountOut})),
      gas: state(evidence ? [evidence.nativeGas] : []),
      conversion: state(legs.map(leg => leg.gas && {...leg.gas, amount: leg.gas.amountOut}))
    };
    diagnostics.set(route.kind, {
      statuses, gasNative: statuses.gas === 'confirmed' ? evidence.nativeGas.amount : null
    });
    return {
      id: route.kind, kind: route.kind, scope, expiresAt: quote.expiresAt,
      expectedOut: route.expected, minimumOut: route.minimum,
      legs: quote.status === 'review' && Object.values(statuses).every(value => value === 'confirmed') ? legs : undefined
    };
  }));
  for (const route of routes.routes) Object.assign(route, diagnostics.get(route.id));
  if (!matched || !bound.comparable) routes.bestRoute = null;
  return routes;
}
