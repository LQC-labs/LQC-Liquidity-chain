import {readSaleRoute} from "./launchpad-sale-route.mjs";
import {readLaunchEmergency,assertLaunchOperationAllowed} from "./launchpad-emergency.mjs";
import {reader,pinned,blockAt} from "../../lqc-system-e2e-32-stage107-candidate/app/lending-service.mjs";

const termsType="tuple(address saleToken,address paymentToken,uint128 saleUnits,uint128 paymentUnits,uint128 minimumRaise,uint128 maximumRaise,uint128 walletCap,uint64 opensAt,uint64 closesAt)";
const scheduleType="tuple(uint64 start,uint64 cliff,uint64 duration,uint64 interval)";
export const saleFields=["saleToken","paymentToken","saleUnits","paymentUnits","minimumRaise","maximumRaise","walletCap","opensAt","closesAt","start","cliff","duration","interval"];
const operations={
  register:["registry","registerProject(bytes32,uint256)","ProjectRegistered(uint256 indexed projectId,address indexed applicant,bytes32 metadataHash)"],
  assign:["registry","assignSaleOperator(uint256,address)","SaleOperatorAssigned(uint256 indexed projectId,address indexed operator)"],
  submit:["registry","submitProject(uint256)","ProjectStatus(uint256 indexed projectId,uint8 status,bytes32 reviewHash)"],
  review:["registry","reviewProject(uint256,bool,bytes32)","ReviewRecommended(uint256 indexed projectId,bool approved,bytes32 reviewHash)"],
  decide:["registry","decideProject(uint256,bool,bytes32)","ProjectStatus(uint256 indexed projectId,uint8 status,bytes32 reviewHash)"],
  disable:["factory","disableProject(uint256)","ProjectDisabled(uint256 indexed projectId)"],
  create:["factory",`createSale(uint256,${termsType},${scheduleType})`,"SaleCreated(uint256 indexed projectId,address indexed sale,address indexed applicant,bytes32 termsHash)"],
  approve:["token","approve(address,uint256)","Approval(address indexed owner,address indexed spender,uint256 value)"],
  fund:["sale","fundInventory()","InventoryFunded(uint256 amount)"],
  cancel:["sale","cancel()","Cancelled(address indexed caller)"],
  finalize:["sale","finalize()","Finalized(uint8 outcome,uint256 contributed,uint256 allocated)"],
  proceeds:["sale","withdrawProceeds()","ProceedsWithdrawn(address indexed applicant,uint256 amount)"],
  surplus:["sale","withdrawSurplusInventory()","InventoryReturned(address indexed applicant,uint256 amount)"]
};
const same=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.toLowerCase()===b.toLowerCase();
const check=(ok,message)=>{if(!ok)throw Error(message);};
const rpc=(provider,method,params=[])=>provider.request({method,params});
const noAddress="0x0000000000000000000000000000000000000000";
const statuses=["미등록","초안","심사 대기","승인","거절"];

async function scope(provider,config,ethers){
  const [chain,accounts]=await Promise.all([rpc(provider,"eth_chainId"),rpc(provider,"eth_accounts")]);
  check(config?.enabled===true && BigInt(chain)===BigInt(config.chainId) && accounts?.[0],"Connect reviewed operations chain and wallet");
  const wallet=ethers.getAddress(accounts[0]);
  const book=ethers.getAddress(config.registry);
  return {wallet,book,chainId:config.chainId,key:["lqc.launch.ops.v1",chain,wallet,book,
    config.registryHash,config.factory,config.factoryHash,config.legacyFactory,config.legacyFactoryHash].join(":")};
}
const formatTime=value=>`${value} (Unix 초)`;
export async function readOperations(provider,config,id,ethers,tag="latest"){
  const owner=await scope(provider,config,ethers);
  const projectId=uint(id??"0",256);
  const block=await blockAt(provider,tag);
  check(ethers.isHexString(block?.hash,32),"Operations block unavailable");
  const at=pinned(block), call=reader(provider,ethers,at), {registry,factory}=config;
  const now=BigInt(block.timestamp);
  const assertCode=async (address,hash)=>{
    const code=await rpc(provider,"eth_getCode",[address,at]);
    check(code!=="0x" && ethers.keccak256(code)===hash,"Operations runtime mismatch");
  };
  const token=async address=>{
    const hash=config.tokens?.[ethers.getAddress(address).toLowerCase()];
    check(hash && await call(policyFactory,"allowedToken(address) view returns(bool)",[address]),"Token is not reviewed and allowed");
    await assertCode(address,hash);
  };
  await Promise.all([assertCode(registry,config.registryHash),assertCode(factory,config.factoryHash)]);
  check(same(await call(factory,"projectRegistry() view returns(address)"),registry),"Factory registry mismatch");
  const [reviewer,approver,count,project,operator,recommended,route]=await Promise.all([
    call(registry,"reviewer() view returns(address)"),call(registry,"approver() view returns(address)"),
    call(registry,"projectCount() view returns(uint256)"),
    call(registry,"projects(uint256) view returns(address applicant,bytes32 metadataHash,bytes32 reviewHash,uint256 minimumStake,uint8 status)",[projectId]),
    call(registry,"saleOperator(uint256) view returns(address)",[projectId]),
    call(registry,"recommendedDecision(uint256) view returns(uint8)",[projectId]),
    readSaleRoute({config,projectId,call,assertCode})
  ]);
  check(!same(approver,noAddress) && !same(approver,reviewer) &&
    same(reviewer,config.reviewer) && same(approver,config.approver),"Distinct reviewed approver and reviewer are required");
  const {saleAddress,disabled,bootstrap,policyFactory,isLegacy,handoffReady}=route;
  const emergencyConfig=isLegacy?{factory:policyFactory}:config;
  const emergency=await readLaunchEmergency({config:emergencyConfig,call,assertCode,reviewer});
  let sale;
  if (!same(saleAddress,noAddress)){
    const read=(name,type)=>call(saleAddress,`${name}() view returns(${type})`);
    const [policy,linked,applicant,linkedRegistry,terms,hash,outcome,cancelled,funded,surplusWithdrawn]=await Promise.all([
      read("policy","address"),read("projectId","uint256"),read("applicant","address"),read("projectRegistry","address"),
      call(saleAddress,`terms() view returns(${termsType.slice(6,-1)})`),read("termsHash","bytes32"),
      read("outcome","uint8"),read("cancelled","bool"),read("inventoryFunded","bool"),read("surplusWithdrawn","bool")
    ]);
    check(same(policy,policyFactory) && same(linkedRegistry,registry) && linked===projectId && same(applicant,project.applicant) &&
      (await rpc(provider,"eth_getCode",[saleAddress,at]))!=="0x","Sale is not linked to reviewed Factory");
    const fields=["paymentBalanceRequired","saleBalanceRequired","inventoryRequired","totalAllocated","totalClaimed",
      "totalContributed","totalRefunded","proceedsPaid","inventoryReturned","bootstrapReserved","bootstrapSpent",
      "vestingStart","vestingCliff","vestingDuration","vestingInterval"];
    const values=Object.fromEntries((await Promise.all(fields.map(async field=>[field,await read(field,"uint256")]))));
    const [payBalance,saleBalance,payerInventory,inventoryAllowance]=await Promise.all([
      call(terms.paymentToken,"balanceOf(address) view returns(uint256)",[saleAddress]),
      call(terms.saleToken,"balanceOf(address) view returns(uint256)",[saleAddress]),
      call(terms.saleToken,"balanceOf(address) view returns(uint256)",[applicant]),
      call(terms.saleToken,"allowance(address,address) view returns(uint256)",[applicant,saleAddress])
    ]);
    check(values.paymentBalanceRequired===values.totalContributed-values.totalRefunded-values.proceedsPaid-values.bootstrapSpent &&
      values.saleBalanceRequired===(funded?values.inventoryRequired-values.totalClaimed-values.inventoryReturned:0n) &&
      values.bootstrapReserved<=values.paymentBalanceRequired && values.totalClaimed<=values.totalAllocated &&
      (outcome===1n ? values.totalRefunded===0n : values.proceedsPaid===0n && values.bootstrapSpent===0n &&
        values.totalClaimed===0n && values.bootstrapReserved===0n),"Escrow obligation mismatch");
    sale={address:saleAddress,terms,hash,outcome,cancelled,funded,surplusWithdrawn,payBalance,saleBalance,payerInventory,
      inventoryAllowance,...values,availableProceeds:outcome===1n?values.paymentBalanceRequired-values.bootstrapReserved:0n,
      claimDue:outcome===1n?values.totalAllocated-values.totalClaimed:0n,
      refundDue:outcome===2n?values.totalContributed-values.totalRefunded:0n};
  }
  let bootstrapState="미연결";
  if (!same(bootstrap,noAddress)) {
    const code=await rpc(provider,"eth_getCode",[bootstrap,at]);
    bootstrapState=config.bootstrapHash && ethers.keccak256(code)===config.bootstrapHash &&
      same(await call(bootstrap,"sales() view returns(address)"),policyFactory)?"Factory 연결 및 코드 일치":"연결 근거 추가 확인 필요";
  }
  check((await blockAt(provider,block.number))?.hash===block.hash &&
    (await scope(provider,config,ethers)).key===owner.key,"Operations wallet or block changed");
  return {owner,block,now,projectId,count,project,reviewer,approver,operator,recommended,sale,disabled,bootstrap,
    bootstrapState,emergency,handoffReady,isLegacy,policyFactory,call,token,projectLabel:disabled?"비활성":statuses[Number(project.status)]};
}

function uint(raw,bits){
  check(/^\d+$/.test(String(raw)),"Use a nonnegative integer in base token units or Unix seconds");
  const n=BigInt(raw);
  check(n<1n<<BigInt(bits),"Value exceeds ABI range");
  return n;
}
function checkedHash(value,ethers){
  check(ethers.isHexString(value,32) && value!==ethers.ZeroHash,"Enter a nonzero bytes32 evidence hash");
  return value;
}
const decision=value=>{
  check(["approve","reject"].includes(value),"Select approve or reject");
  return value==="approve";
};

export async function reviewOperation(provider,config,id,action,input,ethers){
  const state=await readOperations(provider,config,id,ethers);
  const {owner,projectId,project,reviewer,approver,operator,recommended,sale,disabled,now}=state;
  const applicant=same(owner.wallet,project.applicant), operating=same(owner.wallet,operator);
  const reviewing=same(owner.wallet,reviewer), approving=same(owner.wallet,approver);
  const spec=operations[action];
  check(spec,"Unsupported operations action");
  assertLaunchOperationAllowed(action,state.emergency);
  let args, target=config[spec[0]], inventory;
  switch(action){
    case "register": {
      const hash=checkedHash(input.hash,ethers);
      check(!reviewing && !approving,"Governance wallet cannot apply through this panel");
      check(await state.call(config.registry,"registeredProject(address,bytes32) view returns(uint256)",[owner.wallet,hash])===0n,
        "Duplicate application for this wallet and metadata");
      args=[hash,uint(input.minimumStake??"0",256)];break;
    }
    case "assign": {
      const address=ethers.getAddress(input.operator);
      check(applicant && project.status===1n && same(operator,noAddress) &&
        ![noAddress,project.applicant,reviewer,approver].some(role=>same(address,role)),"Independent operator may only be assigned by the applicant in Draft");
      args=[projectId,address];break;
    }
    case "submit":
      check(applicant && project.status===1n && !same(operator,noAddress),"Only the applicant may submit an assigned Draft");
      args=[projectId];break;
    case "review":
      check(reviewing && project.status===2n && recommended===0n && !applicant,"Only the reviewer may recommend once");
      args=[projectId,decision(input.decision),checkedHash(input.hash,ethers)];break;
    case "decide": {
      const approved=decision(input.decision);
      check(approving && !applicant && project.status===2n && recommended===(approved?1n:2n) &&
        same(input.hash,project.reviewHash),"Approver must match the independent recommendation and review hash");
      args=[projectId,approved,checkedHash(input.hash,ethers)];break;
    }
    case "disable":
      target=state.policyFactory;
      check(reviewing && project.status===3n && !disabled,"Only the reviewer may disable an approved project");
      args=[projectId];break;
    case "create": {
      check(state.handoffReady && (!config.legacyFactory || state.emergency.recovery==="relay"),"Legacy handoff and Relay binding are required");
      check(operating && project.status===3n && !disabled && !sale,"Only the operator of an approved project may open one sale");
      const saleToken=ethers.getAddress(input.saleToken), paymentToken=ethers.getAddress(input.paymentToken);
      check(!same(saleToken,paymentToken),"Sale and payment tokens must be different");
      await Promise.all([state.token(saleToken),state.token(paymentToken)]);
      const [saleUnits,paymentUnits,minimum,maximum,cap]=["saleUnits","paymentUnits","minimumRaise","maximumRaise","walletCap"].map(key=>uint(input[key],128));
      const [opens,closes,start,cliff,duration,interval]=["opensAt","closesAt","start","cliff","duration","interval"].map(key=>uint(input[key],64));
      check(saleUnits>0n && paymentUnits>0n && minimum>0n && minimum<=maximum && cap>0n &&
        cap<=maximum && cap*saleUnits/paymentUnits>0n && now<opens && opens<closes &&
        (duration===0n ? start===0n && cliff===0n && interval===0n :
          start>=closes && cliff<=duration && interval>0n && interval<=duration && start+duration<1n<<64n),
      "Invalid fixed price, caps, timing or vesting");
      inventory=maximum*saleUnits/paymentUnits;
      check(await state.call(saleToken,"balanceOf(address) view returns(uint256)",[project.applicant])>=inventory,
        "Applicant inventory cannot back the maximum allocation");
      args=[projectId,[saleToken,paymentToken,saleUnits,paymentUnits,minimum,maximum,cap,opens,closes],
        [start,cliff,duration,interval]];
      break;
    }
    default: {
      check(sale,"Project has no sale");
      const healthy=sale.payBalance>=sale.paymentBalanceRequired && sale.saleBalance>=sale.saleBalanceRequired;
      target=sale.address;
      args=[];
      if(action==="approve"||action==="fund"){
        check((action==="approve"?applicant:operating) && !disabled && !sale.funded && !sale.cancelled &&
          sale.outcome===0n && now<sale.terms.opensAt && sale.payerInventory>=sale.inventoryRequired,
        "Inventory approval or funding is unavailable");
        await state.token(sale.terms.saleToken);
        if(action==="approve"){target=sale.terms.saleToken;args=[sale.address,sale.inventoryRequired];}
        else check(sale.inventoryAllowance>=sale.inventoryRequired,"Applicant inventory allowance is insufficient");
        inventory=sale.inventoryRequired;
      }
      if(action==="cancel") check(sale.outcome===0n && !sale.cancelled && now<sale.terms.closesAt &&
        (reviewing || operating && now<sale.terms.opensAt),"Sale cancellation is unavailable");
      if(action==="finalize") check(sale.outcome===0n &&
        (sale.cancelled || disabled || now>=sale.terms.closesAt),"Sale is not ready to finalize");
      if(action==="proceeds")check(operating && sale.outcome===1n && sale.availableProceeds>0n && healthy,
        "Proceeds are unavailable or escrow is underfunded");
      if(action==="surplus")check(operating && sale.outcome!==0n && sale.funded && !sale.surplusWithdrawn &&
        sale.inventoryRequired>(sale.outcome===1n?sale.totalAllocated:0n) && sale.saleBalance>=sale.saleBalanceRequired,
      "Surplus inventory is unavailable or escrow is underfunded");
    }
  }
  const abi=new ethers.Interface([`function ${spec[1]}${action==="approve"?" returns(bool)":""}`]);
  const tx={from:owner.wallet,to:target,data:abi.encodeFunctionData(abi.fragments[0],args),value:"0x0"};
  const result=await rpc(provider,"eth_call",[tx,"latest"]);
  if(action==="approve")check(abi.decodeFunctionResult(abi.fragments[0],result)[0],"Inventory approval simulation failed");
  const [gas,price]=await Promise.all([rpc(provider,"eth_estimateGas",[tx]),rpc(provider,"eth_gasPrice")]);
  const requestId=ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address","address","bytes"],[tx.from,tx.to,tx.data]));
  return {state,action,input,tx,requestId,inventory,gasLimit:BigInt(gas)*5n/4n+45_000n,estimate:BigInt(gas)*BigInt(price)};
}

export function operationsSummary(s){
  const {owner,sale}=s;
  const assigned=same(owner.wallet,s.project.applicant)?"신청자":same(owner.wallet,s.operator)?"판매 운영자":
    same(owner.wallet,s.reviewer)?"검토자":same(owner.wallet,s.approver)?"승인자":"조회 지갑";
  return [
    `지갑 ${owner.wallet} · ${assigned}`, `등록 프로젝트 ${s.count}개 · 프로젝트 ${s.projectId} · ${s.projectLabel}`,
    `신청자 ${s.project.applicant} · 검토자 ${s.reviewer} · 승인자 ${s.approver} · 운영자 ${s.operator}`,
    `메타데이터 ${s.project.metadataHash} · 검토 해시 ${s.project.reviewHash} · 권고 ${["없음","승인","거절"][Number(s.recommended)]}`,
    `Launchpad ${s.emergency.paused?"중지":"정상"} · 회차 ${s.emergency.epoch} · ${s.emergency.recovery==="relay"?"Relay 복구":"기본 복구"}`,
    `LiquidityBootstrap ${s.bootstrapState} · ${s.bootstrap}`,
    ...(sale?[
      `판매 ${sale.address} · ${["정산 대기","성공 정산","실패 정산"][Number(sale.outcome)]}${sale.cancelled?" · 취소":""}`,
      `판매 토큰 ${sale.terms.saleToken} · 결제 토큰 ${sale.terms.paymentToken} · 가격 ${sale.terms.paymentUnits}/${sale.terms.saleUnits}`,
      `기간 ${formatTime(sale.terms.opensAt)} → ${formatTime(sale.terms.closesAt)} · 목표 ${sale.terms.minimumRaise} · 한도 ${sale.terms.walletCap}`,
      `재원 ${sale.funded?"공급 완료":"공급 전"} · 필요 재고 ${sale.inventoryRequired} · 신청자 재고 ${sale.payerInventory} · 승인 ${sale.inventoryAllowance}`,
      `결제 Escrow ${sale.payBalance} · 환불 의무 ${sale.refundDue} · 운영 인출 가능 ${sale.availableProceeds} (수령인: 신청자) · LP 예약 ${sale.bootstrapReserved}`,
      `판매 Escrow ${sale.saleBalance} · 참여자 지급 의무 ${sale.claimDue} · 지급 완료 ${sale.totalClaimed}`,
      `베스팅 시작 ${sale.vestingStart} · Cliff ${sale.vestingCliff}초 · 기간 ${sale.vestingDuration}초 · 주기 ${sale.vestingInterval}초`,
      "수량은 각 토큰의 최소 단위로 표시됩니다."
    ]:["판매 개설 전"])
  ].join("\n");
}

export const operationJournalScope=state=>({...state.owner,key:state.owner.key+":"+state.projectId});

export async function submitOperation(provider,config,review,journal,ethers){
  const current=await reviewOperation(provider,config,String(review.state.projectId),review.action,review.input,ethers);
  const owner=operationJournalScope(current.state);
  check(owner.key===operationJournalScope(review.state).key && current.requestId===review.requestId,
    "Operations wallet or reviewed action changed");
  const nonce=await rpc(provider,"eth_getTransactionCount",[owner.wallet,"pending"]);
  const tx={...current.tx,nonce,gas:ethers.toQuantity(current.gasLimit)};
  return journal.submit({...owner,book:tx.to},{tx,chainId:owner.chainId,nonce:String(BigInt(nonce)),
    requestId:current.requestId,action:current.action},async()=>{
    check((await scope(provider,config,ethers)).key===current.state.owner.key &&
      await rpc(provider,"eth_getTransactionCount",[owner.wallet,"pending"])===nonce,"Operations wallet or nonce changed");
    const hash=await rpc(provider,"eth_sendTransaction",[tx]);
    check(ethers.isHexString(hash,32),"Wallet did not return an operations transaction hash");
    return hash;
  },row=>verifyOperation(provider,config,String(current.state.projectId),row,ethers));
}

export async function verifyOperation(provider,config,id,row,ethers,overrideHash){
  const owner=await scope(provider,config,ethers);
  const hash=overrideHash||row.hash;
  check(row.chainId===owner.chainId && same(row.wallet??row.tx?.from,owner.wallet),"Operations transaction belongs to another wallet");
  if(!hash)return {status:row.rejected?"REJECTED":"UNKNOWN"};
  check(ethers.isHexString(hash,32),"Invalid operations transaction hash");
  const receipt=await rpc(provider,"eth_getTransactionReceipt",[hash]);
  if(!receipt)return {status:"PENDING"};
  const [head,block,tx]=await Promise.all([blockAt(provider,"finalized"),blockAt(provider,receipt.blockNumber),
    rpc(provider,"eth_getTransactionByHash",[hash])]);
  check(head?.hash && block?.hash,"Operations finality evidence unavailable");
  if(BigInt(head.number)<BigInt(block.number))return {status:"PENDING"};
  const action=row.action,spec=operations[action];
  check(spec && same(receipt.transactionHash,hash) && same(receipt.blockHash,block.hash) &&
    same(tx?.blockHash,block.hash) && same(tx.hash,hash) && same(block.transactions?.[Number(BigInt(receipt.transactionIndex))],hash) &&
    same(tx.from,owner.wallet) && same(tx.to,row.tx.to) && same(tx.input,row.tx.data) && BigInt(tx.value)===0n &&
    BigInt(tx.nonce)===BigInt(row.nonce),"Operations transaction does not match wallet, calldata and receipt");
  const abi=new ethers.Interface([`function ${spec[1]}`]);
  const args=abi.decodeFunctionData(abi.fragments[0],tx.input);
  if(["assign","submit","review","decide","disable","create"].includes(action))
    check(args[0]===BigInt(id),"Project ID mismatch");
  if(spec[0]==="registry" || spec[0]==="factory") {
    const allowedTargets=[config[spec[0]]];
    if(action==="disable"&&config.legacyFactory)allowedTargets.push(config.legacyFactory);
    check(allowedTargets.some(a=>same(tx.to,a)),"Operations target mismatch");
  }
  const recheck=async()=>check((await blockAt(provider,block.number))?.hash===block.hash &&
    (await blockAt(provider,head.number))?.hash===head.hash &&
    (await scope(provider,config,ethers)).key===owner.key,"Operations finalized context changed");
  if(receipt.status==="0x0"){await recheck();return {status:"FAILED",hash};}
  check(receipt.status==="0x1","Unknown operations transaction result");
  const find=(address,definition)=>{
    const iface=new ethers.Interface([`event ${definition}`]);
    return receipt.logs.filter(log=>same(log.address,address) && !log.removed && same(log.transactionHash,hash) &&
      same(log.blockHash,block.hash) && same(log.topics[0],iface.fragments[0].topicHash)).map(log=>iface.parseLog(log).args);
  };
  const [event,...duplicate]=find(tx.to,spec[2]);
  check(event && !duplicate.length,"Operations receipt event missing or duplicated");
  const parent=await blockAt(provider,ethers.toQuantity(BigInt(block.number)-1n));
  check(same(parent?.hash,block.parentHash),"Operations parent block changed");
  const project=action==="register"?event.projectId:BigInt(id);
  const [before,after]=await Promise.all([readOperations(provider,config,String(project),ethers,parent.number),
    readOperations(provider,config,String(project),ethers,block.number)]);
  check(same(before.block.hash,parent.hash) && same(after.block.hash,block.hash) &&
    (event.projectId===undefined || event.projectId===project),"Operations event project or block mismatch");
  const old=before.sale, next=after.sale;
  const p=after.project;
  if(action==="register")check(before.project.status===0n && p.status===1n && same(p.applicant,owner.wallet) &&
    same(event.applicant,owner.wallet) && same(args[0],event.metadataHash) && same(args[0],p.metadataHash) &&
    p.minimumStake===args[1] && after.count===before.count+1n &&
    await after.call(config.registry,"registeredProject(address,bytes32) view returns(uint256)",[owner.wallet,args[0]])===project,
    "Registered project does not match its lookup and event");
  if(action==="assign")check(before.project.status===1n && p.status===1n && same(before.operator,noAddress) &&
    same(event.operator,args[1]) && same(after.operator,args[1]),"Operator assignment mismatch");
  if(action==="submit")check(before.project.status===1n && p.status===2n && event.status===2n,"Submission status mismatch");
  if(action==="review")check(before.recommended===0n && p.status===2n && event.approved===args[1] && same(event.reviewHash,args[2]) &&
    same(p.reviewHash,args[2]) && after.recommended===(args[1]?1n:2n),"Review recommendation mismatch");
  if(action==="decide")check(before.project.status===2n && p.status===(args[1]?3n:4n) && event.status===p.status &&
    same(event.reviewHash,args[2]) && same(p.reviewHash,args[2]),"Approval decision mismatch");
  if(action==="disable")check(same(tx.to,before.policyFactory) && same(tx.to,after.policyFactory) &&
    !before.disabled && after.disabled && p.status===3n,"Disable flag mismatch");
  if(action==="create"){
    const values=next && saleFields.slice(0,9).map(field=>next.terms[field]);
    const schedule=next && [next.vestingStart,next.vestingCliff,next.vestingDuration,next.vestingInterval];
    const equalTerms=(values,args)=>values.every((value,i)=>typeof value==="bigint"?value===args[i]:same(value,args[i]));
    const policy=ethers.id(args[2][2]===0n?"LQC_FIXED_PRICE_IMMEDIATE_CLAIM_V1":"LQC_FIXED_PRICE_PERIODIC_CLAIM_V2");
    const types=["uint256","address","address","address","uint256","address","bytes32",termsType];
    const payload=next && [owner.chainId,next.address,config.factory,config.registry,project,p.applicant,policy,args[1]];
    if(args[2][2]!==0n){types.push(scheduleType);payload?.push(args[2]);}
    check(!old && next && same(event.sale,next.address) && same(event.applicant,p.applicant) && same(event.termsHash,next.hash) &&
      next.hash===ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(types,payload)) &&
      equalTerms(values,args[1]) && equalTerms(schedule,args[2]) && !next.funded && next.totalContributed===0n &&
      next.inventoryRequired===next.terms.maximumRaise*next.terms.saleUnits/next.terms.paymentUnits,"Sale terms or creation accounting mismatch");
  }
  if(["approve","fund","cancel","finalize","proceeds","surplus"].includes(action)){
    check(old && next && same(old.hash,next.hash) &&
      same(tx.to,action==="approve"?next.terms.saleToken:next.address),"Operations sale identity changed");
    const matchTransfer=(token,from,to,amount)=>{
      const events=find(token,"Transfer(address indexed from,address indexed to,uint256 value)")
        .filter(log=>same(log.from,from) && same(log.to,to));
      check(events.length===1 && events[0].value===amount,"Inventory or proceeds transfer mismatch");
    };
    const balanceDelta=async(token,wallet,amount)=>{
      const sig="balanceOf(address) view returns(uint256)";
      check(await after.call(token,sig,[wallet])-await before.call(token,sig,[wallet])===amount,"Applicant balance mismatch");
    };
    if(action==="approve") check(same(event.owner,p.applicant) && same(event.spender,next.address) && same(args[0],next.address) &&
      event.value===args[1] && event.value===next.inventoryAllowance && old.saleBalance===next.saleBalance,"Inventory approval mismatch");
    if(action==="fund"){
      check(!old.funded && next.funded && event.amount===next.inventoryRequired &&
        next.saleBalance-old.saleBalance===event.amount && next.saleBalanceRequired-old.saleBalanceRequired===event.amount &&
        old.payBalance===next.payBalance,"Inventory funding ledger mismatch");
      matchTransfer(next.terms.saleToken,p.applicant,next.address,event.amount);
      await balanceDelta(next.terms.saleToken,p.applicant,-event.amount);
    }
    if(action==="cancel")check(!old.cancelled && next.cancelled && same(event.caller,owner.wallet) &&
      old.outcome===next.outcome && old.payBalance===next.payBalance,"Sale cancellation mismatch");
    if(action==="finalize"){
      const expected=old.cancelled || before.disabled || old.totalContributed<old.terms.minimumRaise?2n:1n;
      check(old.outcome===0n && next.outcome===expected && event.outcome===expected &&
        event.contributed===next.totalContributed && event.allocated===next.totalAllocated &&
        old.payBalance===next.payBalance && old.saleBalance===next.saleBalance,"Sale finalization mismatch");
    }
    if(action==="proceeds"){
      check(old.outcome===1n && next.outcome===1n && same(event.applicant,p.applicant) &&
        event.amount===old.availableProceeds && next.proceedsPaid-old.proceedsPaid===event.amount &&
        old.payBalance-next.payBalance===event.amount && next.payBalance>=next.paymentBalanceRequired &&
        next.bootstrapReserved===old.bootstrapReserved && next.saleBalance===old.saleBalance &&
        next.claimDue===old.claimDue && next.totalRefunded===old.totalRefunded,"Proceeds or participant coverage mismatch");
      matchTransfer(next.terms.paymentToken,next.address,p.applicant,event.amount);
      await balanceDelta(next.terms.paymentToken,p.applicant,event.amount);
    }
    if(action==="surplus"){
      check(old.outcome!==0n && !old.surplusWithdrawn && next.surplusWithdrawn && same(event.applicant,p.applicant) &&
        next.inventoryReturned-old.inventoryReturned===event.amount && old.saleBalance-next.saleBalance===event.amount &&
        next.saleBalance>=next.saleBalanceRequired && old.payBalance===next.payBalance &&
        old.claimDue===next.claimDue && old.refundDue===next.refundDue,"Surplus inventory or participant coverage mismatch");
      matchTransfer(next.terms.saleToken,next.address,p.applicant,event.amount);
      await balanceDelta(next.terms.saleToken,p.applicant,event.amount);
    }
  }
  await recheck();
  return {status:"CONFIRMED",hash,projectId:String(project),sale:next?.address};
}
