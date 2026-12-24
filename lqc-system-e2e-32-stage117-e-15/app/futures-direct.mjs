import {createSmartAccountClient} from './smart-account.mjs';
import {decodeFuturesOrder,verifyFuturesReceipt} from './futures-receipt.mjs';

export function createFuturesDirectClient(provider,profile,storage,locks,ethers) {
    const account=createSmartAccountClient(provider,profile,storage,locks,ethers,(rpc,calls,receipt,success)=>
        verifyFuturesReceipt(rpc,ethers,profile,calls,profile.account,receipt,success));
    const reviews=new WeakSet();
    return {
        connect:account.connect,
        history:account.history,
        recover:account.recover,
        async review(input){
            decodeFuturesOrder(ethers,profile,input.calls,profile.account);
            const authorization=await account.review(input);
            const code=await provider.request({method:'eth_getCode',params:[profile.futures.engine,'latest']});
            if(code==='0x'||ethers.keccak256(code)!==profile.futures.engineRuntimeHash)throw Error('FuturesRuntimeMismatch');
            const price=BigInt(await provider.request({method:'eth_gasPrice',params:[]}));
            if(price<=0n||price>BigInt(input.maxGasPrice))throw Error('DirectGasPriceOutsideApproval');
            const review=Object.freeze({authorization,indicativeFeeWei:String(price*BigInt(input.gasLimit)),
                maximumFeeWei:authorization.maximumWalletFeeWei});
            reviews.add(review);
            return review;
        },
        async submit(review,approved){
            if(approved!==true||!reviews.has(review))throw Error('SeparateDirectGasApprovalRequired');
            reviews.delete(review);
            const price=BigInt(await provider.request({method:'eth_gasPrice',params:[]}));
            if(price<=0n||price>BigInt(review.authorization.auth.maxGasPrice))throw Error('DirectGasPriceOutsideApproval');
            return account.submit(review.authorization);
        },
    };
}
