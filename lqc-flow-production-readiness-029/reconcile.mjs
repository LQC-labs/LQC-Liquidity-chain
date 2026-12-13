import { createRequire } from 'node:module';
import { dataStatus } from '../lqc-flow-production-readiness-004/data-status.mjs';

const require = createRequire(import.meta.url);
const { scope, combine } = require('../spot-ui-010-b/c4/market-store.cjs');
const { checkpoint, parseWindow, snapshot } = require('../spot-ui-010-b/c5/refresh.cjs');
const identity = (source) => [source?.id, source?.version];
const knownIdentity = (source) => identity(source).every((part) => typeof part === 'string' && part.trim());

export function createReconciler(initialBatches, initialSource) {
  if (!knownIdentity(initialSource)) throw new Error('SOURCE_IDENTITY_REQUIRED');
  let batches = structuredClone(initialBatches);
  const initialCoverage = combine(batches).coverage.at(-1);
  if (!initialCoverage) throw new Error('CHECKPOINT_REQUIRED');
  let edge = { height: initialCoverage.last, hash: initialCoverage.lastHash, time: initialCoverage.to };
  let source = { id: initialSource.id, version: initialSource.version };
  let observedAt = Math.max(...batches.map((batch) => batch.verifiedAt));
  let connection = 'local-only';
  let recovery = 'idle';
  let reason = null;

  function view() {
    return {
      connection, recovery, reason,
      checkpoint: { ...edge }, source: { ...source },
      observation: dataStatus({ id: 'history', kind: 'synthetic', source: source.id, observedAt }),
    };
  }

  function reconcile(candidate, evidence, transportState) {
    function hold(code) {
      recovery = 'review-required';
      reason = code;
      return view();
    }

    connection = transportState === 'available' ? 'local-only' :
      transportState === 'disconnected' ? 'disconnected' : 'unverified';
    if (connection !== 'local-only') return hold('source-unavailable');
    if (!knownIdentity(candidate) || candidate.id !== evidence?.sourceId ||
        candidate.version !== evidence?.sourceVersion) return hold('source-identity-mismatch');
    if (!Array.isArray(evidence.journal) || !evidence.journal.length) return hold('missing-window-evidence');

    const plan = {
      chain: scope.chain, first: edge.height + 1, last: edge.height + 10,
      anchor: edge.hash, anchorTime: edge.time / 1000, maxRequests: 13, maxCu: 280, maxUsd: 0,
    };
    let batch, market;
    try {
      checkpoint(batches, plan);
      const raw = evidence.journal.map((row) => JSON.stringify(row)).join('\n') + '\n';
      batch = parseWindow(raw, plan);
      if (batch.verifiedAt < observedAt) return hold('observation-time-regression');
      market = snapshot([...batches, batch], batch.verifiedAt, { fixture: true });
      if (market.checkpoint?.height !== plan.last) return hold('checkpoint-not-advanced');
    } catch {
      return hold('window-missing-or-inconsistent');
    }

    batches = [...batches, batch];
    edge = market.checkpoint;
    observedAt = batch.verifiedAt;
    source = { id: candidate.id, version: candidate.version };
    recovery = 'reconciled';
    reason = null;
    return view();
  }

  return { view, reconcile };
}
