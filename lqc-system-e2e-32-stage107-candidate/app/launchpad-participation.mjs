import {readLaunchpad} from "./launchpad.mjs";
import {reader,pinned,blockAt} from "./lending-service.mjs";

const same=(a,b)=>typeof a==="string" && typeof b==="string" && a.toLowerCase()===b.toLowerCase();
const check=(condition,message)=>{if(!condition)throw Error(message);};
const rpc=(provider,method,params=[])=>provider.request({method,params});
const min=(...values)=>values.reduce((a,b)=>a<b?a:b);
const operations={
  approve:["approve(address,uint256)","Approval(address indexed owner,address indexed spender,uint256 value)"],
  contribute:["contribute(uint128)","Contributed(address indexed participant,uint256 amount,uint256 allocationAdded)"],
  refund:["refund()","Refunded(address indexed participant,uint256 amount)"],
  claim:["claim()","Claimed(address indexed participant,uint256 amount)"]
};

async function scope(provider,config,projectId,ethers) {
  const [chain,accounts]=await Promise.all([rpc(provider,"eth_chainId"),rpc(provider,"eth_accounts")]);
  check(config?.enabled===true && BigInt(chain)===BigInt(config.chainId) && accounts?.[0],"Connect the reviewed Launchpad wallet and chain");
  check(/^[1-9]\d*$/.test(String(projectId)) && BigInt(projectId)<=ethers.MaxUint256,"Invalid project ID");
  const project=config.projects?.[String(projectId)];
  check(project && [config.factoryHash,config.registryHash,project.termsHash,project.saleHash,project.paymentHash,
    project.saleTokenHash].every(value=>ethers.isHexString(value,32)),"Project has no reviewed runtime manifest");
  const wallet=ethers.getAddress(accounts[0]);
  const book=ethers.getAddress(project.sale);
  return {wallet,book,chainId:config.chainId,id:String(projectId),project,
    key:["lqc.launch.v1",chain,wallet,config.factory,config.registry,projectId,book,project.termsHash,
      project.saleHash,project.paymentHash,project.saleTokenHash].join(":")};
}

export async function readParticipation(provider,config,projectId,ethers,tag="latest") {
  const owner=await scope(provider,config,projectId,ethers);
  const wrapped=new ethers.BrowserProvider(provider,config.chainId,{cacheTimeout:-1});
  let view;
  try { view=await readLaunchpad({provider:wrapped,ethers,config,account:owner.wallet,projectId,tag}); }
  finally {await wrapped.destroy();}
  const {block,saleAddress,terms,status,outcome,paymentDue,saleDue}=view;
  const {factory,registry}=config;
  const {project,wallet}=owner;
  const call=reader(provider,ethers,pinned(block));
  check(same(saleAddress,owner.book) && same(terms.paymentToken,project.paymentToken) && same(terms.saleToken,project.saleToken) &&
    !same(terms.paymentToken,terms.saleToken),"Sale or token address does not match manifest");
  const runtime=[[registry,config.registryHash],[saleAddress,project.saleHash],
    [terms.paymentToken,project.paymentHash],[terms.saleToken,project.saleTokenHash]];
  await Promise.all(runtime.map(async ([address,hash])=>{
    const code=await rpc(provider,"eth_getCode",[address,pinned(block)]);
    check(code!=="0x" && ethers.keccak256(code)===hash,"Launchpad runtime mismatch");
  }));
  const id=BigInt(projectId);
  const readSale=(field,type)=>call(saleAddress,`${field}() view returns(${type})`);
  const readToken=(token,signature,args)=>call(token,signature,args);
  const totals=["totalContributed","totalAllocated","totalClaimed","totalRefunded","proceedsPaid","bootstrapSpent",
    "inventoryRequired","inventoryReturned"];
  const [factoryRegistry,saleRegistry,registered,eligible,disabled,paymentAllowed,saleAllowed,funded,cancelled,...data]=await Promise.all([
    call(factory,"projectRegistry() view returns(address)"),readSale("projectRegistry","address"),
    call(registry,"projects(uint256) view returns(address applicant,bytes32 metadataHash,bytes32 reviewHash,uint256 minimumStake,uint8 status)",[id]),
    call(registry,"isEligible(uint256,address) view returns(bool)",[id,wallet]),
    call(factory,"projectDisabled(uint256) view returns(bool)",[id]),
    ...[terms.paymentToken,terms.saleToken].map(address=>call(factory,"allowedToken(address) view returns(bool)",[address])),
    readSale("inventoryFunded","bool"),readSale("cancelled","bool"),
    ...totals.map(name=>readSale(name,"uint256")),
    readToken(terms.paymentToken,"balanceOf(address) view returns(uint256)",[wallet]),
    readToken(terms.saleToken,"balanceOf(address) view returns(uint256)",[wallet]),
    readToken(terms.paymentToken,"allowance(address,address) view returns(uint256)",[wallet,saleAddress]),
    ...[terms.paymentToken,terms.saleToken].map(token=>readToken(token,"decimals() view returns(uint8)"))
  ]);
  check(same(factoryRegistry,registry) && same(saleRegistry,registry) && registered.status>0n &&
    same(await readSale("applicant","address"),registered.applicant),"Project registry binding mismatch");
  const [raised,allocated,claimed,refunded,proceeds,bootstrap,inventory,returned,balance,saleWalletBalance,allowance,paymentDecimals,saleDecimals]=data;
  check(raised<=terms.maximumRaise && status.contributed<=raised && status.contributed<=terms.walletCap &&
    status.allocated<=allocated && allocated<=inventory && claimed<=allocated && status.paid<=status.allocated && refunded<=raised &&
    status.paid<=claimed && (!status.refunded || refunded>=status.contributed) &&
    paymentDue===raised-refunded-proceeds-bootstrap && saleDue===(funded?inventory-claimed-returned:0n) &&
    (outcome===1n?refunded===0n:claimed===0n && proceeds===0n && bootstrap===0n) &&
    !(status.available>0n && status.refundable>0n),"Sale and escrow obligations do not reconcile");
  const time=BigInt(block.timestamp);
  const open=outcome===0n && funded && !cancelled && !disabled && registered.status===3n &&
    eligible && !same(wallet,registered.applicant) && paymentAllowed && saleAllowed &&
    time>=terms.opensAt && time<terms.closesAt;
  const purchaseLimit=open?min(balance,terms.walletCap-status.contributed,terms.maximumRaise-raised):0n;
  const refundDue=outcome===2n?raised-refunded:0n;
  const claimDue=outcome===1n?allocated-claimed:0n;
  check((await blockAt(provider,block.number))?.hash===block.hash &&
    (await scope(provider,config,projectId,ethers)).key===owner.key,"Launchpad wallet or block changed");
  return {...view,owner,registered,open,cancelled,disabled,raised,allocated,claimed,refunded,balance,saleWalletBalance,
    allowance,paymentDecimals,saleDecimals,purchaseLimit,refundDue,claimDue};
}

export async function reviewLaunchAction(provider,config,id,action,input,ethers) {
  const reviewed=await readParticipation(provider,config,id,ethers);
  const {owner,status,terms,saleAddress,paymentDecimals,purchaseLimit}=reviewed;
  const spec=operations[action];
  check(spec,"Unsupported Launchpad action");
  let args=[];
  if (action==="approve" || action==="contribute") {
    check(/^\d+(\.\d+)?$/.test(input),"Enter a positive payment amount");
    const amount=ethers.parseUnits(input,paymentDecimals);
    check(amount>0n && amount<=purchaseLimit,"Sale unavailable or amount exceeds balance or participation cap");
    if (action==="contribute") {
      check(amount<=reviewed.allowance,"Payment allowance is insufficient");
      check((status.contributed+amount)*terms.saleUnits/terms.paymentUnits>status.allocated,"Payment does not add an allocation");
    }
    args=action==="approve"?[saleAddress,amount]:[amount];
  }
  if(action==="refund")check(reviewed.outcome===2n && status.refundable>0n && !status.refunded,"Refund is unavailable");
  if(action==="claim")check(reviewed.outcome===1n && status.available>0n,"Claim is unavailable or vesting is locked");
  const abi=new ethers.Interface([`function ${spec[0]}${action==="approve"?" returns(bool)":""}`]);
  const tx={from:owner.wallet,to:action==="approve"?terms.paymentToken:saleAddress,
    data:abi.encodeFunctionData(abi.fragments[0],args),value:"0x0"};
  const output=await rpc(provider,"eth_call",[tx,"latest"]);
  if (action==="approve")check(abi.decodeFunctionResult(abi.fragments[0],output)[0],"Payment approval simulation failed");
  const [gas,gasPrice]=await Promise.all([rpc(provider,"eth_estimateGas",[tx]),rpc(provider,"eth_gasPrice")]);
  const requestId=ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address","address","bytes"],[tx.from,tx.to,tx.data]));
  return {reviewed,action,input,tx,requestId,networkFee:BigInt(gas)*BigInt(gasPrice),gasLimit:BigInt(gas)*5n/4n+30_000n};
}

export async function submitLaunchAction(provider,config,review,journal,ethers){
  const current=await reviewLaunchAction(provider,config,review.reviewed.owner.id,review.action,review.input,ethers);
  const owner=current.reviewed.owner;
  check(owner.key===review.reviewed.owner.key && current.requestId===review.requestId,"Launchpad wallet or reviewed transaction changed");
  const nonce=await rpc(provider,"eth_getTransactionCount",[owner.wallet,"pending"]);
  const tx={...current.tx,nonce,gas:ethers.toQuantity(current.gasLimit)};
  return journal.submit({...owner,book:tx.to},{tx,chainId:owner.chainId,nonce:String(BigInt(nonce)),requestId:current.requestId,
    action:current.action},async ()=>{
    check((await scope(provider,config,owner.id,ethers)).key===owner.key &&
      await rpc(provider,"eth_getTransactionCount",[owner.wallet,"pending"])===nonce,"Wallet or transaction nonce changed");
    const hash=await rpc(provider,"eth_sendTransaction",[tx]);
    check(ethers.isHexString(hash,32),"Wallet did not return a transaction hash");
    return hash;
  },previous=>verifyLaunchReceipt(provider,config,owner.id,previous,ethers));
}

export async function verifyLaunchReceipt(provider,config,id,row,ethers,overrideHash) {
  const owner=await scope(provider,config,id,ethers);
  check(row.chainId===owner.chainId && same(row.wallet??row.tx?.from,owner.wallet),"Launchpad transaction belongs to another wallet");
  const hash=overrideHash||row.hash;
  if(!hash)return {status:row.rejected?"REJECTED":"UNKNOWN"};
  check(ethers.isHexString(hash,32),"Invalid transaction hash");
  const receipt=await rpc(provider,"eth_getTransactionReceipt",[hash]);
  if(!receipt)return {status:"PENDING"};
  const [finalized,block,tx]=await Promise.all([blockAt(provider,"finalized"),blockAt(provider,receipt.blockNumber),
    rpc(provider,"eth_getTransactionByHash",[hash])]);
  check(finalized?.hash && block?.hash,"Launchpad finality evidence unavailable");
  if(BigInt(finalized.number)<BigInt(block.number))return {status:"PENDING"};
  const spec=operations[row.action],approval=row.action==="approve";
  const recipient=approval?owner.project.paymentToken:owner.book;
  check(spec && same(receipt.transactionHash,hash) && same(receipt.blockHash,block.hash) &&
    same(tx?.blockHash,block.hash) && same(tx.hash,hash) && same(block.transactions?.[Number(BigInt(receipt.transactionIndex))],hash) &&
    same(tx.from,owner.wallet) && same(tx.to,recipient) && same(row.tx.to,recipient) && same(tx.input,row.tx.data) &&
    BigInt(tx.nonce)===BigInt(row.nonce) && BigInt(tx.value)===0n,"Launchpad transaction evidence does not match review");
  const recheck=async()=>check((await blockAt(provider,block.number))?.hash===block.hash &&
    (await blockAt(provider,finalized.number))?.hash===finalized.hash &&
    (await scope(provider,config,id,ethers)).key===owner.key,"Launchpad finalized wallet or chain context changed");
  if(receipt.status==="0x0"){await recheck();return {status:"FAILED",hash};}
  check(receipt.status==="0x1","Unknown Launchpad receipt status");
  const parent=await blockAt(provider,ethers.toQuantity(BigInt(block.number)-1n));
  check(same(parent?.hash,block.parentHash),"Launchpad accounting parent block changed");
  const [old,next]=await Promise.all([readParticipation(provider,config,id,ethers,parent.number),
    readParticipation(provider,config,id,ethers,block.number)]);
  check(same(old.block.hash,parent.hash) && same(next.block.hash,block.hash),"Launchpad accounting block changed");
  const find=(address,definition)=>{
    const abi=new ethers.Interface([`event ${definition}`]);
    return receipt.logs.filter(log=>same(log.address,address) && !log.removed && same(log.transactionHash,hash) &&
      same(log.blockHash,block.hash) && same(log.topics[0],abi.fragments[0].topicHash)).map(log=>abi.parseLog(log).args);
  };
  const [event,...rest]=find(recipient,spec[1]);
  const abi=new ethers.Interface([`function ${spec[0]}`]);
  const args=abi.decodeFunctionData(abi.fragments[0],tx.input);
  check(event && !rest.length && same(event.participant??event.owner,owner.wallet),"Launchpad event mismatch");
  const value=event.amount??event.value;
  if(approval) {
    check(value===args[1] && same(args[0],owner.book) && same(event.spender,owner.book) &&
      next.allowance===value && old.raised===next.raised && old.paymentBalance===next.paymentBalance &&
      old.saleBalance===next.saleBalance,"Approval event and escrow amounts disagree");
  } else {
    const incoming=row.action==="contribute", refund=row.action==="refund";
    const signed=incoming?value:-value;
    const asset=row.action==="claim"?next.terms.saleToken:next.terms.paymentToken;
    const moves=find(asset,"Transfer(address indexed from,address indexed to,uint256 value)")
      .filter(item=>same(item.from,incoming?owner.wallet:owner.book) && same(item.to,incoming?owner.book:owner.wallet));
    check(value>0n && moves.length===1 && moves[0].value===value,"Launchpad token transfer mismatch");
    check(next.raised-old.raised===(incoming?value:0n) &&
      next.allocated-old.allocated===(incoming?event.allocationAdded:0n) &&
      next.status.contributed-old.status.contributed===(incoming?value:0n) &&
      next.status.allocated-old.status.allocated===(incoming?event.allocationAdded:0n) &&
      next.refunded-old.refunded===(refund?value:0n) &&
      next.status.refunded===(refund?true:old.status.refunded) &&
      next.claimed-old.claimed===(row.action==="claim"?value:0n) &&
      next.status.paid-old.status.paid===(row.action==="claim"?value:0n),"Launchpad position accounting delta mismatch");
    const paymentDelta=row.action==="claim"?0n:signed;
    const saleDelta=row.action==="claim"?signed:0n;
    check(next.paymentBalance-old.paymentBalance===paymentDelta && next.paymentDue-old.paymentDue===paymentDelta &&
      next.saleBalance-old.saleBalance===saleDelta && next.saleDue-old.saleDue===saleDelta &&
      next.balance-old.balance===-paymentDelta && next.saleWalletBalance-old.saleWalletBalance===-saleDelta,
    "Launchpad escrow and wallet balance delta mismatch");
    if (incoming)check(value===args[0] && next.outcome===0n,"Contribution amount or outcome mismatch");
    else if (refund)check(old.outcome===2n && next.outcome===2n && !old.status.refunded &&
      value===old.status.refundable && next.status.refundable===0n,"Refund amount or outcome mismatch");
    else check(old.outcome===1n && next.outcome===1n && next.status.refundable===0n,"Claim and refund are mutually exclusive");
  }
  await recheck();
  return {status:"CONFIRMED",hash,value};
}
