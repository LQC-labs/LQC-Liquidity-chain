import config from './service-config.mjs';
import {ORDER,ROUTE} from '../../lqc-system-e2e-32-stage107-candidate/app/signed-intent-order.mjs';
import {inspectCompetition} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-competition.mjs';
import {readSettlementResult} from '../../lqc-system-e2e-32-stage107-candidate/app/settlement-result.mjs';
import {guardWallet} from './wallet-guard.mjs';

const bidType='tuple(bytes32 dexId,address adapter,uint256 guaranteedOut,uint256 solverFee,uint256 expiry,bytes routeData)';
export function createIntentActions(provider,profile,ethers) {
    const [expectedBook]=config.internalCandidates.filter(entry=>entry.contract==='LQCSolverQuoteBook');
    if(profile.hub!==config.services.intent.LQCCompetitiveIntentHub||profile.quoteBook!==expectedBook.address||
        profile.adapter!==config.services.dex.LQCPinnedFlowPoolAdapter) throw Error('UnapprovedServiceAddress');
    const wallet=guardWallet(provider,'intent',()=>ethers);
    const book=new ethers.Interface([`function submit(bytes32,${bidType})`]);
    const hub=new ethers.Interface([`function execute(${ORDER},${ROUTE},bytes) returns(uint256,bytes32)`]);
    const prepare=async(action,requestId,input)=>{
        const [from]=await wallet.request({method:'eth_accounts'});
        if (!from) throw Error('WalletRequired');
        const competition=await inspectCompetition(wallet,profile,requestId,ethers);
        let to,data;
        if(action==='bid') {
            if(competition.phase!=='OPEN'||!ethers.isHexString(input.routeData)) throw Error('BidUnavailable');
            to=profile.quoteBook;
            data=book.encodeFunctionData('submit',[requestId,[profile.dexId,profile.adapter,input.guaranteedOut,0,input.expiry,input.routeData]]);
        } else if(action==='settle') {
            if(competition.phase!=='SELECTED'||!ethers.isHexString(input.signature)) throw Error('SettlementUnavailable');
            const {order,route}=competition.selected;
            if (ethers.getAddress(from)!==ethers.getAddress(order.selectedSolver)) throw Error('WrongSelectedSolver');
            to=profile.hub;
            data=hub.encodeFunctionData('execute',[order,route,input.signature]);
        } else throw Error('UnsupportedAction');
        const tx={from:ethers.getAddress(from),to,data,value:'0x0'};
        // The exact contract call checks eligibility, reserved exposure, risk caps and consumed assignments.
        await wallet.request({method:'eth_call',params:[tx,'latest']});
        return {action,requestId,chainId:97,nonce:String(competition.request.nonce),tx};
    };
    return {
        prepare,
        async submit(review,input,dispatch) {
            if(typeof dispatch!=='function') throw Error('DeploymentJournalRequired');
            const current=await prepare(review.action,review.requestId,input);
            for (const key of ['from','to','data','value']) {
                if(current.tx[key]!==review.tx[key]) throw Error('ActionChangedAfterReview');
            }
            return dispatch(current,async()=>{
                const status=await prepare(review.action,review.requestId,input);
                for (const key of ['from','to','data','value']) {
                    if(status.tx[key]!==current.tx[key]) throw Error('ActionChangedBeforeSend');
                }
                return wallet.request({method:'eth_sendTransaction',params:[status.tx]});
            });
        },
        receipt:(envelope,hash)=>readSettlementResult(wallet,profile,envelope,hash,ethers),
    };
}
