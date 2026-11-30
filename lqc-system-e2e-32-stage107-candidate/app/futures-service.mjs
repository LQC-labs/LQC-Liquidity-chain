import {reader,pinned,blockAt} from "./lending-service.mjs";
import {recoveryAnchor} from "./solver-autorecovery.mjs";

const rpc=(provider,method,params=[])=>provider.request({method,params});
const same=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.toLowerCase()===b.toLowerCase();
const BPS=10000n;
const fields="user:address marketId:uint256 action:uint8 sizeUsd:uint256 margin:uint256 isLong:bool priceLimit:uint256 positionId:uint256 deadline:uint256 nonce:uint256".split(" ").map(field=>{
  const [name,type]=field.split(":");
  return {name,type};
});
const typename="AuthorizedPositionAction";
const actions=["open","reduce","close","addMargin","removeMargin","increase"];
const signatures={
  approve:"approve(address,uint256)",
  deposit:"deposit(address,uint256)",
  withdraw:"withdraw(address,uint256)",
  funding:"settleFunding(uint256)"
};
const signedMethod="executeAuthorizedPositionAction";
const events={
  increase:"PositionIncreased(address indexed account,uint256 indexed marketId,uint256 addedSizeUsd,uint256 addedMargin,uint256 fillPrice,uint256 entryPrice)",
  approve:"Approval(address indexed owner,address indexed spender,uint256 amount)",
  deposit:"Deposit(address indexed account,address indexed token,uint256 amount)",
  withdraw:"Withdrawal(address indexed account,address indexed token,uint256 amount)",
  open:"PositionOpened(address indexed account,uint256 indexed marketId,bool isLong,uint256 margin,uint256 sizeUsd,uint256 entryPrice)",
  reduce:"PositionReduced(address indexed account,uint256 indexed marketId,uint256 reducedSizeUsd,uint256 releasedMargin,uint256 remainingSizeUsd,uint256 remainingMargin,uint256 exitPrice,int256 pnl)",
  close:"PositionClosed(address indexed account,uint256 indexed marketId,uint256 exitPrice,int256 pnl)",
  addMargin:"PositionMarginAdjusted(address indexed account,uint256 indexed marketId,uint256 margin)",
  removeMargin:"PositionMarginAdjusted(address indexed account,uint256 indexed marketId,uint256 margin)",
  funding:"FundingSettled(address indexed account,uint256 indexed marketId,int256 payment,int256 indexRay)"
};
const ledgerEvents=[
  events.deposit,events.withdraw,"CollateralLocked(address indexed account,address indexed token,uint256 amount)",
  "CollateralUnlocked(address indexed account,address indexed token,uint256 amount)",
  "PnLSettled(address indexed account,address indexed token,int256 pnl)",
  "FundingSettled(address indexed account,address indexed token,int256 payment,uint256 fundingPoolBalance)",
  "TradingFeeCollected(address indexed account,address indexed token,uint256 fee,uint256 insuranceAmount,uint256 treasuryAmount)"
];
const contractAbi=ethers=>new ethers.Interface(Object.values(signatures).map(x=>"function "+x).concat(
  "function "+signedMethod+"(("+fields.map(f=>f.type+" "+f.name).join(",")+") request,bytes signature)"
));
const abs=value=>value<0n?-value:value;

async function scopeFor(provider,profile,ethers){
  const [chain,accounts]=await Promise.all([rpc(provider,"eth_chainId"),rpc(provider,"eth_accounts")]);
  if(profile?.status!=="READY"||!accounts?.[0]||BigInt(chain)!==BigInt(profile.chainId))throw Error("검토된 체인과 지갑을 연결하세요.");
  const wallet=ethers.getAddress(accounts[0]);
  return {wallet,chainId:profile.chainId,key:["lqc.futures",profile.chainId,wallet,profile.engine.address,profile.engine.hash,profile.registry.hash,profile.vault.hash,profile.collateral.hash,profile.marketId].join(":")};
}

export async function futuresState(provider,profile,ethers,block,scope){
  scope??=await scopeFor(provider,profile,ethers);
  block??=await blockAt(provider,"latest");
  if(!ethers.isHexString(block?.hash,32))throw Error("블록을 확인할 수 없습니다.");
  const at=pinned(block),call=reader(provider,ethers,at);
  for(const key of ["engine","registry","vault","collateral","oracle"]){
    const {address,hash}=profile[key];
    const code=await rpc(provider,"eth_getCode",[address,at]);
    if(code==="0x"||ethers.keccak256(code)!==hash)throw Error("배포 코드 불일치: "+key);
  }
  const {engine,registry,vault,collateral,oracle,marketId:id}=Object.fromEntries(Object.entries(profile).map(([key,value])=>[key,value?.address??value]));
  const wallet=scope.wallet;
  const market=await call(registry,"markets(uint256) view returns(bytes32,address,address,address,uint32,uint32,bool)",[id]);
  if(!same(market[1],profile.indexToken)||!same(market[2],collateral)||!same(market[3],oracle)||
    !same(await call(engine,"registry() view returns(address)"),registry)||
    !same(await call(engine,"vault() view returns(address)"),vault)||
    !same(await call(vault,"engine() view returns(address)"),engine)||
    await call(collateral,"decimals() view returns(uint8)")!==18n)throw Error("시장·증거금 계약 연결 불일치");
  const [mode,approved,supported,position,positionId,nonce,fee,available,locked,accounted,pool,insurance,treasury,cash,balance,allowance]=await Promise.all([
    call(registry,"marketMode(uint256) view returns(uint8)",[id]),
    call(registry,"isRecoveryOracleApproved(uint256) view returns(bool)",[id]),
    call(vault,"supportedCollateral(address) view returns(bool)",[collateral]),
    call(engine,"positions(address,uint256) view returns(uint256,uint256,uint256,bool,bool)",[wallet,id]),
    call(engine,"positionIds(address,uint256) view returns(uint256)",[wallet,id]),
    call(engine,"actionNonces(address) view returns(uint256)",[wallet]),
    call(engine,"tradingFeeBps(uint256) view returns(uint256)",[id]),
    ...["availableBalance","lockedBalance"].map(g=>call(vault,g+"(address,address) view returns(uint256)",[wallet,collateral])),
    ...["totalAccounted","fundingPoolBalance","insuranceFeeReserve","treasuryFeeReserve"].map(g=>call(vault,g+"(address) view returns(uint256)",[collateral])),
    ...[vault,wallet].map(a=>call(collateral,"balanceOf(address) view returns(uint256)",[a])),
    call(collateral,"allowance(address,address) view returns(uint256)",[wallet,vault])
  ]);
  if(mode>2n)throw Error("지원하지 않는 시장 상태");
  let price,updatedAt;
  if(approved&&mode!==2n&&profile.oraclePolicy==="READABLE"){
    try{
      const [mark,stamp]=await call(oracle,"getPrice(address) view returns(uint256,uint256)",[market[1]]);
      const time=BigInt(block.timestamp);
      if(mark>0n&&stamp>0n&&stamp<=time&&time-stamp<=120n){price=mark;updatedAt=stamp;}
    }catch{ /* No executable quote on read failure. */ }
  }
  const [margin,size,entry,isLong,open]=position;
  const funding=open?await call(engine,"previewFundingPayment(address,uint256) view returns(int256)",[wallet,id]):undefined;
  const fundingLedger=await call(engine,"fundingLedgers(address,uint256) view returns(int256,int256,uint256,uint256)",[wallet,id]);
  const pnl=open&&price!==undefined?(isLong?1n:-1n)*(price-entry)*size/entry:undefined;
  const maintenance=size*market[5]/BPS;
  const equityBase=margin+(funding??0n);
  const liquidation=open&&price!==undefined&&equityBase>=0n
    ? (entry*(size+(isLong?1n:-1n)*(maintenance-equityBase)))/size:undefined;
  const interest=await call(engine,"openInterestUsd(uint256) view returns(uint256)",[id]);
  return {interest,scope,block,mode,approved,supported,margin,size,entry,isLong,open,positionId,nonce,fee,available,locked,
    accounted,pool,insurance,treasury,cash,balance,allowance,price,updatedAt,funding,pnl,recognizedFunding:fundingLedger[0],
    liquidation:liquidation>0n?liquidation:undefined,leverage:margin?size*BPS/margin:undefined,
    maxLeverage:market[4],maintenanceBps:market[5]};
}

export async function reviewFutures(provider,profile,input,ethers){
  const state=await futuresState(provider,profile,ethers);
  const {action}=input;
  const amount=value=>{
    if(typeof value!=="string"||!/^\d+(\.\d{1,18})?$/.test(value))throw Error("수량 형식을 확인하세요.");
    const result=ethers.parseUnits(value,18);
    if(result<=0n)throw Error("수량은 양수여야 합니다.");
    return result;
  };
  const index=actions.indexOf(action);
  let message,args,target=profile.engine.address,size=0n,margin=0n,fee=0n,extension;
  if(index!==-1){
    if(state.price===undefined||!state.approved||state.mode===2n)throw Error("검증된 현재 가격을 사용할 수 없습니다.");
    if(state.mode!==0n&&["open","increase","removeMargin"].includes(action))throw Error("위험 증가가 제한된 시장입니다.");
    if(action==="open"&&state.open)throw Error("시장별 하나의 포지션만 지원합니다. 기존 포지션을 종료한 뒤 다시 개설하세요.");
    if(action!=="open"&&!state.open)throw Error("열린 포지션이 없습니다.");
    size=action==="increase"||action==="reduce"||(action==="open"&&!input.leverage)?amount(input.size):state.size;
    margin=["open","addMargin","removeMargin","increase"].includes(action)?amount(input.amount):0n;
    if(action==="open"&&input.leverage){
      const requested=amount(input.leverage);
      size=margin*requested/10n**18n;
      if(size===0n)throw Error("레버리지 적용 후 명목 금액이 0입니다.");
    }
    if(action==="open"&&size*BPS>margin*state.maxLeverage)throw Error("최대 레버리지 초과");
    if(action==="reduce"&&size>=state.size)throw Error("전액 회수에는 포지션 종료를 사용하세요.");
    if(action==="removeMargin"&&margin>=state.margin)throw Error("잠금 증거금 회수 한도 초과");
    fee=["open","reduce","close","increase"].includes(action)?size*state.fee/BPS:0n;
    if(action!=="removeMargin"&&state.available<margin+fee)throw Error("가용 증거금 부족");
    if(!/^\d{1,4}$/.test(input.slippageBps)||BigInt(input.slippageBps)>1000n)throw Error("슬리피지는 0–1,000 bps만 허용됩니다.");
    if(action==="increase"){
      if(input.side!==(state.isLong?"long":"short"))throw Error("기존 포지션과 같은 방향만 추가할 수 있습니다.");
      const total=state.size+size;
      const numerator=total*state.entry*state.price;
      const denominator=state.size*state.price+size*state.entry;
      if(numerator>ethers.MaxUint256||denominator>ethers.MaxUint256)throw Error("수량·가격 정밀도 범위 초과");
      const entry=numerator/denominator+(state.isLong&&numerator%denominator!==0n?1n:0n);
      if(entry===0n)throw Error("평균 진입가를 산정할 수 없습니다.");
      const combined=(state.isLong?1n:-1n)*(state.price-entry)*total/entry;
      if(state.pnl-combined<0n||state.pnl-combined>1n)throw Error("진입가 반올림 허용 범위 초과");
      const totalMargin=state.margin+margin,eligible=totalMargin+(combined<0n?combined:0n);
      const maintenance=total*state.maintenanceBps/BPS;
      if(eligible<=maintenance||total*BPS>eligible*state.maxLeverage)throw Error("추가 후 최대 레버리지 또는 유지 증거금 조건을 초과합니다.");
      const estimatedLiquidation=entry*(total+(state.isLong?1n:-1n)*(maintenance-totalMargin))/total;
      extension={entry,leverage:total*BPS/totalMargin,liquidation:estimatedLiquidation>0n?estimatedLiquidation:undefined};
    }
    const isLong=["open","increase"].includes(action)&&input.side==="long";
    if(action==="open"&&!["long","short"].includes(input.side))throw Error("Long 또는 Short를 선택하세요.");
    const buy=["open","increase"].includes(action)?isLong:!state.isLong;
    const limit=state.price*(BPS+(buy?1n:-1n)*BigInt(input.slippageBps))/BPS;
    const values=[state.scope.wallet,BigInt(profile.marketId),BigInt(index),size,margin,isLong,limit,state.positionId,
      BigInt(state.block.timestamp)+60n,state.nonce];
    message=Object.fromEntries(fields.map(({name},i)=>[name,typeof values[i]==="bigint"?values[i].toString():values[i]]));
  }else if(action==="funding"){
    if(!state.open)throw Error("열린 포지션이 없습니다.");
    args=[profile.marketId];
  }else if(["approve","deposit","withdraw"].includes(action)){
    margin=amount(input.amount);
    target=action==="approve"?profile.collateral.address:profile.vault.address;
    args=[action==="approve"?profile.vault.address:profile.collateral.address,margin];
    if(action==="deposit"&&(!state.supported||margin>state.balance||margin>state.allowance))throw Error("담보 지원 여부·잔액·승인량을 확인하세요.");
    if(action==="withdraw"&&margin>state.available)throw Error("가용 출금액 초과");
  }else throw Error("지원하지 않는 거래");
  return {input:{...input},state,action,message,args,target,fee,margin,size,extension};
}

export async function submitFutures(provider,profile,review,journal,ethers){
  const fresh=await reviewFutures(provider,profile,review.input,ethers);
  const {scope}=fresh.state;
  const stable=({state,message})=>[state.mode,state.price,state.entry,state.isLong,state.interest,state.nonce,state.positionId,state.size,state.margin,state.available,state.allowance,state.fee,
    state.funding,state.maxLeverage,message?.priceLimit].map(String).join(":");
  if(scope.key!==review.state.scope.key||stable(fresh)!==stable(review))throw Error("시장·지갑 상태가 변경됐습니다. 다시 검토하세요.");
  let data;
  const abi=contractAbi(ethers);
  if(review.message){
    if(BigInt(review.message.deadline)<=BigInt(fresh.state.block.timestamp))throw Error("서명 검토가 만료되었습니다.");
    const domain={name:"LQCPerpEngine",version:"1",chainId:scope.chainId,verifyingContract:fresh.target};
    const types={[typename]:fields};
    const typed=ethers.TypedDataEncoder.getPayload(domain,types,review.message);
    const signature=await rpc(provider,"eth_signTypedData_v4",[scope.wallet,JSON.stringify(typed)]);
    // The current app uses an EOA signer. Contract-wallet execution requires an independently reviewed adapter.
    if(!same(ethers.verifyTypedData(domain,types,review.message,signature),scope.wallet))throw Error("서명자 불일치");
    data=abi.encodeFunctionData(signedMethod,[review.message,signature]);
  }else data=abi.encodeFunctionData(review.action==="funding"?"settleFunding":review.action,review.args);
  const nonce=await rpc(provider,"eth_getTransactionCount",[scope.wallet,"pending"]);
  const tx={from:scope.wallet,to:fresh.target,data,nonce,value:"0x0"};
  const anchor=await recoveryAnchor(provider);
  await rpc(provider,"eth_call",[tx,pinned(anchor)]);
  // Do not persist reusable signatures in browser storage.
  const saved={...tx,data:undefined,dataHash:ethers.keccak256(data)};
  const key=[scope.key,review.action,review.size,review.margin,review.message?.positionId??"",review.message?.nonce??"",review.message?.isLong??""].join(":");
  return journal.submit({...scope,book:tx.to},{chainId:scope.chainId,requestId:ethers.id(key),nonce:BigInt(nonce),
    action:review.action,tx:saved,anchor},async()=>{
    if((await scopeFor(provider,profile,ethers)).key!==scope.key)throw Error("지갑 또는 체인이 변경되었습니다.");
    return rpc(provider,"eth_sendTransaction",[tx]);
  },row=>verifyFuturesReceipt(provider,profile,row,ethers));
}

export async function verifyFuturesReceipt(provider,profile,row,ethers,overrideHash){
  const scope=await scopeFor(provider,profile,ethers);
  if(row.chainId!==scope.chainId||!same(row.wallet,scope.wallet))throw Error("이전 지갑의 거래입니다.");
  if(row.rejected)return {status:"REJECTED"};
  const finalized=await blockAt(provider,"finalized");
  if(!ethers.isHexString(finalized?.hash,32))throw Error("확정 블록을 확인할 수 없습니다.");
  let hash=overrideHash||row.hash;
  if(!hash){
    const base=BigInt(row.anchor.number);
    if(!same((await blockAt(provider,row.anchor.number))?.hash,row.anchor.hash))throw Error("복구 시작 블록이 재구성되었습니다.");
    // The journal blocks submission while unresolved. Scan one bounded window for the original wallet nonce.
    let parent=row.anchor.hash;
    const max=base+32n;
    for(let height=base+1n;height<=max&&height<=BigInt(finalized.number);height++){
      const block=await rpc(provider,"eth_getBlockByNumber",[ethers.toQuantity(height),true]);
      if(!same(block?.parentHash,parent)||!Array.isArray(block.transactions)||block.transactions.length>2000)
        throw Error("거래 복구 범위가 불완전합니다.");
      parent=block.hash;
      const matches=block.transactions.filter(tx=>same(tx.from,scope.wallet)&&BigInt(tx.nonce)===BigInt(row.nonce));
      if(matches.length>1||matches.length&&hash)throw Error("거래 후보가 여러 개입니다.");
      if(matches.length)hash=matches[0].hash;
    }
    if(!hash)return {status:"UNKNOWN"};
  }
  if(!ethers.isHexString(hash,32))throw Error("거래 해시가 유효하지 않습니다.");
  const [tx,receipt]=await Promise.all([rpc(provider,"eth_getTransactionByHash",[hash]),rpc(provider,"eth_getTransactionReceipt",[hash])]);
  if(!receipt)return {status:"PENDING"};
  if(!tx||!same(tx.hash,hash)||!same(receipt.transactionHash,hash)||!same(tx.blockHash,receipt.blockHash)||
    !same(tx.from,scope.wallet)||BigInt(tx.nonce)!==BigInt(row.nonce)||
    tx.chainId!=null&&BigInt(tx.chainId)!==BigInt(scope.chainId))throw Error("거래 귀속 불일치");
  if(BigInt(receipt.blockNumber)>BigInt(finalized.number))return {status:"PENDING"};
  const block=await blockAt(provider,receipt.blockNumber);
  if(!same(block?.hash,receipt.blockHash)||!same(block.transactions?.[Number(BigInt(receipt.transactionIndex))],hash))
    throw Error("영수증 블록이 재구성되었습니다.");
  if(!same(tx.to,row.tx.to)||BigInt(tx.value)!==0n||ethers.keccak256(tx.input)!==row.tx.dataHash){
    if(same(tx.to,scope.wallet)&&tx.input==="0x"&&BigInt(tx.value)===0n)return {status:"CANCELLED",hash};
    throw Error("원래 검토한 calldata와 다른 거래입니다.");
  }
  if(receipt.status==="0x0")return {status:"FAILED",hash};
  if(receipt.status!=="0x1"||block.transactions.length!==1)throw Error("거래별 장부 변화를 입증할 수 없습니다.");
  const parent=await blockAt(provider,ethers.toQuantity(BigInt(block.number)-1n));
  if(!same(parent?.hash,block.parentHash))throw Error("거래 이전 블록 불일치");
  const [before,after]=await Promise.all([parent,block].map(b=>futuresState(provider,profile,ethers,b,scope)));
  const signed=actions.includes(row.action);
  const {engine,vault,collateral}=profile;
  const expectedTarget=row.action==="approve"?collateral.address:
    ["deposit","withdraw"].includes(row.action)?vault.address:engine.address;
  if(!same(tx.to,expectedTarget))throw Error("거래 대상 불일치");
  const decoded=contractAbi(ethers).parseTransaction({data:tx.input});
  const method=signed?signedMethod:row.action==="funding"?"settleFunding":row.action;
  if(decoded?.name!==method)throw Error("거래 함수 불일치");
  const request=signed?decoded.args[0]:undefined;
  const id=BigInt(profile.marketId);
  if(signed&&(!same(request.user,scope.wallet)||request.marketId!==id||request.nonce!==before.nonce||
    request.positionId!==before.positionId||Number(request.action)!==actions.indexOf(row.action)))throw Error("승인 요청 불일치");
  if(row.action==="funding"&&decoded.args[0]!==id)throw Error("시장 ID 불일치");
  if(!Array.isArray(receipt.logs))throw Error("이벤트 증거 없음");
  const parse=(address,declarations)=>{
    const abi=new ethers.Interface(declarations.map(x=>"event "+x));
    return receipt.logs.filter(log=>same(log.address,address)).map(log=>{
      if(log.removed||!same(log.blockHash,block.hash)||!same(log.transactionHash,hash)||
        BigInt(log.transactionIndex)!==BigInt(receipt.transactionIndex))throw Error("이벤트 귀속 불일치");
      return abi.parseLog(log);
    }).filter(Boolean);
  };
  const primary=parse(expectedTarget,[events[row.action]]);
  const positionEvent=signed||row.action==="funding";
  const eventIdentity=positionEvent?id:(row.action==="approve"?vault.address:collateral.address);
  if(primary.length!==1||!same(primary[0].args[0],scope.wallet)||
    (positionEvent?primary[0].args[1]!==eventIdentity:!same(primary[0].args[1],eventIdentity)))throw Error("거래 이벤트 불일치");
  let available=0n,locked=0n,cash=0n,funding=0n,realized=0n,fee=0n,insurance=0n,treasury=0n;
  for(const {name,args} of parse(vault.address,ledgerEvents)){
    if(!same(args[0],scope.wallet)||!same(args[1],collateral.address))throw Error("Vault 이벤트 계정 불일치");
    const value=args[2];
    if(name==="Deposit"){cash+=value;available+=value;}
    if(name==="Withdrawal"){cash-=value;available-=value;}
    if(name==="CollateralLocked"){locked+=value;available-=value;}
    if(name==="CollateralUnlocked"){locked-=value;available+=value;}
    if(name==="FundingSettled"){funding+=value;available+=value;}
    if(name==="PnLSettled"){realized+=value;if(value<0n)locked+=value;else available+=value;}
    if(name==="TradingFeeCollected"){fee+=value;available-=value;insurance+=args[3];treasury+=args[4];}
  }
  const transfers=parse(collateral.address,["Transfer(address indexed from,address indexed to,uint256 amount)"]);
  const amount=decoded.args.length>1?decoded.args[1]:undefined;
  if(row.action==="approve"&&(!same(decoded.args[0],vault.address)||amount!==after.allowance||primary[0].args[2]!==amount))
    throw Error("토큰 승인량 불일치");
  if(["deposit","withdraw"].includes(row.action)){
    const incoming=row.action==="deposit";
    if(!same(decoded.args[0],collateral.address)||primary[0].args[2]!==amount||cash!==(incoming?amount:-amount)||
      transfers.length!==1||!same(transfers[0].args[0],incoming?scope.wallet:vault.address)||
      !same(transfers[0].args[1],incoming?vault.address:scope.wallet)||transfers[0].args[2]!==amount)
      throw Error("실제 토큰 전송 불일치");
  }else if(cash!==0n||transfers.length)throw Error("예상하지 않은 토큰 이동");
  if(after.available-before.available!==available||after.locked-before.locked!==locked||
    after.cash-before.cash!==cash||after.balance-before.balance!==-cash||
    after.accounted-before.accounted!==available+locked||after.pool-before.pool!==-funding||
    after.insurance-before.insurance!==insurance||after.treasury-before.treasury!==treasury||
    after.nonce-before.nonce!==(signed?1n:0n))throw Error("Vault·Funding·nonce 장부 불일치");
  let expectedSize=before.size;
  if(row.action==="open")expectedSize=request.sizeUsd;
  if(row.action==="increase")expectedSize+=request.sizeUsd;
  if(row.action==="reduce")expectedSize-=request.sizeUsd;
  if(row.action==="close")expectedSize=0n;
  const e=primary[0].args;
  if(after.interest-before.interest!==expectedSize-before.size||after.size!==expectedSize||after.open!==(expectedSize>0n)||after.margin-before.margin!==locked||
    after.positionId-before.positionId!==(row.action==="open"?1n:0n)||
    row.action==="open"&&(e[2]!==request.isLong||e[3]!==after.margin||e[4]!==after.size||e[5]!==after.entry)||
    row.action==="increase"&&(request.isLong!==before.isLong||after.isLong!==before.isLong||e[2]!==request.sizeUsd||e[3]!==request.margin||after.margin-before.margin!==request.margin||e[4]<=0n||e[5]!==after.entry)||
    row.action==="reduce"&&(e[2]!==request.sizeUsd||e[4]!==after.size||e[5]!==after.margin)||
    ["addMargin","removeMargin"].includes(row.action)&&e[2]!==after.margin||
    row.action==="funding"&&e[2]!==funding)throw Error("포지션 정산 불일치");
  if((await scopeFor(provider,profile,ethers)).key!==scope.key||
    !same((await blockAt(provider,block.number))?.hash,block.hash)||
    !same((await blockAt(provider,finalized.number))?.hash,finalized.hash))throw Error("검증 중 체인 또는 지갑 변경");
  return {status:"CONFIRMED",hash,state:after,realized,funding,fee};
}
