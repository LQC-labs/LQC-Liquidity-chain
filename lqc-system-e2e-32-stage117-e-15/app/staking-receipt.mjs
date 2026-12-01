const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
export const isStaking=(profile,calls)=>{
    if(!profile.staking||![1,3].includes(calls.length))return false;
    const target=calls[calls.length===3?1:0].to;
    return same(target,profile.staking.vault)||same(target,profile.staking.rewards);
};
export function stakingAbi(ethers) {
    return new ethers.Interface([
        'function stake(uint256 amount,address account)','function requestUnstake(uint256 amount)',
        'function completeUnstake(address receiver)','function claim()',
        'event Staked(address indexed caller,address indexed account,uint256 amount)',
        'event UnstakeRequested(address indexed account,uint256 amount,uint64 availableAt)',
        'event Unstaked(address indexed account,address indexed receiver,uint256 amount)',
        'event RewardClaimed(address indexed account,uint256 amount)',
    ]);
}
export async function verifyStakingReceipt(rpc,ethers,profile,calls,account,receipt,success,cap){
    if(!isStaking(profile,calls))throw Error('StakingTargetMismatch');
    const abi=stakingAbi(ethers),call=calls[calls.length===3?1:0];
    const tx=abi.parseTransaction({data:call.data});
    const names={stake:'Staked',requestUnstake:'UnstakeRequested',completeUnstake:'Unstaked',claim:'RewardClaimed'};
    if(!tx||!names[tx.name]||BigInt(call.value)!==0n||
        !same(call.to,tx.name==='claim'?profile.staking.rewards:profile.staking.vault)||
        (tx.name==='stake'&&!same(tx.args.account,account))||
        (tx.name==='completeUnstake'&&!same(tx.args.receiver,account)))throw Error('StakingRequestMismatch');
    const hash=tx.name==='claim'?profile.staking.rewardsRuntimeHash:profile.staking.vaultRuntimeHash;
    const code=await rpc('eth_getCode',[call.to,{blockHash:receipt.blockHash,requireCanonical:true}]);
    if(code==='0x'||!same(ethers.keccak256(code),hash))throw Error('StakingRuntimeMismatch');
    const logs=receipt.logs.filter(log=>same(log.address,call.to)&&same(log.topics[0],abi.getEvent(names[tx.name]).topicHash));
    if(!success){
        if(logs.length)throw Error('UnexpectedStakingExecution');
        return;
    }
    const row=logs.length===1?abi.parseLog(logs[0]).args:null;
    if(!row||!same(row.account,account)||row.amount===0n||(cap!=null&&row.amount>BigInt(cap))||
        (['stake','requestUnstake'].includes(tx.name)&&row.amount!==tx.args.amount)||
        (tx.name==='stake'&&!same(row.caller,account))||
        (tx.name==='completeUnstake'&&!same(row.receiver,account))||logs[0].removed||
        !same(logs[0].transactionHash,receipt.transactionHash)||!same(logs[0].blockHash,receipt.blockHash)||
        BigInt(logs[0].transactionIndex)!==BigInt(receipt.transactionIndex))throw Error('StakingReceiptMismatch');
}
