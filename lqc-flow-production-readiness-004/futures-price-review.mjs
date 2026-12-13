import {priceCircuitBreaker} from '../dex/app/futures/oracle-guard.js';

const MAX_SOURCE_AGE_MS = 120_000;
const unavailable = reason => ({kind: 'synthetic', status: 'unavailable', reason});

// Validate the active aggregate at the point of use, independently of product risk rules.
export function readActiveSyntheticPrice(review, {market, scale, now}) {
  if (!Number.isSafeInteger(now) || now <= 0) return unavailable('invalid-risk-input');
  const active = review?.active;
  if (active?.status !== 'accepted' || active.result?.kind !== 'synthetic') {
    return unavailable('active-price-unavailable');
  }
  const result = active.result;
  if (result.market !== market || result.scale !== scale ||
      !Number.isSafeInteger(result.price) || result.price <= 0) {
    return unavailable('market-or-price-mismatch');
  }
  if (!Number.isSafeInteger(result.observedAt) || result.observedAt <= 0 || result.observedAt > now ||
      !Number.isSafeInteger(result.expiresAt) || result.expiresAt !== result.observedAt + MAX_SOURCE_AGE_MS ||
      now > result.expiresAt) {
    return unavailable('invalid-or-expired-observation');
  }
  return {kind: 'synthetic', status: 'validated', version: active.version, market, scale,
    priceAtoms: result.price, expiresAt: result.expiresAt, accepted: result.accepted};
}

// Evaluate a synthetic active Oracle result for a read-only Futures risk review.
export function reviewFuturesPrice(review, {market, scale, now, previousPriceAtoms, maxMoveRatio}) {
  if (!Number.isSafeInteger(now) || now <= 0 ||
      !Number.isSafeInteger(previousPriceAtoms) || previousPriceAtoms <= 0 ||
      !Number.isFinite(maxMoveRatio) || maxMoveRatio <= 0) {
    return unavailable('invalid-risk-input');
  }
  const price = readActiveSyntheticPrice(review, {market, scale, now});
  if (price.status !== 'validated') return price;
  const decision = priceCircuitBreaker({previousPrice: previousPriceAtoms, nextPrice: price.priceAtoms, maxMoveRatio});
  if (!decision.allowed) return unavailable('price-move-circuit-breaker');
  return {kind: 'synthetic', status: 'diagnostic', version: price.version, market, scale,
    priceAtoms: price.priceAtoms, expiresAt: price.expiresAt};
}
