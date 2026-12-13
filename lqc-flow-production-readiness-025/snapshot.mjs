import { dataStatus, validityAt } from '../lqc-flow-production-readiness-004/data-status.mjs';
import { createReadRegistry } from '../lqc-flow-production-readiness-012/read-interface.mjs';
import { aggregateSynthetic } from '../lqc-oracle-independence-002/observation.mjs';
import { bindSyntheticQuote, reviewBoundCosts } from '../lqc-flow-production-readiness-008/quote-binding/quote-cost.mjs';

const timestamp = (value) => Number.isSafeInteger(value) && value > 0;
const hold = (reason, metadata = null) => ({ status: 'held', reason, metadata, result: null });

export async function reviewArchive(replay, now) {
  const adapter = replay.adapter();
  const registry = createReadRegistry([adapter], adapter.id);
  const frame = replay.view();
  const read = await registry.read('price', now);
  const coverage = frame.coverage;
  const metadata = {
    ...(read.metadata ?? frame.observation), adapter: read.adapter, version: read.version,
    connection: read.connection, blockRange: coverage, tradedAt: frame.tradeAt,
  };
  if (read.status !== 'available') return hold(read.reason ?? read.status, metadata);
  if (!coverage || coverage.last !== read.payload.checkpoint ||
      coverage.last !== frame.lastVerifiedHeight ||
      coverage.headerCount !== coverage.last - coverage.first + 1 ||
      read.metadata.source !== frame.observation.source ||
      read.metadata.observedAt !== frame.observation.observedAt ||
      read.payload.tradeAt !== frame.tradeAt) {
    return hold('incomplete-or-inconsistent-block-evidence', metadata);
  }
  // A verified collection window supplies coverage, while the last trade has its own time.
  // An archived trade is never passed to the synthetic Oracle or Cost Engine.
  return {
    status: 'archive-only',
    metadata,
    price: hold('historical-trade-without-oracle-evidence'),
    cost: hold('no-quote-cost-evidence'),
  };
}

function reviewPrice(price, now) {
  if (!price || !Array.isArray(price.rows) || !price.rows.length) return hold('missing-price-observations');
  if (price.rows.some((row) => row?.kind !== 'synthetic')) return hold('non-synthetic-price-input');
  const observations = price.rows.map(({ sourceId, publishedAtMs, receivedAtMs }) =>
    ({ sourceId, publishedAtMs, receivedAtMs }));
  try {
    const result = aggregateSynthetic({ ...price.config, now }, price.rows);
    const metadata = dataStatus({
      id: 'price', kind: 'synthetic', source: 'local Oracle aggregation',
      observedAt: result.observedAt, expiresAt: result.expiresAt,
    });
    return { status: 'available', metadata, observations, result };
  } catch (error) {
    return { ...hold(error.message), observations };
  }
}

// The existing quote binding captures the cost evidence at quote construction.
export function captureSyntheticCost(draft, issuedAt, comparable) {
  return { ...bindSyntheticQuote(draft, issuedAt, comparable), observedAt: issuedAt };
}

function reviewCost(cost, now) {
  const { quote, bound, observedAt } = cost ?? {};
  if (quote?.kind !== 'synthetic' || !timestamp(quote.issuedAt) ||
      !timestamp(quote.expiresAt) || quote.expiresAt <= quote.issuedAt ||
      !timestamp(observedAt) || observedAt !== quote.issuedAt || observedAt > now) {
    return hold('missing-or-invalid-quote-cost-observation');
  }
  const metadata = {
    ...dataStatus({ id: 'quote', kind: 'synthetic', source: 'intent-synthetic-quote',
      observedAt, expiresAt: quote.expiresAt }),
    quoteIssuedAt: quote.issuedAt,
  };
  if (validityAt(metadata, now) === 'expired') return hold('quote-expired', metadata);
  if (!Array.isArray(quote.routes) || !quote.routes.length || !Array.isArray(bound?.routes)) {
    return hold('incomplete-cost-evidence', metadata);
  }
  let result;
  try {
    result = reviewBoundCosts(quote, bound, now);
  } catch {
    return hold('invalid-quote-or-cost-evidence', metadata);
  }
  if (result.routes.some((route) => route.status !== 'complete')) {
    return { ...hold('incomplete-or-expired-cost-evidence', metadata),
      componentStates: result.routes.map(({ id, statuses }) => ({ id, statuses })) };
  }
  return { status: 'available', metadata, result };
}

export function reviewSyntheticSnapshot({ price, cost }, now) {
  if (!timestamp(now)) throw new Error('INVALID_REVIEW_TIME');
  return { kind: 'synthetic', reviewedAt: now, price: reviewPrice(price, now), cost: reviewCost(cost, now) };
}
