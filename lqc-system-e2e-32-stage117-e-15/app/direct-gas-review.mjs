import {createSmartAccountClient, renderSmartAccountReview} from '../../lqc-system-e2e-32-stage117-e-10/app/smart-account.mjs';

/** The owner pays native network fees. This client has no sponsorship or fee-token dependency. */
export function createDirectGasClient(provider,profile,storage,locks,ethers) {
    const account=createSmartAccountClient(provider,profile,storage,locks,ethers);
    const issued=new WeakSet();
    return {
        connect:account.connect,
        history:account.history,
        recover:account.recover,
        async review(input) {
            const authorization=await account.review(input);
            const price=BigInt(await provider.request({method:'eth_gasPrice',params:[]}));
            if(price<=0n||price>BigInt(authorization.auth.maxGasPrice))throw Error('DirectGasPriceOutsideApproval');
            const review=Object.freeze({authorization,indicativeFeeWei:String(price*BigInt(authorization.gasLimit)),
                maximumFeeWei:authorization.maximumWalletFeeWei});
            issued.add(review);
            return review;
        },
        async submit(review,approved) {
            if(approved!==true||!issued.has(review))throw Error('SeparateDirectGasApprovalRequired');
            issued.delete(review);
            const price=BigInt(await provider.request({method:'eth_gasPrice',params:[]}));
            if(price<=0n||price>BigInt(review.authorization.auth.maxGasPrice))throw Error('DirectGasPriceOutsideApproval');
            return account.submit(review.authorization);
        },
    };
}

export function renderDirectGasReview(container,review) {
    renderSmartAccountReview(container,review.authorization);
    container.textContent+='\n직접 결제 예상 상한 '+review.indicativeFeeWei+
        ' wei (현재 가스 가격 × 가스 한도). 별도 승인 후 지갑에서 결제합니다.';
}

/** Builds a review only. A submitted or unresolved sponsorship must use its original recovery path. */
export async function reviewGaslessOrDirect(sponsor,direct,signed,input) {
    try {
        return {mode:'SPONSORED',review:await sponsor.review(signed)};
    } catch(error) {
        if(!['MonthlySponsorshipUnavailable','SponsorGasBalanceInsufficient'].includes(error?.message))throw error;
        const rows=await sponsor.history();
        if(rows.some(row=>!row.finalized&&!row.rejected))throw Error('SponsorSubmissionUnresolved');
        return {mode:'DIRECT',reason:error.message,review:await direct.review(input)};
    }
}
