import assert from 'node:assert/strict';
import test from 'node:test';
import router from '../spot-ui-010-f/dex/app/spot-smart-route.js';
import { compareIntentSizes } from '../lqc-flow-production-readiness-008/size-comparison.mjs';
import { bindQuoteEvidence, reviewQuoteEvidence } from './review.mjs';

const now = 1_000_000;
const sdk = globalThis.LQCRouterSDK;
const terms = { input: '1', from: 'BNB', to: 'LQC', slippage: 0.5, seconds: 30,
  available: 3n * 10n ** 18n, scenario: 'complete', now };
const row = () => compareIntentSizes(terms, sdk, router).rows.find(({ selected }) => selected);

function observations(publishedAtMs) {
  const ids = ['a', 'b', 'c'];
  const manifest = new Map(ids.map((id) => [id, { configVersion: 'local', roots: [id] }]));
  return {
    config: { base: 'BNB', quote: 'LQC', scale: 4, maxConfidenceBps: 100, manifest },
    rows: ids.map((sourceId) => ({ version: 1, kind: 'synthetic', sourceId, configVersion: 'local',
      base: 'BNB', quote: 'LQC', scale: 4, publishedAtMs, receivedAtMs: now, priceAtoms: '936',
      confidence: { measure: 'absolute-half-width', atoms: '1' } })),
  };
}

function bundle(quote, publication = now, blocks = null) {
  const plans = router.compare(router.createFixtures(), { pair: 'BNB:LQC', amountIn: quote.amount });
  return bindQuoteEvidence(quote, [plans.bestSingle, plans.bestSplit].filter(Boolean), observations(publication), blocks);
}

test('same-quote fixture evidence qualifies; the existing UI input lacks same-pair Oracle evidence', () => {
  const { snapshot, bound, evidence } = row();
  const pending = reviewQuoteEvidence(snapshot, bound, evidence, now);
  assert.equal(pending.records.liquidity.status, 'available');
  assert.equal(pending.records.cost.status, 'available');
  assert.equal(pending.bestRoute, null);
  const complete = reviewQuoteEvidence(snapshot, bound, bundle(snapshot), now);
  assert.equal(complete.status, 'available');
  assert.ok(complete.bestRoute);
});

test('different quote, expired price and expired quote suppress route determination', () => {
  const { snapshot, bound } = row();
  assert.equal(reviewQuoteEvidence(snapshot, bound, bundle(row().snapshot), now).bestRoute, null);
  const edge = bundle(snapshot, now - 120_000);
  assert.equal(reviewQuoteEvidence(snapshot, bound, edge, now).records.price.status, 'available');
  assert.equal(reviewQuoteEvidence(snapshot, bound, edge, now + 1).records.price.reason, 'price-expired');
  assert.equal(reviewQuoteEvidence(snapshot, bound, bundle(snapshot), snapshot.expiresAt).bestRoute, null);
  const partial = structuredClone(bound);
  partial.routes[0].nativeGas = null;
  const withheld = reviewQuoteEvidence(snapshot, partial, bundle(snapshot), now);
  assert.equal(withheld.records.cost.status, 'held');
  assert.equal(withheld.bestRoute, null);
});

test('a referenced block in a reorganization range is flagged for review', () => {
  const { snapshot, bound } = row();
  const evidence = bundle(snapshot, now, { liquidity: { chain: 97, height: 18 } });
  const result = reviewQuoteEvidence(snapshot, bound, evidence, now, {
    kind: 'synthetic', status: 'review-required', impact: { priorBlocks: { first: 15, last: 20 } },
  });
  assert.equal(result.records.liquidity.status, 'review-required');
  assert.equal(result.records.cost.status, 'available');
  assert.equal(result.bestRoute, null);
});
