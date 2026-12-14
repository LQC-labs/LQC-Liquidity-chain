import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { scope } = require('../spot-ui-010-b/c4/market-store.cjs');
const { parseWindow } = require('../spot-ui-010-b/c5/refresh.cjs');
const { intervals, bucketStart } = require('../spot-ui-010-b/dex/app/spot-market-data.js');

function readBranch(windows) {
  if (!Array.isArray(windows) || !windows.length) throw new Error('missing-window');
  const headers = new Map();
  const batches = [];
  let tip;
  for (const { journal, sourceId, sourceVersion } of windows) {
    const plan = journal[0]?.plan;
    if (!sourceId || !sourceVersion || plan?.chain !== scope.chain || plan.last - plan.first !== 9) {
      throw new Error('invalid-window');
    }
    const batch = parseWindow(journal.map((row) => JSON.stringify(row)).join('\n') + '\n', plan);
    const anchor = journal.find(({ event }) => event === 'anchor');
    if (tip && (tip.height !== anchor.height || tip.hash !== anchor.hash || tip.timestamp !== anchor.timestamp)) {
      throw new Error('noncontiguous-windows');
    }
    for (const header of journal.filter(({ event }) => event === 'anchor' || event === 'header')) {
      headers.set(header.height, header);
      tip = header;
    }
    batches.push({ ...batch, sourceId, sourceVersion });
  }
  return { headers, tip, batches };
}

export function reviewReorganization(store, alternativeWindows) {
  const committed = store.readCommitted();
  const unresolved = (reason) => ({
    kind: 'synthetic', status: 'unverified', reason, checkpoint: committed.checkpoint,
    commonAncestor: null, impact: null,
  });
  let old, alternative;
  try {
    old = readBranch(committed.windows);
    alternative = readBranch(alternativeWindows);
  } catch {
    return unresolved('missing-or-invalid-branch-evidence');
  }

  const checkpoint = committed.checkpoint;
  if (old.tip.height !== checkpoint.height || old.tip.hash !== checkpoint.hash ||
      old.tip.timestamp * 1000 !== checkpoint.time || alternative.tip.height < checkpoint.height) {
    return unresolved('insufficient-tip-coverage');
  }
  let ancestor = null;
  for (const [height, header] of old.headers) {
    const other = alternative.headers.get(height);
    if (!other || other.hash !== header.hash) continue;
    if (other.timestamp !== header.timestamp ||
        (other.parent_hash && header.parent_hash && other.parent_hash !== header.parent_hash)) {
      return unresolved('conflicting-header-identity');
    }
    ancestor = header;
  }
  if (!ancestor) return unresolved('common-ancestor-unverified');
  const commonAncestor = { height: ancestor.height, hash: ancestor.hash, time: ancestor.timestamp * 1000 };
  if (ancestor.height === checkpoint.height) {
    return { kind: 'synthetic', status: 'unchanged', checkpoint, commonAncestor, impact: null };
  }

  const affected = (branch) => branch.batches.filter(({ coverage }) => coverage.last > ancestor.height);
  const prior = affected(old);
  const replacements = affected(alternative);
  const trades = (batches) => batches.flatMap((batch) => batch.trades.filter(({ height }) => height > ancestor.height));
  const times = [old, alternative].flatMap(({ headers }) =>
    [...headers.values()].filter(({ height }) => height > ancestor.height).map(({ timestamp }) => timestamp * 1000));
  const fromTime = times.reduce((minimum, time) => Math.min(minimum, time));
  const toTime = times.reduce((maximum, time) => Math.max(maximum, time));
  const window = ({ coverage, sourceId, sourceVersion }) =>
    ({ first: coverage.first, last: coverage.last, sourceId, sourceVersion });

  return {
    kind: 'synthetic', status: 'review-required', checkpoint, commonAncestor,
    impact: {
      priorBlocks: { first: ancestor.height + 1, last: old.tip.height },
      replacementBlocks: { first: ancestor.height + 1, last: alternative.tip.height },
      priorWindows: prior.map(window), replacementWindows: replacements.map(window),
      priorTradeCount: trades(prior).length, replacementTradeCount: trades(replacements).length,
      aggregation: intervals.map((interval) => ({
        interval, firstBucket: bucketStart(fromTime, interval), lastBucket: bucketStart(toTime, interval),
      })),
    },
  };
}
