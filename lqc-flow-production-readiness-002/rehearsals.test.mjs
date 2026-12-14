import assert from 'node:assert/strict';
import test from 'node:test';
import {createOracleRehearsal} from './oracle.mjs';
import {compareSyntheticRoutes} from './cost.mjs';

const now = 1_000_000;
const market = {base: 'BNB', quote: 'USD', scale: 2, maxConfidenceBps: 100};
const sources = ['a', 'b', 'c'];
const manifest = roots => new Map(sources.map((id, index) => [id, {roots: [roots[index]]}]));
const sample = (configVersion, age = 0) => sources.map(sourceId => ({
  ...market, version: 1, kind: 'synthetic', configVersion, sourceId,
  publishedAtMs: now - age, receivedAtMs: now, priceAtoms: '60000',
  confidence: {measure: 'absolute-half-width', atoms: '10'}
}));
const rehearsal = () => createOracleRehearsal(market, new Map([
  ['active', manifest(['one', 'two', 'three'])], ['next', manifest(['one', 'two', 'four'])]
]), 'active');

test('candidate success cannot activate a candidate without selection', () => {
  const oracle = rehearsal();
  const batches = new Map([['next', sample('next')]]);
  const review = oracle.review(now, batches);
  assert.equal(review.active.status, 'unavailable');
  assert.equal(review.candidates[0].status, 'accepted');
  oracle.select('next');
  assert.equal(oracle.review(now, batches).active.status, 'accepted');
  oracle.select('active');
  assert.equal(oracle.review(now, new Map([['active', sample('active')]])).active.status, 'unavailable');
});

test('120 second boundary uses publication time and blocks replay', () => {
  const batches = new Map([['active', sample('active', 120_000)]]);
  const oracle = rehearsal();
  assert.equal(oracle.review(now, batches).active.result.expiresAt, now);
  assert.equal(oracle.review(now, batches).active.status, 'unavailable');
  assert.equal(rehearsal().review(now + 1, batches).active.status, 'unavailable');
});

test('same upstream cannot count twice and unsupported scales fail at configuration', () => {
  const oracle = createOracleRehearsal(market, new Map([['active', manifest(['one', 'one', 'two'])]]), 'active');
  assert.equal(oracle.review(now, new Map([['active', sample('active')]])).active.reason, 'CORRELATED_SOURCE_LINEAGE');
  assert.throws(() => createOracleRehearsal({...market, scale: 9}, new Map(), 'active'), /INVALID_AGGREGATION_SCALE/);
});

const scope = 'test-quote';
const component = (id, amountOut, included = false) => ({id, amountOut, included, scope, source: 'fixture', expiresAt: now + 10});
const gas = component('shared', 5n);
const leg = (id, fee) => ({gas, fee: component(id, fee, true)});
const single = {id: 'single', kind: 'single', scope, expiresAt: now + 10, expectedOut: 100n, minimumOut: 80n, legs: [leg('first', 3n)]};
const split = {...single, id: 'split', kind: 'split', expectedOut: 103n, legs: [leg('first', 3n), leg('second', 4n)]};

test('included fees and shared gas are counted once in a split comparison', () => {
  const result = compareSyntheticRoutes(scope, now, [single, split]);
  assert.equal(result.bestRoute, 'split');
  assert.equal(result.routes[1].cost, 5n);
  assert.equal(result.routes[1].netAmountOut, 98n);
});

test('missing, expired and inconsistent costs withhold Best Route', () => {
  const missing = {...split, legs: [leg('first', 3n), {gas}]};
  const mismatch = {...split, legs: [leg('first', 3n), {...leg('second', 4n), gas: {...gas, amountOut: 6n}}]};
  for (const route of [missing, mismatch]) assert.equal(compareSyntheticRoutes(scope, now, [single, route]).bestRoute, null);
  assert.equal(compareSyntheticRoutes(scope, now + 10, [single, split]).bestRoute, null);
});

test('evidenced zero is complete and tied net output has no Best Route', () => {
  const zero = {...single, legs: [{gas: component('zero', 0n), fee: component('no-fee', 0n)}]};
  assert.equal(compareSyntheticRoutes(scope, now, [zero, split]).bestRoute, 'single');
  assert.equal(compareSyntheticRoutes(scope, now, [single, {...split, expectedOut: 100n}]).bestRoute, null);
});
