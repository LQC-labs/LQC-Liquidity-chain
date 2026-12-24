import {readActiveSyntheticPrice} from '../lqc-flow-production-readiness-004/futures-price-review.mjs';

const BPS = 10_000n;
const MAX_DEVIATION_BPS = 2_000;
const unverified = reason => ({kind: 'synthetic', status: 'unverified', reason});

function rootsFor(price, manifests) {
  const manifest = manifests.get(price.version);
  if (!Array.isArray(price.accepted) || price.accepted.length < 3 ||
      new Set(price.accepted).size !== price.accepted.length) return null;

  const roots = new Set();
  for (const id of price.accepted) {
    const origins = manifest?.get(id)?.roots;
    if (!Array.isArray(origins) || !origins.length) return null;
    for (const origin of origins) {
      if (typeof origin !== 'string' || !origin.trim() || roots.has(origin)) return null;
      roots.add(origin);
    }
  }
  return roots;
}

// Two independently evaluated active aggregates for one asset and quote currency.
// Amounts are base-asset atoms; outputs are diagnostic values in quote-currency atoms.
export function reviewLendingPrice({primary, secondary, ...config}) {
  const {market, scale, manifests, maxDeviationBps, baseScale, collateralAtoms, debtAtoms} = config;
  if (!/^[A-Z][A-Z0-9]{1,15}\/[A-Z][A-Z0-9]{1,15}$/.test(market) ||
      !Number.isInteger(scale) || scale < 0 || scale > 8 ||
      !Number.isInteger(baseScale) || baseScale < 0 || baseScale > 18 ||
      !Number.isInteger(maxDeviationBps) || maxDeviationBps < 1 || maxDeviationBps > MAX_DEVIATION_BPS ||
      !(manifests instanceof Map) || typeof collateralAtoms !== 'bigint' || collateralAtoms < 0n ||
      typeof debtAtoms !== 'bigint' || debtAtoms < 0n) {
    return unverified('invalid-lending-review-input');
  }
  const a = readActiveSyntheticPrice(primary, config);
  const b = readActiveSyntheticPrice(secondary, config);
  if (a.status !== 'validated') return unverified('primary-' + a.reason);
  if (b.status !== 'validated') return unverified('secondary-' + b.reason);

  const aRoots = rootsFor(a, manifests);
  const bRoots = rootsFor(b, manifests);
  if (a.version === b.version || !aRoots || !bRoots || [...aRoots].some(root => bRoots.has(root))) {
    return unverified('independence-unverified');
  }

  const collateralPriceAtoms = BigInt(Math.min(a.priceAtoms, b.priceAtoms));
  const debtPriceAtoms = BigInt(Math.max(a.priceAtoms, b.priceAtoms));
  if ((debtPriceAtoms - collateralPriceAtoms) * BPS > collateralPriceAtoms * BigInt(maxDeviationBps)) {
    return unverified('excessive-price-deviation');
  }

  const baseUnit = 10n ** BigInt(baseScale);
  return {
    kind: 'synthetic', status: 'diagnostic', market, scale,
    expiresAt: Math.min(a.expiresAt, b.expiresAt),
    collateralPriceAtoms, debtPriceAtoms,
    collateralValueAtoms: collateralAtoms * collateralPriceAtoms / baseUnit,
    debtValueAtoms: (debtAtoms * debtPriceAtoms + baseUnit - 1n) / baseUnit
  };
}
