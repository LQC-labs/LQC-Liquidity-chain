import {compareSyntheticRoutes} from '../lqc-flow-production-readiness-002/cost.mjs';

export function reviewSpotRoutes(quote, slippage, sdk) {
  const scope = 'spot-synthetic-quote';
  const evidence = {scope, expiresAt: 2, source: scope};
  const candidates = [quote.bestSingle, quote.bestSplit].filter(Boolean);
  return compareSyntheticRoutes(scope, 1, candidates.map(route => ({
    ...evidence, id: route.kind, kind: route.kind, expectedOut: route.receive,
    minimumOut: sdk.minimumAmountOut(route.receive, slippage),
    legs: route.legs.map((leg, index) => ({
      fee: {...evidence, id: 'fee-' + index, amountOut: leg.feeOut, included: true},
      gas: {...evidence, id: 'gas-' + index, amountOut: leg.gasOut, included: false}
    }))
  })));
}

export function totalRouteCost(route) {
  return route?.status === 'complete'
    ? route.costs.reduce((sum, component) => sum + component.amountOut, 0n) : null;
}
