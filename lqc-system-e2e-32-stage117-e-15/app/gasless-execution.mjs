import {sponsorshipSigningPayload} from './sponsored-relay.mjs';

const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const check=(ok,reason)=>{if(!ok)throw Error(reason);};
const unavailable=new Set(['MonthlySponsorshipUnavailable','SponsorGasBalanceInsufficient']);
const callsMatch=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((call,i)=>
    same(call.to,b[i].to)&&same(call.data,b[i].data)&&BigInt(call.value)===BigInt(b[i].value));

/** The connected payment clients retain their own chain, runtime, simulation and wallet checks. */
export function createGaslessExecution({sponsor,direct,profile,locks,ethers}) {
    const issued=new WeakMap();
    const scope=['lqc.payment-mode',profile.chainId,ethers.getAddress(profile.account)].join(':');
    const requestId=signed=>sponsorshipSigningPayload(ethers,profile.chainId,profile.relay,
        signed.sponsorship,signed.auth.epoch).digest;
    const signedCopy=value=>JSON.parse(JSON.stringify(value,(_,item)=>typeof item==='bigint'?String(item):item));
    async function checkJournal(signed){
        const [sponsored,owner]=await Promise.all([sponsor.history(),direct.history()]);
        const nonce=String(signed.auth.nonce);
        check(!sponsored.some(row=>!row.finalized&&!row.rejected)&&!owner.some(row=>!row.finalized&&!row.rejected),
            'PaymentSubmissionUnresolved');
        check(!sponsored.some(row=>same(row.requestId,requestId(signed))&&!row.rejected),'SponsorshipAlreadyJournaled');
        return nonce;
    }
    return {
        async review(signedInput,directInput){
            check(locks?.request,'PaymentModeLockRequired');
            const signed=signedCopy(signedInput);
            check(same(signed.sponsorship.account,profile.account)&&same(signed.auth.executor,profile.relay)&&
                callsMatch(signed.calls,directInput.calls),'PaymentRequestMismatch');
            return locks.request(scope,async()=>{
                const nonce=await checkJournal(signed);
                let mode='SPONSORED',reason,selection;
                try {selection=await sponsor.review(signed);}
                catch(error){
                    if(!unavailable.has(error?.message))throw error;
                    mode='DIRECT';reason=error.message;
                    const deadline=BigInt(directInput.deadline), signedDeadline=BigInt(signed.auth.deadline);
                    check(deadline<=signedDeadline,'PaymentDeadlineChanged');
                    selection=await direct.review({...directInput,calls:signed.calls});
                    const auth=selection.authorization;
                    check(callsMatch(auth.calls,signed.calls)&&same(auth.account,profile.account)&&
                        BigInt(auth.chainId)===BigInt(profile.chainId)&&String(auth.auth.nonce)===nonce&&
                        String(auth.auth.epoch)===String(signed.auth.epoch)&&BigInt(auth.auth.deadline)<=signedDeadline&&
                        BigInt(selection.indicativeFeeWei)>0n&&
                        BigInt(selection.indicativeFeeWei)<=BigInt(selection.maximumFeeWei),'DirectReviewMismatch');
                }
                const publicReview=Object.freeze({mode,reason,account:profile.account,chainId:profile.chainId,
                    expectedGasWei:mode==='DIRECT'?selection.indicativeFeeWei:undefined,
                    maximumGasWei:mode==='DIRECT'?selection.maximumFeeWei:selection.maxCostWei,
                    review:selection});
                issued.set(publicReview,{signed,mode,selection});
                return publicReview;
            });
        },
        async submit(review,approved){
            check(approved===true&&issued.has(review),'SeparatePaymentApprovalRequired');
            return locks.request(scope,async()=>{
                const entry=issued.get(review);
                check(entry,'SeparatePaymentApprovalRequired');
                issued.delete(review);
                await checkJournal(entry.signed);
                if(entry.mode==='DIRECT')return direct.submit(entry.selection,true);
                return sponsor.submit(entry.signed,entry.selection);
            });
        },
        async recover(mode,id,proofSources){
            if(mode==='DIRECT')return direct.recover(id,proofSources);
            if(mode==='SPONSORED')return sponsor.recover(id,proofSources);
            throw Error('UnknownPaymentMode');
        },
    };
}
