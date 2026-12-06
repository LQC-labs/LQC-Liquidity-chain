import {createSmartAccountClient} from './smart-account.mjs';
import {isStaking,stakingAbi,verifyStakingReceipt} from './staking-receipt.mjs';

export function createStakingDirectClient(provider,profile,storage,locks,ethers) {
    const account=createSmartAccountClient(provider,profile,storage,locks,ethers,(rpc,calls,receipt,success)=>
        verifyStakingReceipt(rpc,ethers,profile,calls,profile.account,receipt,success));
    const reviewed=new WeakSet();
    const price=async max=>{
        const fee=BigInt(await provider.request({method:'eth_gasPrice'}));
        if(fee<=0n||fee>BigInt(max))throw Error('DirectGasPriceOutsideApproval');
        return fee;
    };
    return {
        recover:account.recover,history:account.history,connect:account.connect,
        async review(input){
            if(!isStaking(profile,input.calls))throw Error('StakingTargetMismatch');
            const call=input.calls[input.calls.length===3?1:0];
            const operation=stakingAbi(ethers).parseTransaction({data:call.data});
            const supported=['stake','requestUnstake','completeUnstake','claim'];
            if(!operation||!supported.includes(operation.name)||BigInt(call.value)!==0n||
                (operation.name==='stake'&&operation.args.account.toLowerCase()!==profile.account.toLowerCase())||
                (operation.name==='completeUnstake'&&operation.args.receiver.toLowerCase()!==profile.account.toLowerCase()))
                throw Error('StakingRequestMismatch');
            const claim=operation.name==='claim';
            const target=claim?profile.staking.rewards:profile.staking.vault;
            const expected=claim?profile.staking.rewardsRuntimeHash:profile.staking.vaultRuntimeHash;
            const code=await provider.request({method:'eth_getCode',params:[target,'latest']});
            if(call.to.toLowerCase()!==target.toLowerCase()||code==='0x'||ethers.keccak256(code)!==expected)
                throw Error('StakingRuntimeMismatch');
            const authorization=await account.review(input);
            const fee=await price(authorization.auth.maxGasPrice);
            const result=Object.freeze({authorization,indicativeFeeWei:String(fee*BigInt(authorization.gasLimit)),
                maximumFeeWei:authorization.maximumWalletFeeWei});
            reviewed.add(result);
            return result;
        },
        async submit(review,approved){
            if(approved!==true||!reviewed.has(review))throw Error('SeparateDirectGasApprovalRequired');
            reviewed.delete(review);
            await price(review.authorization.auth.maxGasPrice);
            return account.submit(review.authorization);
        },
    };
}
