import {ethers} from 'ethers';
import {requireThat,digest} from '../../lqc-flow-stocks-rwa-002/src/model.mjs';

const hash=value=>ethers.id(value);
const evidence=value=>'0x'+value;
const scale=10n**12n;

// Uses the original RWA003 quote revalidation, including the underlying RWA002
// Router and eligibility checks. Deployment mapping is explicit and mock-only.
export function bindOrder({service,session,quote,account,wallet,chainId,venue,stock,payment,asset,paymentRecord,
    intentId,totalQuantity,policyVersion,corporateVersion,epoch,nonce}){
    const comparison=service.compareQuotes(session,[quote.id]);
    const current=comparison.quotes[0];
    requireThat(current.rwa003Digest===quote.rwa003Digest&&current.digest===quote.digest&&digest(quote.rwa003Binding)===current.rwa003Digest&&quote.rwa003ExpiresAt===quote.rwa003Binding.expiresAt&&
        current.assetId===asset.id&&current.providerId===asset.providerId&&
        current.paymentId===paymentRecord.id&&asset.decimals===6&&paymentRecord.decimals===18&&
        paymentRecord.symbol==='LQUSD'&&asset.status==='MOCK_ONLY'&&current.operationalTradeEnabled!==true,
        'RWA_EXECUTION_BINDING_MISMATCH');
    requireThat(BigInt(quote.rwa003Binding.corporateRevision)===BigInt(corporateVersion),'RWA_CORPORATE_REVISION_MISMATCH');
    const quantity=BigInt(current.quantityAtoms)*scale;
    const pay=BigInt(current.netPaymentAtoms);
    const buy=current.side==='BUY';
    requireThat(buy||current.side==='SELL','RWA_INVALID_SIDE');
    return {account,wallet,chainId,execution:venue,providerId:hash(current.providerId),productId:hash(current.assetId),
        stock,payment,side:buy?0:1,intentId,totalQuantity,quantity,paymentAmount:pay,maxCost:buy?pay:quantity,
        minReceive:buy?quantity:pay,quoteId:hash(current.id),quoteDigest:evidence(current.rwa003Digest),
        eligibility:evidence(current.eligibilityDigest),providerEvidence:evidence(quote.rwa003Binding.providerEvidenceDigest),
        priceEvidence:evidence(quote.rwa003Binding.priceEvidenceDigest),riskDigest:evidence(quote.rwa003Binding.policyDigest),
        policyVersion,corporateVersion,epoch,nonce,deadline:BigInt(Math.floor(quote.rwa003Binding.expiresAt/1000)),
        observedAt:BigInt(Math.floor(Math.min(current.prices.underlying.observedAt,current.prices.token.observedAt,current.prices.payment.observedAt)/1000))};
}

export function mockIntentStatus(service,session,orderId){
    const order=service.queryOrder(session,orderId);
    return {orderId,providerStatus:order.providerStatus,providerReservation:order.reservation,
        providerReconciliation:order.reconciliationStatus,independentFinality:false,spendable:false};
}
