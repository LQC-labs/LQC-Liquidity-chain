import {aggregateSynthetic} from '../../lqc-oracle-independence-002/observation.mjs';
import {atoms,scale,requireThat,digest,copy,MOCK_SCOPE} from './model.mjs';

// Source manifests are controlled by the offline fixture, never by user quote inputs.
export function buildOracleRisk(clock, observations) {
    const inputs = new Map(observations.map(row=>[JSON.stringify([row.assetId,row.paymentId]),copy(row)]));
    function verify(asset,payment,quantityAtoms,priceAtoms,priceScale) {
        const amount=atoms(quantityAtoms,true);
        requireThat(amount>=atoms(asset.minQuantityAtoms,true) && amount<=atoms(asset.risk.maxOrderAtoms,true) &&
            amount%atoms(asset.lotAtoms,true)===0n,'MINIMUM_LOT_OR_RISK_CAP');
        const input=inputs.get(JSON.stringify([asset.id,payment.id]));requireThat(input&&input.assetId===asset.id&&input.paymentId===payment.id,'ORACLE_PAIR_HOLD');
        const now=clock.now();
        const manifest=new Map(input.sources.map(row=>[row.id,{configVersion:row.configVersion,roots:row.roots}]));
        const aggregate=aggregateSynthetic({base:asset.oracleSymbol,quote:payment.symbol,scale:input.scale,now,manifest,maxConfidenceBps:100},input.observations);
        const expiresAt=Math.min(aggregate.expiresAt,aggregate.observedAt+asset.risk.maxAgeMs);
        requireThat(now<expiresAt && Number.isSafeInteger(aggregate.price) && aggregate.price>0,'RWA_ORACLE_EXPIRED_OR_INEXACT');
        const providerPrice=atoms(priceAtoms,true)*scale(aggregate.scale), reference=BigInt(aggregate.price)*scale(priceScale);
        const difference=providerPrice>reference?providerPrice-reference:reference-providerPrice;
        requireThat(difference*10000n<=reference*BigInt(asset.risk.maxDeviationBps),'QUOTE_ORACLE_DEVIATION');
        const proof={scope:MOCK_SCOPE,assetId:asset.id,paymentId:payment.id,priceAtoms:String(aggregate.price),scale:aggregate.scale,
            observedAt:aggregate.observedAt,expiresAt,sources:aggregate.accepted,configDigest:digest(input)};
        return {...proof,digest:digest(proof)};
    }
    return {verify,fixture:Object.freeze({setObservations:(assetId,paymentId,record)=>inputs.set(JSON.stringify([assetId,paymentId]),copy(record))})};
}
