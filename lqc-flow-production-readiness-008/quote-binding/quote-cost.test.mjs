import assert from 'node:assert/strict';
import test from 'node:test';
import router from '../../spot-ui-010-f/dex/app/spot-smart-route.js';
import {reviewIntent} from '../../intent-solver-integration-001/intent-model.mjs';
import {totalRouteCost} from '../../lqc-flow-production-readiness-003/route-review.mjs';
import {bindSyntheticQuote, reviewBoundCosts} from './quote-cost.mjs';

const now = 10_000;
const terms = {input: '1', from: 'BNB', to: 'LQC', slippage: 0.5, seconds: 30,
  scenario: 'complete', available: 2n * 10n ** 18n, now};
const draft = () => reviewIntent(terms, globalThis.LQCRouterSDK, router);
const bind = () => bindSyntheticQuote(draft(), now, true);

test('rejects old quote evidence even when the replacement quote has identical terms and times', () => {
  const original = bind();
  const replacement = bind();
  assert.notEqual(original.quote.quoteId, replacement.quote.quoteId);
  assert.ok(reviewBoundCosts(original.quote, original.bound, now).bestRoute);
  const result = reviewBoundCosts(replacement.quote, original.bound, now);
  assert.equal(result.bestRoute, null);
  assert.ok(result.routes.every(route => route.status === 'incomplete' && route.gasNative === null));
});

test('pair, quantity, slippage, expiry and route composition are part of the binding', () => {
  const {quote, bound} = bind();
  for (const change of [{from: 'WBNB'}, {amount: quote.amount * 2n}, {slippage: 1}, {expiresAt: quote.expiresAt + 1}]) {
    assert.equal(reviewBoundCosts({...quote, ...change}, bound, now).bestRoute, null);
  }
  const changed = {...quote, routes: quote.routes.map((route, index) =>
    index === 0 ? {...route, expected: route.expected + 1n} : route)};
  const result = reviewBoundCosts(changed, bound, now);
  assert.equal(result.bestRoute, null);
  assert.equal(totalRouteCost(result.routes[0]), null);
});

test('an expired cost or transplanted cost component suppresses ranking', () => {
  const older = bind();
  const {quote, bound} = bind();
  const foreign = structuredClone(bound);
  foreign.routes[1].legs[0].gas = older.bound.routes[1].legs[0].gas;
  assert.equal(reviewBoundCosts(quote, foreign, now).bestRoute, null);
  const expiredGas = structuredClone(bound);
  expiredGas.routes[1].legs[0].gas.expiresAt = now;
  assert.equal(reviewBoundCosts(quote, expiredGas, now).bestRoute, null);
  assert.equal(reviewBoundCosts(quote, bound, quote.expiresAt).bestRoute, null);
});

test('proven zero total is a number and missing evidence remains unknown', () => {
  const snapshot = draft();
  Object.assign(snapshot.routes[0], {costOut: 0n, gasNative: 0n});
  snapshot.routes[0].legs[0].feeOut = 0n;
  snapshot.routes[1].costOut = null;
  const {quote, bound} = bindSyntheticQuote(snapshot, now, true);
  const result = reviewBoundCosts(quote, bound, now);
  assert.equal(totalRouteCost(result.routes[0]), 0n);
  assert.equal(result.routes[0].gasNative, 0n);
  assert.equal(totalRouteCost(result.routes[1]), null);
  assert.equal(result.bestRoute, null);
});
