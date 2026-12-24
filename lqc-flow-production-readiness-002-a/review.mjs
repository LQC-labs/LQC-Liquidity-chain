import {createOracleRehearsal} from '../lqc-flow-production-readiness-002/oracle.mjs';
import {compareSyntheticRoutes} from '../lqc-flow-production-readiness-002/cost.mjs';
import {reviewIntent} from '../intent-solver-integration-001/intent-model.mjs';

const sourceIds = ['a', 'b', 'c'];
const market = {base: 'BNB', quote: 'USD', scale: 2, maxConfidenceBps: 100};
const manifest = prefix => new Map(sourceIds.map(id => [prefix + id, {roots: [prefix + id]}]));

function supplyInputs(scenario, now) {
  const configs = new Map([['primary', manifest('p')], ['candidate', manifest('c')]]);
  const batches = new Map([...configs].map(([version, sources]) => [
    version, [...sources.keys()].map(sourceId => ({
      ...market, sourceId, configVersion: version, version: 1, kind: 'synthetic',
      publishedAtMs: now - (version === 'primary' && scenario === 'stale' ? 120_001 : 0),
      receivedAtMs: now, priceAtoms: '60000',
      confidence: {measure: 'absolute-half-width', atoms: '10'}
    }))
  ]));
  return {configs, batches};
}

export function reviewSupply(scenario, now) {
  const {configs, batches} = supplyInputs(scenario, now);
  return createOracleRehearsal(market, configs, 'primary').review(now, batches);
}

export function activeSupplyObservations(scenario, now) {
  const {configs, batches} = supplyInputs(scenario, now);
  const manifest = new Map([...configs.get('primary')].map(([id, source]) =>
    [id, {...source, configVersion: 'primary'}]));
  return {config: {...market, manifest}, rows: batches.get('primary')};
}

// Intent expected output already includes deductions for all quoted trading fees.
// Its gas cost is evidenced at route level and must be counted once for a split.
export function reviewIntentCosts(snapshot, now) {
  if (snapshot.kind !== 'synthetic' || snapshot.status !== 'review') {
    throw new Error('SYNTHETIC_REVIEW_REQUIRED');
  }
  const scope = [snapshot.from, snapshot.to, snapshot.amount, snapshot.slippage, snapshot.expiresAt].join(':');
  const evidence = {scope, expiresAt: snapshot.expiresAt, source: 'intent-synthetic-quote'};
  return compareSyntheticRoutes(scope, now, snapshot.routes.map(route => ({
    id: route.kind, kind: route.kind, scope, expiresAt: snapshot.expiresAt,
    expectedOut: route.expected, minimumOut: route.minimum,
    legs: route.legs.map((leg, index) => ({
      gas: {...evidence, id: route.kind + '-gas', amountOut: route.costOut, included: false},
      fee: {...evidence, id: route.kind + '-fee-' + index, amountOut: leg.feeOut, included: true}
    }))
  })));
}

export function reviewSampleIntent(scenario, now, sdk, router) {
  return reviewIntent({
    input: '1.5', from: 'BNB', to: 'LQC', slippage: 0.5, seconds: 30,
    available: 3n * 10n ** 18n, scenario, now
  }, sdk, router);
}

export function displayCost(route) {
  return route.status === 'complete' ? route.cost.toString() : '미확인';
}
