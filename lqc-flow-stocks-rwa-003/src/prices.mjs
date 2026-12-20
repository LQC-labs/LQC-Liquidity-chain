import {aggregateSynthetic} from '../../lqc-oracle-independence-002/observation.mjs';
import {atoms,scale,digest,copy,requireThat,milliseconds} from '../../lqc-flow-stocks-rwa-002/src/model.mjs';
export const DATA_SCOPE='RWA003_OFFLINE_PRICES';
export const MAX_AGE_MS=120000;
const key=spec=>JSON.stringify([spec.kind,spec.assetId,spec.providerId,spec.currency]);
export function priceRatio(left,right){
    return {left:atoms(left.priceAtoms,true)*scale(right.scale),right:atoms(right.priceAtoms,true)*scale(left.scale)};
}
export function withinDeviation(left,right,maxBps,code='PRICE_DEVIATION'){
    requireThat(Number.isInteger(maxBps)&&maxBps>=0&&maxBps<=500,'INVALID_DEVIATION_POLICY');
    const x=priceRatio(left,right),diff=x.left>x.right?x.left-x.right:x.right-x.left;
    requireThat(diff*10000n<=x.right*BigInt(maxBps),code);
}
export function createPriceBook(clock,manifests,initial){
    const specs=new Map(),records=new Map(),faults=new Map();
    for(const raw of manifests){
        const spec=copy(raw),id=key(spec);
        requireThat(!specs.has(id)&&['UNDERLYING','TOKEN','PAYMENT'].includes(spec.kind)&&spec.scope===DATA_SCOPE&&
            Number.isInteger(spec.scale)&&spec.scale>=0&&spec.scale<=8&&Number.isSafeInteger(spec.maxAgeMs)&&spec.maxAgeMs>0&&spec.maxAgeMs<=MAX_AGE_MS&&
            Array.isArray(spec.sources)&&spec.sources.length>=3&&new Set(spec.sources.map(x=>x.id)).size===spec.sources.length,'INVALID_PRICE_MANIFEST');
        specs.set(id,spec);
    }
    function ingestValidated(record){
        const spec=specs.get(key(record));requireThat(spec&&record.scope===DATA_SCOPE&&record.configVersion===spec.configVersion&&
            record.scale===spec.scale&&Number.isSafeInteger(record.version)&&record.version>0&&Array.isArray(record.rows),'PRICE_IDENTITY_OR_VERSION');
        const previous=records.get(key(record));
        if(previous&&record.version===previous.version){requireThat(digest(previous)===digest(record),'PRICE_VERSION_CONFLICT');return;}
        requireThat(!previous||record.version>previous.version,'STALE_PRICE_DATA_VERSION');
        const seen=new Set(),now=clock.now();
        for(const row of record.rows){
            const source=spec.sources.find(x=>x.id===row.sourceId);
            requireThat(source&&!seen.has(row.sourceId)&&row.configVersion===source.configVersion&&row.scale===spec.scale&&
                row.assetId===spec.assetId&&row.providerId===spec.providerId&&row.currency===spec.currency&&row.kind===spec.kind&&
                row.dataVersion===record.version&&milliseconds(row.publishedAtMs)&&milliseconds(row.receivedAtMs)&&
                row.publishedAtMs<=row.receivedAtMs&&row.receivedAtMs<=now&&(atoms(row.priceAtoms,true)>0n),'PRICE_SOURCE_OR_TIMESTAMP_MISMATCH');
            seen.add(row.sourceId);
            if(previous){const old=previous.rows.find(x=>x.sourceId===row.sourceId);requireThat(!old||row.publishedAtMs>=old.publishedAtMs,'PRICE_TIMESTAMP_ROLLBACK');}
        }
        requireThat(seen.size>=3,'INSUFFICIENT_PRICE_SOURCES');records.set(key(record),record);faults.delete(key(record));
    }
    function ingest(raw){
        const record=copy(raw),id=key(record);
        try{ingestValidated(record);}catch(error){if(specs.has(id))faults.set(id,error.message);throw error;}
    }
    for(const record of initial)ingest(record);
    function read(identity,extraMaxAge=MAX_AGE_MS){
        const spec=specs.get(key(identity)),record=records.get(key(identity)),now=clock.now();requireThat(spec&&record,'PRICE_PAIR_UNAVAILABLE');requireThat(!faults.has(key(identity)),'PRICE_STREAM_HOLD');
        requireThat(Number.isSafeInteger(extraMaxAge)&&extraMaxAge>0&&extraMaxAge<=MAX_AGE_MS,'INVALID_PRICE_AGE_POLICY');
        const effectiveAge=Math.min(MAX_AGE_MS,spec.maxAgeMs,extraMaxAge);
        requireThat(record.rows.every(row=>now>=row.publishedAtMs&&now-row.publishedAtMs<effectiveAge),'STALE_PRICE_SOURCE');
        const rows=record.rows.map(row=>({version:1,kind:'synthetic',sourceId:row.sourceId,configVersion:row.configVersion,base:spec.symbol,quote:'USD',
            priceAtoms:row.priceAtoms,scale:row.scale,publishedAtMs:row.publishedAtMs,receivedAtMs:row.receivedAtMs,confidence:{measure:'absolute-half-width',atoms:row.confidenceAtoms}}));
        const manifest=new Map(spec.sources.map(row=>[row.id,{configVersion:row.configVersion,roots:row.roots}]));
        const value=aggregateSynthetic({base:spec.symbol,quote:'USD',scale:spec.scale,now,manifest,maxConfidenceBps:100},rows);
        const expiresAt=Math.min(value.expiresAt,value.observedAt+effectiveAge);
        requireThat(now<expiresAt&&Number.isSafeInteger(value.price)&&value.price>0,'EXPIRED_OR_INEXACT_PRICE');
        const proof={scope:DATA_SCOPE,kind:spec.kind,assetId:spec.assetId,providerId:spec.providerId,currency:spec.currency,
            priceAtoms:String(value.price),scale:value.scale,observedAt:value.observedAt,expiresAt,configVersion:spec.configVersion,dataVersion:record.version,
            sources:value.accepted,manifestDigest:digest(spec),recordDigest:digest(record)};
        return {...proof,digest:digest(proof)};
    }
    return Object.freeze({read,fixture:Object.freeze({ingest}),manifest:()=>copy([...specs.values()]),diagnostic:identity=>({lastAcceptedVersion:records.get(key(identity))?.version??null,holdReason:faults.get(key(identity))??null})});
}
// Keep quote prices in the approved payment token, then convert only through its own synthetic USD evidence.
export function quoteUsd(quote,paymentPrice){
    const unitPrice=atoms(quote.priceAtoms,true),fx=atoms(paymentPrice.priceAtoms,true);
    requireThat(quote.paymentId===paymentPrice.assetId&&paymentPrice.kind==='PAYMENT'&&paymentPrice.currency==='USD','QUOTE_PAYMENT_MISMATCH');
    return {priceAtoms:(unitPrice*fx).toString(),scale:quote.priceScale+paymentPrice.scale};
}
export function validateMockFillPrice(fill,quote,orderId){
    requireThat(fill.scope==='RWA003_MOCK_FILL'&&fill.kind==='FILL'&&fill.orderId===orderId&&fill.assetId===quote.assetId&&
        fill.providerId===quote.providerId&&fill.paymentId===quote.paymentId&&fill.quoteDigest===quote.digest&&
        typeof fill.fillId==='string'&&fill.fillId.startsWith('mock:')&&Number.isSafeInteger(fill.dataVersion)&&fill.dataVersion>0&&
        milliseconds(fill.executionAt)&&fill.executionAt>=quote.issuedAt&&fill.executionAt<quote.expiresAt&&
        Number.isInteger(fill.scale)&&fill.scale>=0&&fill.scale<=8&&atoms(fill.priceAtoms,true)>0n&&atoms(fill.quantityAtoms,true)<=atoms(quote.quantityAtoms,true),'INVALID_MOCK_FILL_PRICE');
    const comparison=priceRatio(fill,{priceAtoms:quote.priceAtoms,scale:quote.priceScale});
    const priceLimitSatisfied=quote.side==='BUY'?comparison.left<=comparison.right:comparison.left>=comparison.right;
    return {kind:'FILL',source:'MOCK_EXECUTION_RECORD',fillId:fill.fillId,assetId:fill.assetId,providerId:fill.providerId,paymentId:fill.paymentId,
        priceAtoms:fill.priceAtoms,scale:fill.scale,executionAt:fill.executionAt,dataVersion:fill.dataVersion,executablePrice:false,priceLimitSatisfied,financiallySettled:false,reconciliationHold:true,digest:digest(fill)};
}
