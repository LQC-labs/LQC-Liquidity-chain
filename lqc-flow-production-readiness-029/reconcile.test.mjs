import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createReconciler } from './reconcile.mjs';

const require = createRequire(import.meta.url);
const { scope } = require('../spot-ui-010-b/c4/market-store.cjs');
const hash = (height) => '0x' + height.toString(16).padStart(64, '0');
const primary = { id: 'fixture-a', version: '1' };
const candidate = { id: 'fixture-b', version: '2' };
const seed = { version: 1, scope, evidence: '0'.repeat(64), verifiedAt: 120_000, trades: [],
  coverage: { first: 1, last: 10, from: 91_000, to: 100_000, firstHash: hash(1), lastHash: hash(10) } };
const session = () => createReconciler([seed], primary);

function evidence() {
  const plan = { chain: 97, first: 11, last: 20, anchor: hash(10), anchorTime: 100,
    maxRequests: 13, maxCu: 280, maxUsd: 0 };
  const methods = ['eth_chainId', ...Array(11).fill('eth_getBlockByNumber'), 'eth_getLogs'];
  return {
    sourceId: candidate.id, sourceVersion: candidate.version,
    journal: [
      { event: 'scope', plan, chain: 97, pool: scope.pool, topic: scope.topic },
      ...methods.map((method, i) => ({ event: 'attempt', attempt: i + 1, method, planned_cu: i === 12 ? 280 : i * 20 })),
      { event: 'anchor', height: 10, hash: hash(10), timestamp: 100 },
      ...Array.from({ length: 10 }, (_, i) => ({ event: 'header', height: 11 + i,
        hash: hash(11 + i), parent_hash: hash(10 + i), timestamp: 101 + i })),
      { event: 'window', count: 0, completed: 121 }, { event: 'complete', attempts: 13 },
    ],
  };
}

test('a contiguous window reconciles the declared source and advances the checkpoint', () => {
  const result = session().reconcile(candidate, evidence(), 'available');
  assert.equal(result.recovery, 'reconciled');
  assert.deepEqual(result.source, candidate);
  assert.deepEqual(result.checkpoint, { height: 20, hash: hash(20), time: 110_000 });
  assert.equal(result.observation.kind, 'synthetic');
});

test('wrong chain, anchor, parent link, version, missing header and older collection time hold the checkpoint', () => {
  const changes = [
    (data) => { data.journal[0].chain = 56; },
    (data) => { data.journal.find((row) => row.event === 'anchor').hash = hash(9); },
    (data) => { data.journal.find((row) => row.event === 'header').parent_hash = hash(9); },
    (data) => { data.sourceVersion = '1'; },
    (data) => { data.journal.splice(data.journal.findIndex((row) => row.event === 'header'), 1); },
    (data) => { data.journal.find((row) => row.event === 'window').completed = 119; },
  ];
  for (const change of changes) {
    const reconciler = session();
    const data = evidence();
    change(data);
    const result = reconciler.reconcile(candidate, data, 'available');
    assert.equal(result.connection, 'local-only');
    assert.equal(result.recovery, 'review-required');
    assert.deepEqual(result.checkpoint, reconciler.view().checkpoint);
    assert.equal(result.checkpoint.height, 10);
    assert.deepEqual(result.source, primary);
  }
});

test('a disconnected source holds data until an explicit successful reconciliation', () => {
  const reconciler = session();
  const outage = reconciler.reconcile(candidate, null, 'disconnected');
  assert.equal(outage.connection, 'disconnected');
  assert.equal(outage.recovery, 'review-required');
  assert.equal(outage.checkpoint.height, 10);
  assert.equal(reconciler.reconcile(candidate, evidence(), 'available').checkpoint.height, 20);
  assert.equal(reconciler.reconcile(candidate, evidence(), 'available').checkpoint.height, 20);
  assert.equal(reconciler.view().recovery, 'review-required');
});
