import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createReconciler } from '../lqc-flow-production-readiness-029/reconcile.mjs';

const require = createRequire(import.meta.url);
const { writeCache } = require('../spot-ui-010-b/c5/refresh.cjs');
const revisionName = (index) => String(index).padStart(12, '0') + '.json';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));

function publish(directory, index, record) {
  const temporary = join(directory, '.stage-' + randomUUID());
  writeCache(temporary, record);
  try {
    // Linking a complete file gives each revision exactly one writer, even across processes.
    linkSync(temporary, join(directory, revisionName(index)));
  } finally {
    unlinkSync(temporary);
  }
}

export function openCollectionStore(directory, { batches, source } = {}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  function restore() {
    const files = readdirSync(directory).filter((file) => /^\d{12}\.json$/.test(file)).sort();
    if (!files.length) return null;
    const seed = read(join(directory, files[0]));
    if (seed.kind !== 'seed' || seed.version !== 1) throw new Error('INVALID_SEED_RECORD');
    const reconciler = createReconciler(seed.batches, seed.source);
    let view = reconciler.view();
    let pending = null;
    const windows = [];
    for (const [index, file] of files.entries()) {
      if (file !== revisionName(index)) throw new Error('REVISION_GAP');
      if (index === 0) continue;
      const entry = read(join(directory, file));
      if (entry.kind === 'begin' && !pending && typeof entry.attempt === 'string' && entry.first === view.checkpoint.height + 1) {
        pending = entry;
      } else if (entry.kind === 'commit' && pending && entry.attempt === pending.attempt) {
        view = reconciler.reconcile(pending.source, entry.evidence, 'available');
        if (view.recovery !== 'reconciled') throw new Error('INVALID_COMMITTED_WINDOW');
        windows.push(entry.evidence);
        pending = null;
      } else if (entry.kind === 'abandon' && pending && entry.attempt === pending.attempt) {
        pending = null;
      } else {
        throw new Error('INVALID_REVISION');
      }
    }
    return { next: files.length, reconciler, view, pending, windows };
  }

  if (!restore()) {
    createReconciler(batches, source);
    try {
      publish(directory, 0, { version: 1, kind: 'seed', batches, source });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }

  function summary({ view, pending }) {
    return { ...view, storage: pending ? 'incomplete' : 'saved', pending };
  }

  return {
    view: () => summary(restore()),
    readCommitted() {
      const { view, windows } = restore();
      return { checkpoint: view.checkpoint, windows };
    },
    begin(candidate) {
      const state = restore();
      if (state.pending) throw new Error('COLLECTION_INCOMPLETE');
      if (![candidate?.id, candidate?.version].every((part) => typeof part === 'string' && part.trim())) {
        throw new Error('SOURCE_IDENTITY_REQUIRED');
      }
      const attempt = randomUUID();
      publish(directory, state.next, { kind: 'begin', attempt, source: { id: candidate.id, version: candidate.version },
        first: state.view.checkpoint.height + 1 });
      return attempt;
    },
    commit(attempt, evidence) {
      const state = restore();
      if (!state.pending || state.pending.attempt !== attempt) throw new Error('ATTEMPT_NOT_PENDING');
      const result = state.reconciler.reconcile(state.pending.source, evidence, 'available');
      if (result.recovery !== 'reconciled') return { ...summary(state), reason: result.reason };
      publish(directory, state.next, { kind: 'commit', attempt, evidence });
      return summary(restore());
    },
    abandon(attempt) {
      const state = restore();
      if (!state.pending || state.pending.attempt !== attempt) throw new Error('ATTEMPT_NOT_PENDING');
      publish(directory, state.next, { kind: 'abandon', attempt });
      return summary(restore());
    },
  };
}
