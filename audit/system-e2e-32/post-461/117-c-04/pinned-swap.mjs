import {Interface,ZeroAddress,getAddress,parseUnits} from '../../../../dex/node_modules/ethers/lib.esm/index.js';

const calls=new Interface([
    'function approve(address,uint256) returns(bool)',
    'function swapExactInput(bytes32,address,address,uint256,uint256,address,uint256,bytes) returns(uint256)',
]);

// Builds unsigned calls from a fresh, finalized observation. The wallet must remain in control.
export function preparePinnedSmokeSwap(observation,{wallet,minimumOut,deadline,allowance}) {
    const from=getAddress(wallet);
    const {dex,chainId}=observation;
    const {quoteOnly:quote}=dex;
    const amount=parseUnits(quote.amountIn,18);
    const min=BigInt(minimumOut);
    const expires=BigInt(deadline);
    const now=BigInt(observation.finalized.timestamp);
    const currentAllowance=BigInt(allowance);
    if(chainId!==97||from===ZeroAddress||min<=0n||min>BigInt(quote.expectedOutRaw)||
        expires<=now||expires>now+1200n||currentAllowance<0n) throw Error('InvalidSwapReview');
    const active=dex.entries.filter(entry=>entry.enabled);
    const input=dex.policy.find(row=>row.token===quote.tokenIn)?.observed;
    const output=dex.policy.find(row=>row.token===quote.tokenOut)?.observed;
    if(dex.paused||dex.executor!==dex.router||active.length!==1||active[0].id!==dex.dexId||
        active[0].address!==dex.adapter||!input?.allowed||!output?.allowed||
        [input.perTxRaw,input.perDayRaw,input.routeCapRaw,input.remainingDailyRaw].some(bound=>BigInt(bound)<amount))
        throw Error('PinnedSwapPolicyNotReady');
    const request=(to,data)=>({chainId:97,from,to,data,value:'0x0'});
    const approvals=currentAllowance>=amount?[]:(currentAllowance===0n?[amount]:[0n,amount]).map(value=>
        request(quote.tokenIn,calls.encodeFunctionData('approve',[dex.router,value])));
    return {approvals,swap:request(dex.router,calls.encodeFunctionData('swapExactInput',[
        dex.dexId,quote.tokenIn,quote.tokenOut,amount,min,from,expires,quote.routeData
    ])),requiredBeforeSubmission:'RECHECK_POLICY_QUOTE_BALANCE_AND_SIMULATE'};
}
