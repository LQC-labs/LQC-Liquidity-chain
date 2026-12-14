import {bindQuoteEvidence} from '../lqc-flow-production-readiness-032/review.mjs';
import {parseAmount, reviewIntent} from '../intent-solver-integration-001/intent-model.mjs';
import {bindSyntheticQuote, reviewBoundCosts} from './quote-binding/quote-cost.mjs';
import {totalRouteCost} from '../lqc-flow-production-readiness-003/route-review.mjs';

const unit = 10n ** 18n;

function decimal(atoms) {
  const fraction = String(atoms % unit).padStart(18, '0').replace(/0+$/, '');
  return String(atoms / unit) + (fraction ? '.' + fraction : '');
}

function grossAmount(quote) {
  return quote.amountOut + (quote.feeIncluded ? quote.feeOut : 0n);
}

// The reference is a small synthetic probe on the same provider and pair for each leg.
function impactBps(route, adapters, sdk) {
  let reference = 0n;
  let gross = 0n;
  for (const leg of route.legs) {
    const provider = adapters.find(item => item.id === leg.providerId);
    const probeIn = leg.amountIn / 1000n;
    if (!provider || probeIn <= 0n) return null;
    const probe = provider.quote({pair: leg.pair, amountIn: probeIn});
    if (!probe || probe.source !== 'synthetic' || probe.providerId !== leg.providerId ||
        probe.pair !== leg.pair || probe.amountIn !== probeIn) return null;
    reference += grossAmount(probe) * leg.amountIn / probeIn;
    gross += grossAmount(leg);
  }
  return reference > 0n && gross > 0n ? sdk.priceImpactFromExpected(gross, reference) : null;
}

function atSize(terms, sdk, router) {
  const adapters = router.createFixtures();
  let planned;
  const draft = reviewIntent(terms, sdk, {
    createFixtures: () => adapters,
    compare: (fixtures, request) => (planned = router.compare(fixtures, {...request, capacityFallback: true}))
  });
  const {quote: snapshot, bound} = bindSyntheticQuote(draft, terms.now, planned.verified);
  const costs = reviewBoundCosts(snapshot, bound, terms.now);
  const plans = [planned.bestSingle, planned.bestSplit].filter(Boolean);
  return {
    snapshot, bound, evidence: bindQuoteEvidence(snapshot, plans),
    bestRoute: costs.bestRoute,
    routes: snapshot.routes.map(route => {
      const cost = costs.routes.find(item => item.id === route.kind);
      return {
        kind: route.kind, expected: route.expected, fee: route.feeOut,
        impactBps: impactBps(plans.find(plan => plan.kind === route.kind), adapters, sdk),
        total: totalRouteCost(cost), net: cost.status === 'complete' ? cost.netAmountOut : null
      };
    })
  };
}

export function compareIntentSizes(terms, sdk, router) {
  const selected = atSize(terms, sdk, router);
  const amount = selected.snapshot.amount;
  const quantities = [amount / 2n, amount, amount * 2n]
    .filter(value => value > 0n && value <= terms.available);
  const rows = quantities.map(value => {
    if (value === amount) return {amount: value, selected: true, ...selected};
    const input = decimal(value);
    if (parseAmount(input) !== value) return {amount: value, routes: [], bestRoute: null};
    try {
      return {amount: value, selected: false, ...atSize({...terms, input}, sdk, router)};
    } catch (error) {
      if (!['NO_SAMPLE_ROUTE', 'INVALID_INTENT_TERMS'].includes(error.message)) throw error;
      return {amount: value, routes: [], bestRoute: null};
    }
  });
  return {snapshot: selected.snapshot, rows};
}
