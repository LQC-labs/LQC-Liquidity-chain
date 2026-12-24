import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCollectionStore } from './store.mjs';

const require = createRequire(import.meta.url);
const { scope } = require('../spot-ui-010-b/c4/market-store.cjs');
const hash = (height) => '0x' + height.toString(16).padStart(64, '0');
const primary = { id: 'fixture-a', version: '1' };
const candidate = { id: 'fixture-b', version: '2' };
const seed = { version: 1, scope, evidence: '0'.repeat(64), verifiedAt: 120_000, trades: [],
  coverage: { first: 1, last: 10, from: 91_000, to: 100_000, firstHash: hash(1), lastHash: hash(10) } };
const setup = () => {
  const directory = mkdtempSync(join(tmpdir(), 'lqc-030-'));
  return { directory, store: openCollectionStore(directory, { batches: [seed], source: primary }) };
};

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


test('committed windows restore the source and checkpoint; the same journal cannot advance twice', () => {
  const { directory, store } = setup();
  const attempt = store.begin(candidate);
  assert.equal(store.commit(attempt, evidence()).storage, 'saved');
  const restored = openCollectionStore(directory);
  assert.equal(restored.view().checkpoint.height, 20);
  assert.deepEqual(restored.view().source, candidate);
  assert.throws(() => restored.commit(attempt, evidence()), /ATTEMPT_NOT_PENDING/);
  const replay = restored.begin(candidate);
  assert.equal(restored.commit(replay, evidence()).storage, 'incomplete');
  assert.equal(restored.view().checkpoint.height, 20);
});

test('interrupted staging leaves a pending collection and the last committed snapshot', () => {
  const { directory, store } = setup();
  const attempt = store.begin(candidate);
  writeFileSync(join(directory, '.stage-interrupted'), '{"unpublished":');
  const restored = openCollectionStore(directory);
  assert.equal(restored.view().storage, 'incomplete');
  assert.equal(restored.view().pending.attempt, attempt);
  assert.deepEqual(restored.view().source, primary);
  assert.equal(restored.view().checkpoint.height, 10);
  assert.throws(() => restored.begin(candidate), /COLLECTION_INCOMPLETE/);
  assert.equal(restored.abandon(attempt).storage, 'saved');
  assert.equal(openCollectionStore(directory).view().checkpoint.height, 10);
});

test('an invalid window remains pending and a valid continuation publishes the same attempt', () => {
  const { directory, store } = setup();
  const attempt = store.begin(candidate);
  const bad = evidence();
  bad.sourceVersion = 'other';
  assert.equal(store.commit(attempt, bad).reason, 'source-identity-mismatch');
  const reopened = openCollectionStore(directory);
  assert.equal(reopened.view().storage, 'incomplete');
  assert.equal(reopened.commit(attempt, evidence()).checkpoint.height, 20);
});
