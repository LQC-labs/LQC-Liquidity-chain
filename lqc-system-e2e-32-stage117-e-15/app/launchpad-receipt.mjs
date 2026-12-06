const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
export const isLaunchpad=(profile,calls)=>[1,3].includes(calls.length)&&same(profile.launchpad?.sale,calls[calls.length===3?1:0].to);
export async function verifyLaunchpadReceipt(rpc,ethers,profile,calls,account,receipt,success,cap){
    if(!isLaunchpad(profile,calls))throw Error('LaunchpadTargetMismatch');
    const abi=new ethers.Interface([
        'function contribute(uint128 amount)','function claim()','function refund()',
        'event Contributed(address indexed participant,uint256 amount,uint256 allocationAdded)',
        'event Claimed(address indexed participant,uint256 amount)',
        'event Refunded(address indexed participant,uint256 amount)',
    ]);
    const call=calls[calls.length===3?1:0], tx=abi.parseTransaction({data:call.data});
    const name={contribute:'Contributed',claim:'Claimed',refund:'Refunded'}[tx?.name];
    if(!name||BigInt(call.value)!==0n)throw Error('LaunchpadRequestMismatch');
    const code=await rpc('eth_getCode',[call.to,{blockHash:receipt.blockHash,requireCanonical:true}]);
    if(code==='0x'||!same(ethers.keccak256(code),profile.launchpad.saleRuntimeHash))throw Error('LaunchpadRuntimeMismatch');
    const logs=receipt.logs.filter(log=>same(log.address,call.to)&&same(log.topics[0],abi.getEvent(name).topicHash));
    if(!success){
        if(logs.length)throw Error('UnexpectedLaunchpadExecution');
        return;
    }
    const row=logs.length===1?abi.parseLog(logs[0]).args:null;
    if(!row||!same(row.participant,account)||row.amount===0n||row.amount>BigInt(cap)||
        (name==='Contributed'&&(row.amount!==tx.args.amount||row.allocationAdded===0n))||
        logs[0].removed||!same(logs[0].transactionHash,receipt.transactionHash)||
        !same(logs[0].blockHash,receipt.blockHash)||BigInt(logs[0].transactionIndex)!==BigInt(receipt.transactionIndex))
        throw Error('LaunchpadReceiptMismatch');
}
