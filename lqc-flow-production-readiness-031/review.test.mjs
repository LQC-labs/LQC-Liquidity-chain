import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCollectionStore } from '../lqc-flow-production-readiness-030/store.mjs';
import { reviewReorganization } from './review.mjs';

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



function fork() {
  const alternate = evidence();
  const headers = alternate.journal.filter(({ event }) => event === 'header');
  for (const row of headers.slice(4)) {
    row.hash = hash(row.height + 100);
    if (row.height > 15) row.parent_hash = hash(row.height + 99);
    row.timestamp += 30;
  }
  alternate.journal.find(({ event }) => event === 'window').completed = 160;
  const block = headers[4];
  alternate.journal.find(({ event }) => event === 'window').count = 1;
  alternate.journal.splice(-2, 0, { event: 'swap', height: block.height, block_hash: block.hash,
    tx_hash: hash(500), tx_index: 0, log_index: 0, timestamp: block.timestamp,
    amounts: ['100', '0', '0', '200'] });
  return alternate;
}

function committedStore() {
  const { directory, store } = setup();
  store.commit(store.begin(candidate), evidence());
  return { directory, store: openCollectionStore(directory) };
}

test('fork inside a completed window identifies rollback blocks and aggregate bucket coverage', () => {
  const { directory, store } = committedStore();
  const contents = () => readdirSync(directory).map((file) => readFileSync(join(directory, file), 'utf8'));
  const before = contents();
  const report = reviewReorganization(store, [fork()]);
  assert.equal(report.status, 'review-required');
  assert.equal(report.commonAncestor.height, 14);
  assert.deepEqual(report.impact.priorBlocks, { first: 15, last: 20 });
  assert.deepEqual(report.impact.priorWindows.map(({ first, last }) => [first, last]), [[11, 20]]);
  assert.deepEqual(report.impact.aggregation.find(({ interval }) => interval === '1m'),
    { interval: '1m', firstBucket: 60_000, lastBucket: 120_000 });
  assert.equal(report.impact.priorTradeCount, 0);
  assert.equal(report.impact.replacementTradeCount, 1);
  assert.equal(store.view().checkpoint.height, 20);
  assert.deepEqual(contents(), before);
});

test('same branch is unchanged; broken or missing alternative evidence is unverified', () => {
  const { store } = committedStore();
  assert.equal(reviewReorganization(store, [evidence()]).status, 'unchanged');
  assert.equal(reviewReorganization(store, []).impact, null);
  const broken = fork();
  broken.journal.find(({ event }) => event === 'header').parent_hash = hash(999);
  assert.equal(reviewReorganization(store, [broken]).status, 'unverified');
});

test('a valid but disjoint branch has no verified common ancestor', () => {
  const { store } = committedStore();
  const other = evidence();
  const anchor = other.journal.find(({ event }) => event === 'anchor');
  anchor.hash = other.journal[0].plan.anchor = hash(210);
  for (const row of other.journal.filter(({ event }) => event === 'header')) {
    row.hash = hash(row.height + 200);
    row.parent_hash = hash(row.height + 199);
  }
  assert.equal(reviewReorganization(store, [other]).reason, 'common-ancestor-unverified');
});
