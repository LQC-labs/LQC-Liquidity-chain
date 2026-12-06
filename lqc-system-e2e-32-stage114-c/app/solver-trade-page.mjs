import {recoveryMessage} from './transaction-recovery.mjs';
import {readWallet,showWallet,walletError} from './wallet-status.mjs';
import {createSolverSubmissions} from './solver-submissions.mjs';

const messages={
    SUBMISSION_UNKNOWN:'제출 여부가 불명확합니다. 재송신 없이 거래 해시를 확인하세요.',
    PENDING:'영수증 확정 대기 중입니다.',
    FAILED:'확정 거래가 실패했습니다.',
    CONFIRMED:'거래와 확정 영수증이 일치합니다.',
};

export function mountSolverTrade(doc,provider,profile,journal,ethers) {
    const service=createSolverSubmissions(provider,profile,journal,ethers);
    const node=id=>doc.getElementById(id);
    const action=node('solverAction'),reviewButton=node('solverReview'),sendButton=node('solverSubmit'),
        recoverButton=node('solverRecover'),status=node('solverStatus'),walletStatus=node('solverWallet'),
        details=node('solverReviewDetails'),requestId=node('requestId');
    let listing,review,revision=0,busy=false;
    const expectedPhase={bid:'OPEN',select:'AWAITING_SELECTION',settle:'SELECTED'};
    function clear() {
        ++revision;
        review=undefined;
        sendButton.disabled=true;
        details.textContent='';
        const bid=action.value==='bid';
        node('solverBidFields').hidden=!bid;
        node('solverSignatureField').hidden=action.value!=='settle';
        reviewButton.disabled=busy||listing?.phase!==expectedPhase[action.value];
        recoverButton.disabled=busy||!ethers.isHexString(requestId.value.trim(),32);
    }
    const wallet=()=>readWallet(provider,ethers);
    const displayWallet=()=>showWallet(walletStatus,provider,ethers);
    function input() {
        if(action.value==='select') return {};
        if(action.value==='settle') return {signature:node('solverSignature').value.trim()};
        const amount=node('solverAmount').value.trim(),expiry=node('solverExpiry').value.trim();
        if(!/^\d+(\.\d+)?$/.test(amount)||!/^\d+$/.test(expiry)) throw Error('보장 수령량과 만료 시각을 확인하세요.');
        const request=listing.request;
        return {guaranteedOut:ethers.parseUnits(amount,listing.outDecimals),expiry:BigInt(expiry),
            routeData:ethers.AbiCoder.defaultAbiCoder().encode(['address[]'],[[request.tokenIn,request.tokenOut]])};
    }
    async function run(work) {
        if(busy) return;
        busy=true;
        reviewButton.disabled=sendButton.disabled=recoverButton.disabled=true;
        const version=revision;
        try {await work(version);}
        catch(error) {
            if(version===revision) status.textContent=walletError(error);
        } finally {
            busy=false;
            reviewButton.disabled=listing?.phase!==expectedPhase[action.value];
            sendButton.disabled=!review;
            recoverButton.disabled=!ethers.isHexString(requestId.value.trim(),32);
        }
    }
    reviewButton.addEventListener('click',()=>run(async version=>{
        review=undefined;
        details.textContent='';
        await wallet();
        const id=requestId.value.trim(),kind=action.value,terms=input();
        const pending=await service.pending(kind,id);
        if(pending.some(row=>!row.finalized)) throw Error(messages.SUBMISSION_UNKNOWN);
        const draft=await service.prepare(kind,id,terms);
        if(version!==revision) return;
        review={draft,terms};
        details.textContent=JSON.stringify({action:kind,requestId:id,from:draft.tx.from,to:draft.tx.to,value:draft.tx.value,...draft.preview},null,2);
        status.textContent='거래 조건을 확인하세요.';
    }));
    sendButton.addEventListener('click',()=>run(async version=>{
        const current=review;
        if(!current) return;
        review=undefined;
        details.textContent='';
        await wallet();
        if(version!==revision) return;
        const result=await service.submit(current.draft,current.terms);
        if(version===revision) {
            node('solverRecoveryHash').value=result.hash;
            status.textContent='제출됨 · 확정 대기 · '+result.hash;
        }
    }));
    recoverButton.addEventListener('click',()=>run(async version=>{
        await wallet();
        const result=await service.recover(action.value,requestId.value.trim(),node('solverRecoveryHash').value.trim());
        if(version===revision) status.textContent=recoveryMessage[result.status]||messages[result.status]||result.status;
    }));
    for(const id of ['solverAction','solverAmount','solverExpiry','solverSignature','requestId']) node(id).addEventListener('input',clear);
    for(const event of ['accountsChanged','chainChanged','disconnect']) provider.on?.(event,()=>{
        listing=undefined;
        clear();
        status.textContent='';
        void displayWallet();
    });
    clear();
    void displayWallet();
    return {refresh(result){listing=result;clear();}};
}
