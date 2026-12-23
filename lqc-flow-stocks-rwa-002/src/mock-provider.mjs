import {copy,digest,terms,requireThat,MOCK_SCOPE} from './model.mjs';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const adapterArtifactHash=createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex');

export const OPERATIONS = Object.freeze(['getCapabilities','getAssetDescriptor','getEligibility','getMarketStatus',
    'requestQuote','submitOrder','queryOrder','requestCancel','getSettlementEvidence','getCustodyAndSupply',
    'getCorporateActions','requestRedemption']);

// Both profiles implement the same adapter contract. Their instruments, prices, fees, market windows and
// eligibility data are independent fixture records. No network implementation is present.
export function buildMockProvider({profile, products, paymentRecords, clock, executionPermit, window}) {
    requireThat(profile.adapterVersion===1&&profile.adapterArtifactHash===adapterArtifactHash,'MOCK_ADAPTER_HASH_MISMATCH');
    const productMap = new Map(products.map(row=>[row.descriptor.providerProductId,copy(row)]));
    const paymentMap = new Map(paymentRecords.map(row=>[row.id,copy(row)]));
    const eligible = new Map(), orders = new Map();
    let market = {...window,version:1,halted:false}, fault = 'NONE', delayMs = 0, eligibilityRevision = 0, lastQuote = null;
    const product = id => {const row=productMap.get(id);requireThat(row,'PROVIDER_PRODUCT_NOT_FOUND');return row;};
    const ready = () => requireThat(fault!=='UNAVAILABLE','MOCK_PROVIDER_UNAVAILABLE');
    const permit = value => requireThat(value===executionPermit,'MOCK_GATEWAY_PERMIT_REQUIRED');
    function getMarketStatus(productId) {
        ready(); product(productId);
        const now=clock.now();
        return {scope:MOCK_SCOPE,providerId:profile.id,productId,version:market.version,opensAt:market.start,closesAt:market.end,
            status:market.halted?'HALTED':now>=market.start&&now<market.end?'OPEN':'CLOSED'};
    }
    function getEligibility(request) {
        ready(); const descriptor=product(request.productId).descriptor;
        const entry=eligible.get(request.subject);
        const permitted=entry && entry.wallet===request.wallet && entry.allowed===true && entry.expiresAt>clock.now() &&
            entry.region===descriptor.regionPolicy && entry.investorClass===descriptor.investorClass;
        const record={scope:MOCK_SCOPE,providerId:profile.id,productId:request.productId,subject:request.subject,wallet:request.wallet,
            action:request.action,eligible:Boolean(permitted),region:entry?.region??'MOCK_UNKNOWN',investorClass:entry?.investorClass??'MOCK_UNKNOWN',
            expiresAt:entry?.expiresAt??0,revision:eligibilityRevision};
        return {...record,evidenceDigest:digest(record)};
    }
    function requestQuote(request) {
        ready(); const row=product(request.productId), payment=paymentMap.get(request.paymentId);
        requireThat(payment && Object.hasOwn(row.prices,payment.symbol),'PROVIDER_PAYMENT_NOT_SUPPORTED');
        requireThat(getMarketStatus(request.productId).status==='OPEN','MARKET_NOT_OPEN');
        requireThat(getEligibility({...request,action:'TRADE'}).eligible,'PROVIDER_ELIGIBILITY_HOLD');
        const priceAtoms=row.prices[payment.symbol], issuedAt=clock.now();
        const params={quantityAtoms:request.quantityAtoms,productDecimals:row.descriptor.decimals,priceAtoms,priceScale:row.priceScale,
            paymentDecimals:payment.decimals,feeBps:row.feeBps,side:request.side};
        let response={scope:MOCK_SCOPE,providerId:profile.id,productId:request.productId,requestId:request.requestId,
            requestDigest:digest(request),quoteId:`${profile.id}:quote:${request.requestId}`,issuedAt,expiresAt:issuedAt+row.ttlMs,
            paymentId:payment.id,side:request.side,quantityAtoms:request.quantityAtoms,priceAtoms,priceScale:row.priceScale,
            minQuantityAtoms:row.descriptor.minQuantityAtoms,feeBps:row.feeBps,...terms(params)};
        if(fault==='WRONG_PRODUCT')response.productId='mock:wrong-product';
        if(fault==='WRONG_FEE')response.feeAtoms='0';
        if(fault==='WRONG_PRICE')response.priceAtoms='0';
        if(fault==='REPLAY_RESPONSE'&&lastQuote)response=copy(lastQuote);
        if(delayMs)clock.advance(delayMs);
        if(fault==='TIMEOUT_QUOTE')throw Error('MOCK_QUOTE_TIMEOUT');
        lastQuote=copy(response); return copy(response);
    }
    function appendEvent(order, status) {
        const sequence=order.events.length+1;
        const event={scope:MOCK_SCOPE,providerId:profile.id,orderId:order.orderId,productId:order.productId,
            providerOrderId:order.providerOrderId,eventId:`${order.providerOrderId}:${sequence}`,sequence,status,at:clock.now(),
            settlement:'RECONCILIATION_HOLD'};
        order.events.push(event); return copy(event);
    }
    function submitOrder(request, authorizationPermit) {
        permit(authorizationPermit); ready(); product(request.productId);
        const existing=orders.get(request.orderId);
        if(existing){requireThat(existing.requestDigest===digest(request),'PROVIDER_ORDER_CONFLICT');return copy(existing.events[0]);}
        const order={orderId:request.orderId,productId:request.productId,providerOrderId:`${profile.id}:order:${request.orderId}`,
            requestDigest:digest(request),events:[]};
        orders.set(request.orderId,order);
        const event=appendEvent(order,'ACKNOWLEDGED');
        if(fault==='TIMEOUT_AFTER_ACCEPT')throw Error('MOCK_SUBMISSION_UNKNOWN');
        return event;
    }
    function queryOrder(orderId) {
        ready(); const row=orders.get(orderId);
        requireThat(row,'MOCK_ORDER_UNKNOWN'); return copy(row.events);
    }
    function requestCancel(orderId,authorizationPermit) {
        permit(authorizationPermit); ready(); const row=orders.get(orderId);
        requireThat(row && row.events.at(-1).status==='ACKNOWLEDGED','MOCK_CANCEL_UNAVAILABLE');
        return appendEvent(row,'CANCEL_REQUESTED');
    }
    const adapter=Object.freeze({
        getCapabilities:()=>({scope:MOCK_SCOPE,providerId:profile.id,model:profile.model,adapterVersion:profile.adapterVersion,adapterArtifactHash,operations:[...OPERATIONS],externalConnection:false}),
        getAssetDescriptor:id=>{ready();return copy(product(id).descriptor);},
        getEligibility,getMarketStatus,requestQuote,submitOrder,queryOrder,requestCancel,
        getSettlementEvidence:orderId=>({scope:MOCK_SCOPE,providerId:profile.id,orderId,events:queryOrder(orderId),status:'RECONCILIATION_HOLD',independentFinality:false}),
        getCustodyAndSupply:productId=>{ready();product(productId);return {scope:MOCK_SCOPE,productId,providerId:profile.id,certified:false,actualAssetsVerified:false,status:'MOCK_DATA_ONLY'};},
        getCorporateActions:productId=>{ready();product(productId);return {scope:MOCK_SCOPE,productId,events:[],status:'DEFERRED_RWA_003'};},
        requestRedemption:(_request,authorizationPermit)=>{permit(authorizationPermit);throw Error('REDEMPTION_DEFERRED');}
    });
    // Test harness control is kept outside the product service. It cannot authenticate as an actual provider.
    const fixture=Object.freeze({
        setEligibility:entry=>{eligible.set(entry.subject,copy(entry));eligibilityRevision++;},
        setWindow:next=>{market={...market,...copy(next),version:market.version+1};},
        setFault:(mode,delay=0)=>{fault=mode;delayMs=delay;},
        appendMockEvent:(orderId,status)=>{const row=orders.get(orderId);requireThat(row,'MOCK_ORDER_UNKNOWN');return appendEvent(row,status);},
        injectEvent:(orderId,event)=>{const row=orders.get(orderId);requireThat(row,'MOCK_ORDER_UNKNOWN');row.events.push(copy(event));},
        orderCount:()=>orders.size
    });
    return {adapter,fixture};
}
