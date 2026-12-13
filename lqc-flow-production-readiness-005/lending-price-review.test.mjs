import assert from 'node:assert/strict';
import test from 'node:test';
import {createOracleRehearsal} from '../lqc-flow-production-readiness-002/oracle.mjs';
import {reviewLendingPrice} from './lending-price-review.mjs';

const now = 1_000_000;
const market = {base: 'BNB', quote: 'USD', scale: 2, maxConfidenceBps: 100};
const manifest = version => new Map([1, 2, 3].map(index => [
  version + index, {roots: [version + index]}
]));

function fixture({secondaryPrice = 62_001, age = 0, overlap = false} = {}) {
  const manifests = new Map(['primary', 'secondary'].map(version => [version, manifest(version)]));
  if (overlap) manifests.get('secondary').get('secondary1').roots = ['primary1'];

  function read(version, price, publishedAtMs) {
    const engine = createOracleRehearsal(market, manifests, version);
    const observations = [...manifests.get(version).keys()].map(sourceId => ({
      ...market, version: 1, kind: 'synthetic', sourceId, configVersion: version,
      publishedAtMs, receivedAtMs: now, priceAtoms: String(price),
      confidence: {measure: 'absolute-half-width', atoms: '1'}
    }));
    return engine.review(now, new Map([[version, observations]]));
  }
  return {
    primary: read('primary', 60_001, now - age), secondary: read('secondary', secondaryPrice, now),
    manifests, market: 'BNB/USD', scale: 2, now, maxDeviationBps: 500,
    baseScale: 2, collateralAtoms: 1n, debtAtoms: 1n
  };
}

test('uses the lower collateral and higher debt prices with conservative value rounding', () => {
  const input = fixture();
  const result = reviewLendingPrice(input);
  assert.deepEqual(result, {kind: 'synthetic', status: 'diagnostic', market: 'BNB/USD', scale: 2,
    expiresAt: now + 120_000, collateralPriceAtoms: 60_001n, debtPriceAtoms: 62_001n,
    collateralValueAtoms: 600n, debtValueAtoms: 621n});
  assert.deepEqual(reviewLendingPrice({...input, primary: input.secondary, secondary: input.primary}), result);
});

test('honors the 120-second boundary and emits no valuation for stale input', () => {
  const input = fixture({age: 120_000});
  assert.equal(reviewLendingPrice(input).expiresAt, now);
  assert.deepEqual(reviewLendingPrice({...input, now: now + 1}),
    {kind: 'synthetic', status: 'unverified', reason: 'primary-invalid-or-expired-observation'});
});

test('fails closed for shared upstream lineage, excessive deviation or mismatched units', () => {
  assert.equal(reviewLendingPrice(fixture({overlap: true})).reason, 'independence-unverified');
  assert.equal(reviewLendingPrice(fixture({secondaryPrice: 63_001})).status, 'diagnostic');
  assert.equal(reviewLendingPrice(fixture({secondaryPrice: 63_002})).reason, 'excessive-price-deviation');
  assert.equal(reviewLendingPrice({...fixture(), market: 'BNB/USDT'}).reason, 'primary-market-or-price-mismatch');
});

test('withholds results when a valid candidate is the only available price', () => {
  const input = fixture();
  input.primary.candidates = [input.primary.active];
  input.primary.active = {status: 'unavailable'};
  assert.deepEqual(reviewLendingPrice(input),
    {kind: 'synthetic', status: 'unverified', reason: 'primary-active-price-unavailable'});
});
