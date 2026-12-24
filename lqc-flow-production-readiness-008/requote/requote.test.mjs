import assert from 'node:assert/strict';
import test from 'node:test';
import router from '../../spot-ui-010-f/dex/app/spot-smart-route.js';
import {compareIntentSizes} from '../size-comparison.mjs';
import {reviewBoundCosts} from '../quote-binding/quote-cost.mjs';
import {requoteExpiredIntent} from './requote.mjs';

const sdk = globalThis.LQCRouterSDK;
const unit = 10n ** 18n;
const terms = {input: '1', from: 'BNB', to: 'LQC', slippage: 0.5, seconds: 30,
  scenario: 'complete', available: 2n * unit, now: 10_000};
function original(scenario = 'complete') {
  const result = compareIntentSizes({...terms, scenario}, sdk, router);
  return {...result, input: terms.input,
    snapshot: {...result.snapshot, status: 'failed', reason: 'expired', route: 'split'}};
}

test('same-terms refresh creates an independent quote and drops the previous route selection', () => {
  const old = original();
  const next = requoteExpiredIntent(old, terms.available, old.snapshot.expiresAt, sdk, router);
  assert.notEqual(next.snapshot.quoteId, old.snapshot.quoteId);
  assert.equal(next.snapshot.issuedAt, old.snapshot.expiresAt);
  assert.equal(next.snapshot.expiresAt - next.snapshot.issuedAt, 30_000);
  assert.equal(next.snapshot.amount, old.snapshot.amount);
  assert.equal(next.snapshot.route, null);
  assert.equal(next.snapshot.status, 'review');
  assert.ok(next.changes.every(row => row.path === 'same' && row.before.total === row.after.total));
  assert.equal(reviewBoundCosts(next.snapshot, old.rows.find(row => row.selected).bound,
    next.snapshot.issuedAt).bestRoute, null);
});

test('omitted split path and changed cost are reported without using an old path as a replacement', () => {
  const old = original();
  const changedRouter = {
    ...router, createFixtures() {
      const [base] = router.createFixtures();
      return [{...base, quote(terms) {
        const quote = base.quote(terms);
        return quote && {...quote, gasOut: quote.gasOut + 1n};
      }}];
    }
  };
  const next = requoteExpiredIntent(old, terms.available, old.snapshot.expiresAt, sdk, changedRouter);
  const split = next.changes.find(change => change.kind === 'split');
  const single = next.changes.find(change => change.kind === 'single');
  assert.equal(split.path, 'removed');
  assert.equal(split.after, undefined);
  assert.notEqual(single.before.total, single.after.total);
  assert.equal(next.rows.find(row => row.selected).bestRoute, null);
});

test('early refresh is rejected and unknown costs remain unknown after replacement', () => {
  const old = original('missing');
  assert.throws(() => requoteExpiredIntent(old, terms.available, old.snapshot.expiresAt - 1, sdk, router),
    /EXPIRED_QUOTE_REQUIRED/);
  const next = requoteExpiredIntent(old, terms.available, old.snapshot.expiresAt, sdk, router);
  const split = next.changes.find(change => change.kind === 'split');
  assert.equal(split.before.total, null);
  assert.equal(split.after.total, null);
  assert.equal(next.rows.find(row => row.selected).bestRoute, null);
});
