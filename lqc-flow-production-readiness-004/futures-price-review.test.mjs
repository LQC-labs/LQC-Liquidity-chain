import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewSupply} from '../lqc-flow-production-readiness-002-a/review.mjs';
import {reviewFuturesPrice} from './futures-price-review.mjs';

const now = 1_000_000;
const policy = {market: 'BNB/USD', scale: 2, now, previousPriceAtoms: 60_000, maxMoveRatio: 0.1};
const healthy = () => reviewSupply('healthy', now);

test('uses the active synthetic aggregate through the 120-second boundary', () => {
  const result = reviewFuturesPrice(healthy(), {...policy, now: now + 120_000});
  assert.deepEqual(result, {kind: 'synthetic', status: 'diagnostic', version: 'primary',
    market: 'BNB/USD', scale: 2, priceAtoms: 60_000, expiresAt: now + 120_000});
  assert.equal(reviewFuturesPrice(healthy(), {...policy, now: now + 120_001}).reason,
    'invalid-or-expired-observation');
});

test('withholds the price when the active feed is stale even with an eligible candidate', () => {
  const review = reviewSupply('stale', now);
  assert.equal(review.candidates[0].status, 'accepted');
  assert.deepEqual(reviewFuturesPrice(review, policy),
    {kind: 'synthetic', status: 'unavailable', reason: 'active-price-unavailable'});
});

test('existing Futures circuit breaker and economic unit checks gate diagnostics', () => {
  assert.equal(reviewFuturesPrice(healthy(), {...policy, previousPriceAtoms: 50_000}).reason,
    'price-move-circuit-breaker');
  assert.equal(reviewFuturesPrice(healthy(), {...policy, market: 'BNB/USDT'}).reason,
    'market-or-price-mismatch');
  assert.equal(reviewFuturesPrice(healthy(), {...policy, scale: 3}).status, 'unavailable');
  assert.equal(reviewFuturesPrice(healthy(), {...policy, maxMoveRatio: NaN}).status, 'unavailable');
});
