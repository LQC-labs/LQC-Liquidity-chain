const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();

export function isSponsoredLending(profile,calls) {
    return (calls.length===1||calls.length===3)&&same(calls[calls.length===1?0:1].to,profile.lending?.core);
}

export function verifySponsoredLendingReceipt(ethers,profile,calls,account,receipt,success) {
    const abi=new ethers.Interface([
        'function supplyLiquidity(bytes32 id,uint256 amount)',
        'function depositCollateral(bytes32 id,uint256 amount)',
        'function borrow(bytes32 id,uint256 amount,address receiver)',
        'function repay(bytes32 id,uint256 amount,address account)',
        'event LiquiditySupplied(bytes32 indexed marketId,address indexed account,uint256 amount,uint256 shares)',
        'event CollateralDeposited(bytes32 indexed marketId,address indexed account,uint256 amount)',
        'event Borrowed(bytes32 indexed marketId,address indexed account,address indexed receiver,uint256 amount,uint256 shares)',
        'event Repaid(bytes32 indexed marketId,address indexed payer,address indexed account,uint256 amount,uint256 shares)',
    ]);
    const operation=abi.parseTransaction({data:calls[calls.length===1?0:1].data});
    const names={supplyLiquidity:'LiquiditySupplied',depositCollateral:'CollateralDeposited',borrow:'Borrowed',repay:'Repaid'};
    const event=abi.getEvent(names[operation?.name]);
    const logs=receipt.logs.filter(log=>same(log.address,profile.lending.core)&&same(log.topics?.[0],event.topicHash));
    if(!success){
        if(logs.length)throw Error('UnexpectedSponsoredLendingResult');
        return;
    }
    const row=logs.length===1?abi.parseLog(logs[0]).args:null;
    const repay=operation.name==='repay';
    if(!row||!same(row.marketId,operation.args.id)||!same(row.account,account)||
        (repay?!same(row.payer,account)||row.amount===0n||row.amount>operation.args.amount:row.amount!==operation.args.amount)||
        (operation.name==='borrow'&&!same(row.receiver,account))||logs[0].removed||
        !same(logs[0].transactionHash,receipt.transactionHash)||!same(logs[0].blockHash,receipt.blockHash)||
        BigInt(logs[0].transactionIndex)!==BigInt(receipt.transactionIndex))throw Error('SponsoredLendingReceiptMismatch');
}
