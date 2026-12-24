import { dataStatus } from '../lqc-flow-production-readiness-004/data-status.mjs';
import { reviewSyntheticSnapshot } from '../lqc-flow-production-readiness-025/snapshot.mjs';

const quoteKey = (quote) => JSON.stringify([
  quote.quoteId, quote.from, quote.to, String(quote.amount), quote.slippage, quote.scenario,
  quote.issuedAt, quote.expiresAt, quote.routes.map(({ kind, legs }) =>
    [kind, legs.map(({ dex, amountIn }) => [dex, String(amountIn)])]),
]);

export function bindQuoteEvidence(quote, plans, price = null, blocks = null) {
  return {
    key: quoteKey(quote),
    liquidity: plans.map(({ kind, legs }) => ({ kind, legs: legs.map((leg) => ({
      source: leg.source, pair: leg.pair, provider: leg.providerName, providerId: leg.providerId,
      amountIn: leg.amountIn, capacity: leg.capacity,
    })) })),
    price: price && structuredClone(price),
    blocks: blocks && structuredClone(blocks),
  };
}

function matchesLiquidity(quote, routes) {
  return Array.isArray(routes) && routes.length === quote.routes.length && quote.routes.every((route) => {
    const evidence = routes.find(({ kind }) => kind === route.kind);
    return evidence?.legs?.length === route.legs.length && route.legs.every((leg, index) => {
      const item = evidence.legs[index];
      return item?.source === 'synthetic' && item.pair === quote.from + ':' + quote.to &&
        item.provider === leg.dex && item.providerId && item.amountIn === leg.amountIn &&
        typeof item.capacity === 'bigint' && item.capacity >= item.amountIn;
    });
  });
}

const held = (reason, metadata = null) => ({ status: 'held', reason, metadata });
const affected = (block, reorg) => block?.chain === 97 && reorg?.kind === 'synthetic' &&
  reorg.status === 'review-required' && block.height >= reorg.impact?.priorBlocks?.first &&
  block.height <= reorg.impact?.priorBlocks?.last;

export function reviewQuoteEvidence(quote, bound, evidence, now, reorg = null) {
  if (quote?.kind !== 'synthetic') return {
    status: 'held', metadata: null, bestRoute: null,
    records: { liquidity: held('missing-quote'), price: held('missing-quote'), cost: held('missing-quote') },
  };
  const matched = evidence?.key === quoteKey(quote);
  const price = matched ? evidence.price : null;
  const priceEligible = price?.config?.base === quote.from && price?.config?.quote === quote.to &&
    Array.isArray(price.rows) && price.rows.every((row) => row?.receivedAtMs <= quote.issuedAt);
  const { price: priceResult, cost } = reviewSyntheticSnapshot({
    price: priceEligible ? price : null,
    cost: { quote, bound, observedAt: quote.issuedAt },
  }, now);
  const liquidityMetadata = matched && dataStatus({
    id: 'liquidity', kind: 'synthetic', source: 'Router SDK local pool fixtures',
    observedAt: quote.issuedAt, expiresAt: quote.expiresAt,
  });
  const liquidity = !matched || !matchesLiquidity(quote, evidence.liquidity) || now < quote.issuedAt
    ? held('liquidity-unverified')
    : now >= quote.expiresAt ? held('quote-expired', liquidityMetadata)
      : { status: 'available', metadata: liquidityMetadata };
  const publications = priceResult.observations?.map(({ publishedAtMs }) => publishedAtMs) ?? [];
  const latestPublication = publications.reduce((latest, value) => Math.max(latest, value), 0);
  const expiredPrice = priceResult.status === 'held' && Number.isSafeInteger(latestPublication) &&
    latestPublication > 0 && now - latestPublication > 120_000;
  const records = { liquidity, price: expiredPrice ? held('price-expired', dataStatus({
    id: 'price', kind: 'synthetic', source: 'local Oracle observations',
    observedAt: latestPublication, expiresAt: latestPublication + 120_000,
  })) : priceResult, cost: cost.componentStates?.some(({ statuses }) =>
    Object.values(statuses).includes('expired')) ? { ...cost, reason: 'cost-expired' } : cost };
  // Attached references can withhold a result. They cannot establish positive evidence.
  for (const [domain, record] of Object.entries(records)) {
    if (matched && affected(evidence.blocks?.[domain], reorg)) {
      records[domain] = { ...held('reorg-review', record.metadata), status: 'review-required' };
    }
  }
  const status = Object.values(records).some((record) => record.status === 'review-required') ? 'review-required' :
    Object.values(records).every((record) => record.status === 'available') ? 'available' : 'held';
  return { status, reason: records.cost.reason, metadata: cost.metadata, records,
    bestRoute: status === 'available' ? cost.result.bestRoute : null };
}
