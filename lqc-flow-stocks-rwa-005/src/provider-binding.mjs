import {ethers} from 'ethers';
import {digest,requireThat} from '../../lqc-flow-stocks-rwa-002/src/model.mjs';

// Canonical mock adapter preimage for the existing providerOrderId scheme.
// Used by future RWA settlement admission; provider response is matched
// against the exact ID before a provider observation may be recorded.
export function providerBinding(quote,orderId) {
    requireThat(typeof orderId==='string'&&orderId.startsWith('mock:')&&typeof quote.providerId==='string'&&
        typeof quote.providerProductId==='string'&&typeof quote.rwa003Digest==='string','MOCK_BINDING_REQUIRED');
    const providerOrderId=`${quote.providerId}:order:${orderId}`;
    return {orderId,providerId:quote.providerId,productId:quote.providerProductId,providerOrderId,
        providerOrderHash:ethers.id(providerOrderId),quoteId:quote.id,quoteDigest:quote.rwa003Digest,
        quantityAtoms:quote.quantityAtoms,priceAtoms:quote.priceAtoms,priceScale:quote.priceScale,feeAtoms:quote.feeAtoms,
        policyVersion:quote.rwa003Binding.version,corporateRevision:quote.rwa003Binding.corporateRevision};
}
export function bindProviderFill(binding,quote,order,fill) {
    requireThat(order.orderId===binding.orderId&&order.providerId===binding.providerId&&
        order.reconciliationStatus==='RECONCILIATION_HOLD'&&order.events.every(e=>e.providerOrderId===binding.providerOrderId&&e.productId===binding.productId)&&
        fill.orderId===binding.orderId&&fill.providerId===binding.providerId&&fill.assetId===quote.assetId&&
        fill.quoteDigest===quote.digest&&fill.priceAtoms===binding.priceAtoms&&fill.scale===binding.priceScale&&
        BigInt(fill.quantityAtoms)>0n&&BigInt(fill.quantityAtoms)<=BigInt(binding.quantityAtoms),'PROVIDER_FILL_BINDING_MISMATCH');
    return {binding,fillId:fill.fillId,fillDigest:digest(fill),evidenceDigest:digest({binding,fill}),financialStatus:'RECONCILIATION_HOLD'};
}
