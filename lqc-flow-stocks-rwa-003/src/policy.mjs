import {atoms,copy,digest,requireThat,milliseconds} from '../../lqc-flow-stocks-rwa-002/src/model.mjs';
import {withinDeviation,quoteUsd} from './prices.mjs';

const rank={NORMAL:0,REDUCE_ONLY:1,HALTED:2};
const evidenceFlags=['custody','reserve','redemption','counterparty','regulatory','eligibility','providerAvailable'];
export function createRwaRisk({clock,authority,registry,calendar,prices,corporate,inputs,initialEvidence}) {
    const policies=new Map(),evidence=new Map(),evidenceFaults=new Map();
    for(const row of inputs){
        requireThat(!policies.has(row.assetId)&&Number.isSafeInteger(row.maxAgeMs)&&row.maxAgeMs>0&&row.maxAgeMs<=registry.asset(row.assetId).risk.maxAgeMs&&row.maxAgeMs<=120000&&Number.isInteger(row.counterpartyLimitBps)&&row.counterpartyLimitBps>=0&&row.counterpartyLimitBps<=500&&Number.isInteger(row.minReserveCoverageBps)&&row.minReserveCoverageBps>=10000&&row.minReserveCoverageBps<=100000&&
            ['basis','quote','depeg','provider'].every(x=>Number.isInteger(row[x+'Bps'])&&row[x+'Bps']>0&&row[x+'Bps']<=500)&&
            atoms(row.maxOrderAtoms,true)<=atoms(registry.asset(row.assetId).risk.maxOrderAtoms,true)&&Array.isArray(row.allowedSessions)&&row.allowedSessions.every(x=>['REGULAR','PRE_MARKET','POST_MARKET'].includes(x)),'INVALID_TEST_RISK_POLICY');
        policies.set(row.assetId,{...copy(row),mode:'NORMAL',version:1});
    }
    function setEvidenceValidated(row){
        const asset=registry.asset(row.assetId),previous=evidence.get(row.assetId);
        requireThat(row.scope==='RWA003_MOCK_PROVIDER_EVIDENCE'&&row.providerId===asset.providerId&&Number.isSafeInteger(row.version)&&
            (!previous||row.version>previous.version)&&milliseconds(row.observedAt)&&row.observedAt<=clock.now()&&
            milliseconds(row.expiresAt)&&row.expiresAt>row.observedAt&&evidenceFlags.every(k=>typeof row[k]==='boolean')&&
            atoms(row.liquidityAtoms)>=0n&&Number.isInteger(row.counterpartyRiskBps)&&row.counterpartyRiskBps>=0&&row.counterpartyRiskBps<=10000&&Number.isInteger(row.reserveCoverageBps)&&row.reserveCoverageBps>=0&&row.reserveCoverageBps<=100000,'INVALID_MOCK_PROVIDER_EVIDENCE');
        evidence.set(row.assetId,row);evidenceFaults.delete(row.assetId);
    }
    function setEvidence(raw){const row=copy(raw);try{setEvidenceValidated(row);}catch(error){if(policies.has(row.assetId))evidenceFaults.set(row.assetId,error.message);throw error;}}
    for(const row of initialEvidence)setEvidence(row);
    function policy(id){const value=policies.get(id);requireThat(value,'RWA_POLICY_MISSING');return copy(value);}
    function tighten(session,id,expectedVersion,change){
        authority.authorize(session,'RISK_ADMIN');const row=policy(id);
        requireThat(row.version===expectedVersion&&Object.keys(change).every(k=>['mode','maxOrderAtoms','maxAgeMs','basisBps','quoteBps','depegBps','providerBps','counterpartyLimitBps','allowedSessions'].includes(k)),'STALE_OR_INVALID_POLICY_UPDATE');
        const next={...row,...copy(change)};
        requireThat(Object.hasOwn(rank,next.mode)&&rank[next.mode]>=rank[row.mode]&&atoms(next.maxOrderAtoms)>0n&&atoms(next.maxOrderAtoms)<=atoms(row.maxOrderAtoms)&&
            ['maxAgeMs','basisBps','quoteBps','depegBps','providerBps','counterpartyLimitBps'].every(k=>Number.isSafeInteger(next[k])&&next[k]>0&&next[k]<=row[k])&&
            Array.isArray(next.allowedSessions)&&next.allowedSessions.every(x=>row.allowedSessions.includes(x)),'RISK_POLICY_RELAXATION_FORBIDDEN');
        next.version++;policies.set(id,next);return copy(next);
    }
    function observeMarket(session,id,base){
        authority.authorize(session,'USER');const p=policy(id),asset=registry.asset(id),underlying=calendar.inspect(clock.now());
        let source;try{source=base.getMarketStatus(session,id);}catch{source={status:'UNAVAILABLE',opensAt:null,closesAt:null};}
        const providerOpen=source.status==='OPEN'&&clock.now()>=source.opensAt&&clock.now()<source.closesAt;
        return {underlying,provider:source,providerOpen,underlyingOpen:underlying.session!=='CLOSED',sessionAllowed:p.allowedSessions.includes(underlying.session),
            policyMode:p.mode,providerId:asset.providerId,corporateRevision:corporate.revision(id),corporateHold:corporate.isHeld(id)};
    }
    function assess(session,request,base,quantityAtoms){
        const user=authority.authorize(session,'USER'),{asset,provider}=registry.activeAsset(request.assetId),payment=registry.payment(request.paymentId),p=policy(asset.id),now=clock.now();
        requireThat(p.mode!=='HALTED'&&(p.mode!=='REDUCE_ONLY'||request.side==='SELL'),'RWA_NEW_RISK_BLOCKED');
        requireThat(!corporate.isHeld(asset.id),'CORPORATE_ACTION_REVIEW_HOLD');
        const quantity=atoms(quantityAtoms,true);requireThat(quantity<=atoms(p.maxOrderAtoms,true),'RWA_EXTENSION_ORDER_CAP');
        if(p.mode==='REDUCE_ONLY'){
            const free=base.portfolio(session).mockAvailable.find(row=>row.assetId===asset.id);
            requireThat(free&&atoms(free.amountAtoms)>=quantity,'REDUCE_ONLY_POSITION_REQUIRED');
        }
        const attestation=evidence.get(asset.id);
        requireThat(!evidenceFaults.has(asset.id)&&attestation&&attestation.expiresAt>now&&evidenceFlags.every(k=>attestation[k])&&atoms(attestation.liquidityAtoms)>=quantity&&
            attestation.counterpartyRiskBps<=p.counterpartyLimitBps&&attestation.reserveCoverageBps>=p.minReserveCoverageBps,'PROVIDER_RISK_OR_ELIGIBILITY_HOLD');
        const market=observeMarket(session,asset.id,base);
        requireThat(market.providerOpen&&market.sessionAllowed&&market.underlyingOpen,'MARKET_SESSION_OR_PROVIDER_HOLD');
        const eligibility=base.getEligibility(session,asset.id);
        requireThat(eligibility.eligible===true&&eligibility.subject===user.id&&eligibility.wallet===user.wallet&&eligibility.expiresAt>now&&
            eligibility.providerId===provider.id&&eligibility.productId===asset.providerProductId,'RWA_ELIGIBILITY_HOLD');
        const underlying=prices.read({kind:'UNDERLYING',assetId:asset.underlyingId,providerId:'mock:independent-market',currency:'USD'},p.maxAgeMs);
        const token=prices.read({kind:'TOKEN',assetId:asset.id,providerId:provider.id,currency:'USD'},p.maxAgeMs);
        const settlement=prices.read({kind:'PAYMENT',assetId:payment.id,providerId:'mock:independent-fx',currency:'USD'},p.maxAgeMs);
        // Fixture ratio 1:1 is explicitly fixed to the original mock legal terms. Any corporate change freezes this binding.
        requireThat(asset.entitlementRatio==='MOCK_1_TO_1_UNIT','ENTITLEMENT_RATIO_UNVERIFIED');
        withinDeviation(token,underlying,p.basisBps,'UNDERLYING_TOKEN_BASIS_HOLD');
        withinDeviation(settlement,{priceAtoms:'1',scale:0},p.depegBps,'PAYMENT_DEPEG_HOLD');
        const body={scope:'RWA003_MOCK_RISK',assetId:asset.id,providerId:provider.id,paymentId:payment.id,owner:user.id,quantityAtoms,side:request.side,
            version:p.version,policyDigest:digest(p),providerEvidenceDigest:digest(attestation),corporateRevision:corporate.revision(asset.id),
            underlying,token,settlement,market,eligibilityDigest:eligibility.evidenceDigest,
            expiresAt:Math.min(underlying.expiresAt,token.expiresAt,settlement.expiresAt,attestation.expiresAt,eligibility.expiresAt,market.underlying.validUntil,market.provider.closesAt)};
        requireThat(body.expiresAt>now,'RWA_RISK_EVIDENCE_EXPIRED');
        return {...body,digest:digest(body)};
    }
    function verifyQuote(session,quote,base){
        const proof=assess(session,quote,base,quote.quantityAtoms),p=policy(quote.assetId);
        const usd=quoteUsd(quote,proof.settlement);withinDeviation(usd,proof.token,p.quoteBps,'PROVIDER_QUOTE_PRICE_DIVERGENCE');
        const record={kind:'PROVIDER_QUOTE',assetId:quote.assetId,providerId:quote.providerId,paymentId:quote.paymentId,
            priceAtoms:quote.priceAtoms,scale:quote.priceScale,priceUsd:usd,quoteDigest:quote.digest,issuedAt:quote.issuedAt,dataVersion:quote.providerVersion};
        return {...proof,quotePrice:record,bindingDigest:digest([proof.digest,record])};
    }
    function compare(proofs){
        for(let i=0;i<proofs.length;i++)for(let j=i+1;j<proofs.length;j++){
            const a=proofs[i],b=proofs[j],limit=Math.min(policy(a.assetId).providerBps,policy(b.assetId).providerBps);
            withinDeviation(a.quotePrice.priceUsd,b.quotePrice.priceUsd,limit,'CROSS_PROVIDER_PRICE_DIVERGENCE');
            withinDeviation(b.quotePrice.priceUsd,a.quotePrice.priceUsd,limit,'CROSS_PROVIDER_PRICE_DIVERGENCE');
        }
    }
    return Object.freeze({policy,tighten,observeMarket,assess,verifyQuote,compare,fixture:Object.freeze({setEvidence})});
}
