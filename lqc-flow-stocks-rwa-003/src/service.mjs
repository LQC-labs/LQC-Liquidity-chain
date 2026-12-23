import {copy,digest,requireThat} from '../../lqc-flow-stocks-rwa-002/src/model.mjs';
import {validateMockFillPrice} from './prices.mjs';

// Compose the sealed RWA-002 service within this isolated RWA-003 instance. The old gateway is not exposed.
export function buildRwa003Service({base,authority,clock,risk,corporate}){
    const quotes=new Map(),orders=new Map(),approvedFills=new Map();
    function issueQuote(session,input){
        // Pre-gate eligibility, market, price and risk before obtaining a local provider quote.
        risk.assess(session,input,base,input.quantityAtoms);
        const quote=base.requestQuote(session,input),proof=risk.verifyQuote(session,quote,base);
        const binding={scope:'RWA003_OFFLINE_APPROVAL',baseQuoteDigest:quote.digest,version:proof.version,policyDigest:proof.policyDigest,
            providerEvidenceDigest:proof.providerEvidenceDigest,corporateRevision:proof.corporateRevision,marketDigest:digest(proof.market),
            priceEvidenceDigest:proof.bindingDigest,expiresAt:Math.min(quote.expiresAt,proof.expiresAt)};
        const rwa003Digest=digest(binding),previous=quotes.get(quote.id);
        requireThat(!previous||previous.rwa003Digest===rwa003Digest,'REQUOTE_REQUIRED_AFTER_POLICY_CHANGE');
        const result={...quote,rwa003Binding:binding,rwa003Digest,rwa003ExpiresAt:binding.expiresAt,
            prices:{underlying:proof.underlying,token:proof.token,payment:proof.settlement,quote:proof.quotePrice},operationalTradeEnabled:false};
        quotes.set(quote.id,result);return copy(result);
    }
    function validate(session,id){
        const row=quotes.get(id);requireThat(row&&authority.authorize(session,'USER').id===row.owner&&clock.now()<row.rwa003ExpiresAt,'RWA003_QUOTE_OWNER_OR_EXPIRY');
        // Check the base quote in its original gateway, which enforces original scope, revisions and eligibility.
        base.compareQuotes(session,[id]);
        const proof=risk.verifyQuote(session,row,base),next={scope:'RWA003_OFFLINE_APPROVAL',baseQuoteDigest:row.digest,version:proof.version,
            policyDigest:proof.policyDigest,providerEvidenceDigest:proof.providerEvidenceDigest,corporateRevision:proof.corporateRevision,
            marketDigest:digest(proof.market),priceEvidenceDigest:proof.bindingDigest,expiresAt:Math.min(row.expiresAt,proof.expiresAt)};
        requireThat(digest(next)===row.rwa003Digest,'RWA003_POLICY_OR_PRICE_CHANGED');return {row,proof};
    }
    function compareQuotes(session,ids){
        const proofs=ids.map(id=>validate(session,id).proof),comparison=base.compareQuotes(session,ids);risk.compare(proofs);
        return {...comparison,quotes:comparison.quotes.map(quote=>({...quote,rwa003Digest:quotes.get(quote.id).rwa003Digest,
            prices:copy(quotes.get(quote.id).prices)})),automaticSubstitution:false,operationalTradeEnabled:false};
    }
    function submitOrder(session,approval,input){
        const {row}=validate(session,input.quoteId);
        requireThat(input.rwa003Digest===row.rwa003Digest&&input.quoteDigest===row.digest,'RWA003_APPROVAL_BINDING_REQUIRED');
        // The same exact augmented payload is consumed by the original mock authority and order gateway.
        const order=base.submitOrder(session,approval,input);orders.set(order.orderId,{quoteId:row.id,rwa003Digest:row.rwa003Digest});
        return {...order,rwa003Digest:row.rwa003Digest,reviewRequired:false};
    }
    function review(session,order){
        const binding=orders.get(order.orderId);requireThat(binding,'UNKNOWN_RWA003_ORDER');
        let reviewReason=null;try{validate(session,binding.quoteId);}catch(error){reviewReason=error.message;}
        return {...order,rwa003Digest:binding.rwa003Digest,reviewRequired:Boolean(reviewReason),reviewReason};
    }
    function queryOrder(session,id){return review(session,base.queryOrder(session,id));}
    function portfolio(session){
        const main=base.portfolio(session),actions=corporate.view(session);
        return {...main,mockAvailable:main.mockAvailable.filter(row=>!corporate.isHeld(row.assetId)),
            positions:main.positions.map(row=>({...row,corporateReviewHold:corporate.isHeld(row.asset)})),
            corporateRights:{...actions,scope:'SEPARATE_MOCK_CORPORATE_BOOK_NO_AGGREGATION'},operationalSpendable:false};
    }
    function getMockFillPrice(session,id,fill){
        const order=base.queryOrder(session,id),binding=orders.get(order.orderId);requireThat(binding&&approvedFills.get(fill.fillId)===digest(fill)&&fill.executionAt<=clock.now(),'MOCK_FILL_AUTHORITY_HOLD');
        return validateMockFillPrice(fill,quotes.get(binding.quoteId),id);
    }
    const service=Object.freeze({...base,requestQuote:issueQuote,compareQuotes,submitOrder,queryOrder,
        requestCancel:(session,approval,input)=>review(session,base.requestCancel(session,approval,input)),
        getSettlementEvidence:(session,id)=>{const e=base.getSettlementEvidence(session,id);return {...e,order:review(session,e.order),independentFinality:false};},
        getCorporateActions:(session,id)=>{authority.authorize(session,'USER');base.getAssetDescriptor(session,id);return {assetId:id,events:corporate.events(id),status:corporate.isHeld(id)?'CORPORATE_REVIEW_HOLD':'NO_EVENT'};},
        getMarketStatus:(session,id)=>risk.observeMarket(session,id,base),getMockFillPrice,portfolio,
        status:()=>({...base.status(),rwa003Scope:'OFFLINE_MOCK',productionAssetActivations:0,actualAssetMoves:0})});
    return {service,fixture:Object.freeze({authorizeFill:fill=>approvedFills.set(fill.fillId,digest(fill))})};
}
