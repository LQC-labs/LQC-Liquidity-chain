const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();

export function verifySponsoredDexReceipt(ethers,profile,calls,account,receipt,success) {
    if(calls.length===1)return;
    const router=profile.dex?.router;
    if(calls.length!==3||!same(router,calls[1].to))throw Error('SponsoredDexReceiptTargetMismatch');
    const abi=new ethers.Interface([
        'function swapExactInput(bytes32 dexId,address tokenIn,address tokenOut,uint256 amountIn,uint256 minOut,address recipient,uint256 deadline,bytes routeData)',
        'event SwapExecuted(address indexed sender,bytes32 indexed dexId,address indexed recipient,address tokenIn,address tokenOut,uint256 amountIn,uint256 amountOut)',
    ]);
    const input=abi.decodeFunctionData('swapExactInput',calls[1].data);
    const logs=receipt.logs.filter(log=>same(log.address,router)&&same(log.topics?.[0],abi.getEvent('SwapExecuted').topicHash));
    if(!success){
        if(logs.length)throw Error('UnexpectedSponsoredDexSwap');
        return;
    }
    const row=logs.length===1?abi.parseLog(logs[0]).args:null;
    if(!row||!same(row.sender,account)||!same(row.recipient,account)||!same(row.dexId,input.dexId)||
        !same(row.tokenIn,input.tokenIn)||!same(row.tokenOut,input.tokenOut)||
        row.amountIn!==input.amountIn||row.amountOut<input.minOut||
        logs[0].removed||!same(logs[0].transactionHash,receipt.transactionHash)||
        !same(logs[0].blockHash,receipt.blockHash)||BigInt(logs[0].transactionIndex)!==BigInt(receipt.transactionIndex))
        throw Error('SponsoredDexReceiptMismatch');
}
