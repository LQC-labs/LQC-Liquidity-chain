import {blockAt,pinned,reader} from "./lending-service.mjs";

const RAY=10n**27n;
const same=(a,b)=>typeof a==="string" && typeof b==="string" && a.toLowerCase()===b.toLowerCase();
const requireState=(ok,message)=>{if(!ok) throw Error(message);};
const operations={
  approve:["token","approve(address,uint256)","Approval(address indexed owner,address indexed spender,uint256 value)"],
  stake:["vault","stake(uint256,address)","Staked(address indexed caller,address indexed account,uint256 amount)"],
  lock:["vault","extendLock(uint64)","LockExtended(address indexed account,uint64 previousLockUntil,uint64 newLockUntil)"],
  request:["vault","requestUnstake(uint256)","UnstakeRequested(address indexed account,uint256 amount,uint64 availableAt)"],
  cancel:["vault","cancelUnstake()","UnstakeCancelled(address indexed account,uint256 amount)"],
  exit:["vault","completeUnstake(address)","Unstaked(address indexed account,address indexed receiver,uint256 amount)"],
  claim:["rewards","claim()","RewardClaimed(address indexed account,uint256 amount)"]
};
const rpc=(provider,method,params=[])=>provider.request({method,params});
async function stakingScope(provider,profile,ethers){
  const [chain,accounts]=await Promise.all([rpc(provider,"eth_chainId"),rpc(provider,"eth_accounts")]);
  requireState(profile.status==="READY" && BigInt(chain)===BigInt(profile.chainId) && accounts?.[0],"Connect the reviewed staking chain and wallet");
  const wallet=ethers.getAddress(accounts[0]);
  const book=ethers.getAddress(profile.vault);
  return {wallet,book,chainId:profile.chainId,key:["lqc.staking.v1",chain,wallet,book,
    ethers.getAddress(profile.rewards),ethers.getAddress(profile.token),profile.hashes.vault,profile.hashes.rewards,profile.hashes.token].join(":")};
}
async function verifyBindings(provider,profile,block,ethers){
  const call=reader(provider,ethers,pinned(block));
  for(const role of ["vault","rewards","token"]){
    const code=await rpc(provider,"eth_getCode",[profile[role],pinned(block)]);
    requireState(code!=="0x" && ethers.keccak256(code)===profile.hashes[role],"Staking runtime mismatch: "+role);
  }
  const links=[[profile.vault,"asset",profile.token],[profile.vault,"rewardAccounting",profile.rewards],
    [profile.rewards,"stakingVault",profile.vault],[profile.rewards,"rewardToken",profile.token]];
  requireState(new Set([profile.vault,profile.rewards,profile.token].map(ethers.getAddress)).size===3,"Staking custody aliases");
  await Promise.all(links.map(async ([target,field,expected])=>
    requireState(same(await call(target,`${field}() view returns(address)`),expected),"Staking binding mismatch: "+field)));
  return call;
}
export async function readStaking(provider,profile,ethers){
  const scope=await stakingScope(provider,profile,ethers);
  const block=await blockAt(provider,"latest");
  requireState(ethers.isHexString(block?.hash,32),"Staking block unavailable");
  const call=await verifyBindings(provider,profile,block,ethers);
  const {vault,rewards,token}=profile;
  const user=scope.wallet;
  const v=async(signature,args)=>call(vault,signature,args);
  const r=async(signature,args)=>call(rewards,signature,args);
  const balance=wallet=>call(token,"balanceOf(address) view returns(uint256)",[wallet]);
  const [decimals,walletBalance,allowance,active,pending,lockUntil,cooldown,paused,emergency,totalActive,totalPending,
    principalBalance,programBalance,earned,reserve,funded,claimed,rate,finish,rpt,last,paid,carried,fundingPaused,budget,rateCap,durationCap]=await Promise.all([
    call(token,"decimals() view returns(uint8)"),balance(user),call(token,"allowance(address,address) view returns(uint256)",[user,vault]),
    v("stakedBalance(address) view returns(uint256)",[user]),v("pendingUnstakeOf(address) view returns(uint256,uint64)",[user]),
    v("lockUntil(address) view returns(uint64)",[user]),v("cooldownDuration() view returns(uint64)"),
    v("stakingPaused() view returns(bool)"),v("emergencyExitEnabled() view returns(bool)"),
    v("totalStaked() view returns(uint256)"),v("totalPendingUnstake() view returns(uint256)"),
    balance(vault),balance(rewards),r("earned(address) view returns(uint256)",[user]),
    r("rewardReserve() view returns(uint256)"),r("totalFunded() view returns(uint256)"),r("totalClaimed() view returns(uint256)"),
    r("rewardRate() view returns(uint256)"),r("periodFinish() view returns(uint256)"),
    r("rewardPerTokenStored() view returns(uint256)"),r("lastUpdateTime() view returns(uint256)"),
    r("userRewardPerTokenPaid(address) view returns(uint256)",[user]),r("rewards(address) view returns(uint256)",[user]),
    r("fundingPaused() view returns(bool)"),r("programBudgetCap() view returns(uint256)"),
    r("maxRewardRate() view returns(uint256)"),r("maxRewardDuration() view returns(uint64)")
  ]);
  const now=BigInt(block.timestamp);
  const applicable=now<finish?now:finish;
  const accrued=rpt+(totalActive>0n && applicable>last?(applicable-last)*rate*RAY/totalActive:0n);
  requireState(accrued>=paid && active*(accrued-paid)/RAY+carried===earned && funded===reserve+claimed,
    "Staking reward index or reserve does not reconcile");
  requireState((await blockAt(provider,block.number))?.hash===block.hash &&
    (await stakingScope(provider,profile,ethers)).key===scope.key,"Staking snapshot changed");
  return {scope,now,decimals,walletBalance,allowance,active,pending:pending[0],availableAt:pending[1],lockUntil,cooldown,
    paused,emergency,totalActive,totalPending,principalBalance,programBalance,earned,reserve,funded,claimed,rate,finish,
    principalBacked:principalBalance>=totalActive+totalPending,rewardBacked:programBalance>=reserve,fundingPaused,budget,rateCap,durationCap};
}

export async function reviewStaking(provider,profile,action,input,ethers){
  const state=await readStaking(provider,profile,ethers);
  const spec=operations[action];
  requireState(spec,"Invalid staking action");
  const {wallet}=state.scope;
  let args=[];
  if (["approve","stake","request"].includes(action)) {
    requireState(/^\d+(\.\d+)?$/.test(input),"Enter a positive token amount");
    const amount=ethers.parseUnits(input,state.decimals);
    requireState(amount>0n,"Enter a positive token amount");
    if(action==="approve")args=[profile.vault,amount];
    if(action==="stake"){
      requireState(!state.paused && state.principalBacked && amount<=state.allowance && amount<=state.walletBalance,"Stake is paused or balance/approval is insufficient");
      args=[amount,wallet];
    }
    if(action==="request"){
      requireState(state.pending===0n && amount<=state.active && (state.emergency || state.now>=state.lockUntil),"Stake is locked, insufficient, or an exit is pending");
      args=[amount];
    }
  }
  if(action==="lock"){
    requireState(/^\d+$/.test(input),"Enter a Unix lock time");
    const until=BigInt(input);
    requireState(!state.paused && state.active>0n && until>state.now && until>state.lockUntil,"Lock must extend the current time");
    args=[until];
  }
  if(action==="cancel")requireState(state.pending>0n,"No pending exit");
  if(action==="exit"){
    requireState(state.pending>0n && state.now>=state.availableAt && state.principalBacked,"Cooldown active or principal custody underfunded");
    args=[wallet];
  }
  if(action==="claim")requireState(state.earned>0n && state.earned<=state.reserve &&
    state.rewardBacked,"Reward is zero or reserve is underfunded");
  const abi=new ethers.Interface([`function ${spec[1]}${action==="approve"?" returns(bool)":""}`]);
  const tx={from:wallet,to:profile[spec[0]],data:abi.encodeFunctionData(abi.fragments[0],args),value:"0x0"};
  const outcome=await rpc(provider,"eth_call",[tx,"latest"]);
  if(action==="approve")requireState(abi.decodeFunctionResult(abi.fragments[0],outcome)[0],"Approval simulation failed");
  const [gas,price]=await Promise.all([rpc(provider,"eth_estimateGas",[tx]),rpc(provider,"eth_gasPrice")]);
  const requestId=ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address","address","bytes"],[tx.from,tx.to,tx.data]));
  return {state,action,input,tx,requestId,networkFee:BigInt(gas)*BigInt(price),gasLimit:BigInt(gas)*5n/4n+60_000n};
}

export async function submitStaking(provider,profile,review,journal,ethers){
  const current=await reviewStaking(provider,profile,review.action,review.input,ethers);
  const scope=current.state.scope;
  requireState(scope.key===review.state.scope.key && current.requestId===review.requestId,"Staking review changed");
  const nonce=await rpc(provider,"eth_getTransactionCount",[scope.wallet,"pending"]);
  const tx={...current.tx,nonce,gas:ethers.toQuantity(current.gasLimit)};
  return journal.submit({...scope,book:tx.to},{tx,chainId:scope.chainId,nonce:String(BigInt(nonce)),
    requestId:current.requestId,action:current.action},async ()=>{
    requireState((await stakingScope(provider,profile,ethers)).key===scope.key &&
      await rpc(provider,"eth_getTransactionCount",[scope.wallet,"pending"])===nonce,"Wallet or transaction nonce changed");
    const hash=await rpc(provider,"eth_sendTransaction",[tx]);
    requireState(ethers.isHexString(hash,32),"Wallet response missing transaction hash");
    return hash;
  },previous=>verifyStakingReceipt(provider,profile,previous,ethers));
}

export async function verifyStakingReceipt(provider,profile,row,ethers,overrideHash){
  const scope=await stakingScope(provider,profile,ethers);
  const hash=overrideHash||row.hash;
  requireState(row.chainId===scope.chainId && same(row.wallet??row.tx?.from,scope.wallet),"Staking transaction belongs to another wallet");
  if(!hash)return {status:row.rejected?"REJECTED":"UNKNOWN"};
  requireState(ethers.isHexString(hash,32),"Invalid staking transaction hash");
  const receipt=await rpc(provider,"eth_getTransactionReceipt",[hash]);
  if(!receipt)return {status:"PENDING"};
  const [head,at,tx]=await Promise.all([blockAt(provider,"finalized"),blockAt(provider,receipt.blockNumber),
    rpc(provider,"eth_getTransactionByHash",[hash])]);
  requireState(head?.hash && at?.hash,"Staking finality unavailable");
  if(BigInt(head.number)<BigInt(at.number)) return {status:"PENDING"};
  const spec=operations[row.action];
  requireState(spec && same(receipt.transactionHash,hash) && same(receipt.blockHash,at.hash) &&
    same(tx?.blockHash,at.hash) && same(tx.hash,hash) && same(at.transactions?.[Number(BigInt(receipt.transactionIndex))],hash) &&
    same(tx.to,profile[spec[0]]) && same(tx.from,scope.wallet) && same(tx.input,row.tx.data) &&
    BigInt(tx.nonce)===BigInt(row.nonce) && BigInt(tx.value)===0n,"Staking transaction evidence mismatch");
  async function canonical(){
    requireState((await blockAt(provider,at.number))?.hash===at.hash && (await blockAt(provider,head.number))?.hash===head.hash &&
      (await stakingScope(provider,profile,ethers)).key===scope.key,"Staking finalized context changed");
  }
  if(receipt.status==="0x0"){await canonical();return {status:"FAILED",hash};}
  requireState(receipt.status==="0x1","Unknown staking transaction result");
  const prior=await blockAt(provider,ethers.toQuantity(BigInt(at.number)-1n));
  requireState(same(prior?.hash,at.parentHash),"Missing staking parent state");
  const after=await verifyBindings(provider,profile,at,ethers);
  const before=reader(provider,ethers,pinned(prior));
  const find=(contract,definition)=>{
    const abi=new ethers.Interface([`event ${definition}`]);
    return receipt.logs.filter(log=>same(log.address,contract) && !log.removed && same(log.transactionHash,hash) &&
      same(log.blockHash,at.hash) && same(log.topics[0],abi.fragments[0].topicHash)).map(log=>abi.parseLog(log).args);
  };
  const [event,...more]=find(tx.to,spec[2]);
  requireState(event && !more.length && same(event.account??event.owner,scope.wallet) &&
    (!event.caller || same(event.caller,scope.wallet)) && (!event.receiver || same(event.receiver,scope.wallet)),
  "Staking event mismatch");
  const callAbi=new ethers.Interface([`function ${spec[1]}`]);
  const args=callAbi.decodeFunctionData(callAbi.fragments[0],tx.input);
  const {token,vault,rewards}=profile;
  const account=scope.wallet;
  const pending="pendingUnstakeOf(address) view returns(uint256,uint64)";
  const lockTime="lockUntil(address) view returns(uint64)";
  const action=row.action;
  const amount=event.amount??event.value??0n;
  if(action!=="lock")requireState(amount>0n,"Zero staking event amount");
  if(action==="approve"){
    requireState(same(args[0],vault) && same(event.spender,vault) && amount===args[1] &&
      await after(token,"allowance(address,address) view returns(uint256)",[account,vault])===amount,"Staking allowance mismatch");
  } else if(action==="lock"){
    requireState(args[0]===event.newLockUntil &&
      await before(vault,lockTime,[account])===event.previousLockUntil &&
      await after(vault,lockTime,[account])===event.newLockUntil,"Staking lock mismatch");
  } else {
    const [oldPending,newPending]=await Promise.all([before(vault,pending,[account]),after(vault,pending,[account])]);
    const checkDelta=async (contract,signature,params,delta)=>
      requireState((await after(contract,signature,params))-(await before(contract,signature,params))===delta,
        "Staking ledger delta mismatch: "+signature);
    const activeDelta=action==="stake"||action==="cancel"?amount:action==="request"?-amount:0n;
    const pendingDelta=action==="request"?amount:action==="cancel"||action==="exit"?-amount:0n;
    requireState(newPending[0]-oldPending[0]===pendingDelta,"Pending principal mismatch");
    await Promise.all([
      checkDelta(vault,"stakedBalance(address) view returns(uint256)",[account],activeDelta),
      checkDelta(vault,"totalStaked() view returns(uint256)",[],activeDelta),
      checkDelta(vault,"totalPendingUnstake() view returns(uint256)",[],pendingDelta),
      checkDelta(rewards,"rewardReserve() view returns(uint256)",[],action==="claim"?-amount:0n),
      checkDelta(rewards,"totalClaimed() view returns(uint256)",[],action==="claim"?amount:0n)
    ]);
    if(action==="stake"||action==="request")requireState(args[0]===amount,"Staking action amount changed");
    if(action==="stake")requireState(same(args[1],account),"Staking recipient changed");
    if(action==="request")requireState(newPending[1]===event.availableAt,"Unstake availability mismatch");
    if(action==="exit")requireState(same(args[0],account) && BigInt(at.timestamp)>=oldPending[1],"Early or redirected principal return");
    const vaultDelta=action==="stake"?amount:action==="exit"?-amount:0n;
    const rewardDelta=action==="claim"?-amount:0n;
    const balance="balanceOf(address) view returns(uint256)";
    await Promise.all([checkDelta(token,balance,[vault],vaultDelta),checkDelta(token,balance,[rewards],rewardDelta),
      checkDelta(token,balance,[account],-vaultDelta-rewardDelta)]);
    if(vaultDelta || rewardDelta){
      const custody=rewardDelta?rewards:vault;
      const moves=find(token,"Transfer(address indexed from,address indexed to,uint256 value)")
        .filter(log=>same(log.from,vaultDelta>0n?account:custody) && same(log.to,vaultDelta>0n?custody:account));
      requireState(moves.length===1 && moves[0].value===amount,"Staking token transfer mismatch");
    }
  }
  await canonical();
  return {status:"CONFIRMED",hash,amount};
}
