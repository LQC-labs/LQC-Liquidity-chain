import {createHash} from 'node:crypto';

export function requireThat(condition, code) {
    if (!condition) throw new Error(code);
}

export function canonical(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (typeof value === 'number' && Number.isSafeInteger(value)) return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    requireThat(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype, 'INVALID_CANONICAL_VALUE');
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

export const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
export const copy = value => structuredClone(value);
export const equal = (left, right) => digest(left) === digest(right);
export const MOCK_SCOPE = 'RWA-002_OFFLINE_MOCK';
export const mockId = value => typeof value === 'string' && /^mock:[a-zA-Z0-9._:-]{1,120}$/.test(value);
export const address = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/.test(value) && !/^0x0+$/.test(value);
export const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && !/^0+$/.test(value);
export const validDecimals = value => Number.isInteger(value) && value >= 0 && value <= 18;
export const milliseconds = value => Number.isSafeInteger(value) && value > 0;
export const text = value => typeof value === 'string' && value.length > 0 && value.length <= 500;
export const bps = value => Number.isInteger(value) && value >= 0 && value <= 10_000;

export function atoms(value, positive = false) {
    requireThat(typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value), 'INVALID_ATOMS');
    const number = BigInt(value);
    requireThat(number <= (1n << 256n) - 1n && (!positive || number > 0n), 'INVALID_ATOMS');
    return number;
}
export function scale(decimals) {
    requireThat(validDecimals(decimals), 'INVALID_DECIMALS');
    return 10n ** BigInt(decimals);
}
export function ceilDiv(number, denominator) {
    requireThat(number >= 0n && denominator > 0n, 'INVALID_DIVISION');
    return (number + denominator - 1n) / denominator;
}

export const RIGHTS = Object.freeze(['DIRECT_EQUITY', 'CUSTODIAL_ENTITLEMENT', 'TRACKER_CERTIFICATE', 'EQUITY_LINKED_NOTE', 'SYNTHETIC_PRICE']);
export const PRODUCT_TYPES = Object.freeze(['EQUITY', 'ETF', 'SYNTHETIC']);

export function representationKey(record) {
    return digest([record.chainProfileId, record.chainId, record.genesis, record.tokenAddress]);
}
export function assetId(record) {
    return 'mock:asset:' + digest([MOCK_SCOPE, record.providerId, record.providerProductId,
        record.legalInstrumentId, record.underlyingId, record.rightsClass, record.productType,
        record.representationVersion, record.finalTermsDigest, record.entitlementRatio, representationKey(record), record.tokenCodeHash, record.decimals]);
}
export function paymentId(record) {
    return 'mock:payment:' + digest([MOCK_SCOPE, record.symbol, representationKey(record), record.decimals, record.tokenCodeHash]);
}

// Every price is expressed in the exact selected mock payment token at its registered scale per whole product unit.
export function terms({quantityAtoms, productDecimals, priceAtoms, priceScale, paymentDecimals, feeBps, side}) {
    const quantity = atoms(quantityAtoms, true), price = atoms(priceAtoms, true);
    requireThat(bps(feeBps) && ['BUY', 'SELL'].includes(side), 'INVALID_TRADE_TERMS');
    const denominator = scale(productDecimals) * scale(priceScale);
    const numerator = quantity * price * scale(paymentDecimals);
    const gross = side === 'BUY' ? ceilDiv(numerator, denominator) : numerator / denominator;
    const fee = ceilDiv(gross * BigInt(feeBps), 10_000n);
    requireThat(gross > 0n && (side === 'BUY' || gross > fee), 'UNREPRESENTABLE_TRADE');
    const net = side === 'BUY' ? gross + fee : gross - fee;
    atoms(net.toString(), true);
    return {grossAtoms:gross.toString(), feeAtoms:fee.toString(), netPaymentAtoms:net.toString(),
        debitAtoms:(side === 'BUY' ? net : quantity).toString(), creditAtoms:(side === 'BUY' ? quantity : net).toString()};
}
