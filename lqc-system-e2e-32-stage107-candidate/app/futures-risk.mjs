import {futuresState} from "./futures-service.mjs";
import {reader,pinned,blockAt} from "./lending-service.mjs";

const rpc=(provider,method,params)=>provider.request({method,params});
const same=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.toLowerCase()===b.toLowerCase();
const engineEvents=[
  "PositionLiquidated(address indexed account,uint256 indexed marketId,address indexed liquidator,uint256 price,int256 pnl)",
  "PositionPartiallyLiquidated(address indexed account,uint256 indexed marketId,address indexed liquidator,uint256 reducedSizeUsd,uint256 remainingSizeUsd,uint256 remainingMargin,uint256 price,int256 realizedPnl)",
  "AdlExecuted(address indexed account,uint256 indexed marketId,uint256 reducedSizeUsd,uint256 absorbedBadDebt,uint256 remainingSizeUsd,uint256 price)",
  "PositionDeficitRecorded(address indexed account,uint256 indexed marketId,uint256 deficit,uint256 insuranceCovered,uint256 residualBadDebt)"
];
const vaultEvents=[
  "CollateralUnlocked(address indexed account,address indexed token,uint256 amount)",
  "PnLSettled(address indexed account,address indexed token,int256 pnl)",
  "TradingFeeCollected(address indexed account,address indexed token,uint256 fee,uint256 insuranceAmount,uint256 treasuryAmount)",
  "FundingSettled(address indexed account,address indexed token,int256 payment,uint256 fundingPoolBalance)",
  "LiquidationFundingSettled(address indexed account,address indexed token,int256 payment,uint256 marginCredit,uint256 marginDebit,uint256 insuranceCovered,uint256 residualAdded,uint256 fundingPoolBalance)",
  "BadDebtCovered(address indexed token,uint256 requestedDeficit,uint256 maxInsuranceCoverage,uint256 insuranceCovered,uint256 residualAdded,uint256 insuranceReserveRemaining,uint256 totalResidualBadDebt)",
  "AdlBadDebtAbsorbed(address indexed token,uint256 amount,uint256 residualBadDebtRemaining)"
];

export async function futuresRisk(provider,profile,ethers,block,scope){
  const state=await futuresState(provider,profile,ethers,block,scope);
  const call=reader(provider,ethers,pinned(state.block));
  const {engine,vault,collateral,marketId:id}=profile;
  const token=collateral.address;
  const [debt,covered,backed,solvent,interest,adl,cap,partial,epoch]=await Promise.all([
    ...["residualBadDebt","totalInsuranceCovered"].map(g=>call(vault.address,g+"(address) view returns(uint256)",[token])),
    ...["isFullyBacked","isSolvent"].map(g=>call(vault.address,g+"(address) view returns(bool)",[token])),
    call(engine.address,"openInterestUsd(uint256) view returns(uint256)",[id]),
    call(engine.address,"isAdlEmergencyActive(uint256,address) view returns(bool)",[id,token]),
    ...["maxAdlReductionBps","liquidationReductionBps"].map(g=>call(engine.address,g+"(uint256) view returns(uint256)",[id])),
    call(profile.registry.address,"recoveryApprovalEpoch(uint256) view returns(uint256)",[id])
  ]);
  const maintenance=state.size*state.maintenanceBps/10000n;
  // Liquidation Funding charges at most position margin before testing equity.
  const adjusted=state.margin+(state.funding< -state.margin?-state.margin:(state.funding??0n));
  const equity=state.pnl===undefined?undefined:adjusted+state.pnl;
  if(!same((await blockAt(provider,state.block.number))?.hash,state.block.hash))throw Error("위험 조회 블록이 재구성되었습니다.");
  return {...state,debt,covered,backed,solvent,interest,adl,cap,partial,maintenance,equity,epoch,
    adlCandidate:adl&&state.open&&state.pnl!==undefined&&state.pnl>0n};
}

export async function verifyRiskExecution(provider,profile,hash,ethers){
  if(!ethers.isHexString(hash,32))throw Error("거래 해시를 확인하세요.");
  const current=await futuresRisk(provider,profile,ethers);
  const [tx,receipt,finalized]=await Promise.all([
    rpc(provider,"eth_getTransactionByHash",[hash]),rpc(provider,"eth_getTransactionReceipt",[hash]),blockAt(provider,"finalized")
  ]);
  if(!finalized?.hash)throw Error("확정 블록 조회 불가");
  if(!tx||!receipt||BigInt(receipt.blockNumber)>BigInt(finalized.number))return {status:"PENDING"};
  const block=await blockAt(provider,receipt.blockNumber);
  if(!same(tx.hash,hash)||!same(receipt.transactionHash,hash)||!same(block?.hash,receipt.blockHash)||
    !same(tx.blockHash,block.hash)||block.transactions?.length!==1||!same(block.transactions[0],hash)||
    BigInt(receipt.transactionIndex)!==0n||receipt.status!=="0x1"||
    !same(tx.to,profile.engine.address)||BigInt(tx.chainId)!==BigInt(profile.chainId)||BigInt(tx.value)!==0n)
    throw Error("확정 거래별 증거를 판별할 수 없습니다.");
  const abi=new ethers.Interface(["function liquidate(address account,uint256 marketId)","function executeAdl(address account,uint256 marketId,uint256 reduceSizeUsd)"]);
  const execution=abi.parseTransaction({data:tx.input});
  const account=current.scope.wallet, market=BigInt(profile.marketId), token=profile.collateral.address;
  if(!execution||!same(execution.args[0],account)||execution.args[1]!==market)throw Error("사용자·시장·calldata 불일치");
  const parent=await blockAt(provider,ethers.toQuantity(BigInt(block.number)-1n));
  if(!same(parent?.hash,block.parentHash))throw Error("거래 이전 블록 불일치");
  const [before,after]=await Promise.all([parent,block].map(b=>futuresRisk(provider,profile,ethers,b,current.scope)));
  const parse=(address,events)=>{
    const logAbi=new ethers.Interface(events.map(x=>"event "+x));
    if(!Array.isArray(receipt.logs))throw Error("이벤트 증거 없음");
    return receipt.logs.filter(log=>same(log.address,address)).map(log=>{
      if(log.removed||!same(log.blockHash,block.hash)||!same(log.transactionHash,hash)||BigInt(log.transactionIndex)!==0n)
        throw Error("이벤트 귀속 불일치");
      return logAbi.parseLog(log);
    }).filter(Boolean);
  };
  const history=parse(profile.engine.address,engineEvents);
  if(history.some(log=>!same(log.args[0],account)||log.args[1]!==market))throw Error("포지션 이벤트 귀속 불일치");
  const records=history.filter(log=>log.name!=="PositionDeficitRecorded");
  if(records.length!==1)throw Error("청산·ADL 이벤트 불일치");
  const {name,args}=records[0];
  const adl=name==="AdlExecuted",partial=name==="PositionPartiallyLiquidated";
  const size=adl?args[2]:partial?args[3]:before.size;
  const price=adl?args[5]:partial?args[6]:args[3];
  if((adl?execution.name!=="executeAdl"||execution.args[2]!==size:execution.name!=="liquidate"||!same(args[2],tx.from))||
    (adl&&args[4]!==after.size)||(partial&&(args[4]!==after.size||args[5]!==after.margin))||
    (!adl&&!partial&&after.open)||size<=0n||price<=0n||before.size-after.size!==size||before.interest-after.interest!==size)
    throw Error("실행 수량·가격·Open Interest 불일치");
  let available=0n,locked=0n,pool=0n,covered=0n,debt=0n,realized=0n,fee=0n,treasury=0n,insurance=0n,absorbed=0n;
  for(const {name:event,args:v} of parse(profile.vault.address,vaultEvents)){
    if(["BadDebtCovered","AdlBadDebtAbsorbed"].includes(event)){
      if(!same(v[0],token))throw Error("보험 자산 불일치");
      if(event==="BadDebtCovered"){
        if(v[1]!==v[3]+v[4])throw Error("손실 분배 불일치");
        covered+=v[3];debt+=v[4];
      }else{absorbed+=v[1];debt-=v[1];}
      continue;
    }
    if(!same(v[0],account)||!same(v[1],token))throw Error("Vault 이벤트 귀속 불일치");
    if(event==="CollateralUnlocked"){locked-=v[2];available+=v[2];}
    if(event==="PnLSettled"){realized+=v[2];if(v[2]<0n)locked+=v[2];else available+=v[2];}
    if(event==="TradingFeeCollected"){fee+=v[2];available-=v[2];insurance+=v[3];treasury+=v[4];}
    if(event==="FundingSettled"){available+=v[2];pool-=v[2];}
    if(event==="LiquidationFundingSettled"){
      locked+=v[3]-v[4];
      const debit=v[2]<0n?-v[2]-v[4]-v[5]-v[6]:0n;
      if(debit<0n)throw Error("Funding 손실 분배 불일치");
      available-=debit;pool+=v[4]+debit+v[5]-v[3];covered+=v[5];debt+=v[6];
    }
  }
  if(adl&&args[3]!==absorbed||after.available-before.available!==available||after.locked-before.locked!==locked||
    after.margin-before.margin!==locked||after.accounted-before.accounted!==available+locked||after.pool-before.pool!==pool||
    after.covered-before.covered!==covered||after.debt-before.debt!==debt||after.insurance-before.insurance!==insurance-covered||
    after.treasury-before.treasury!==treasury||after.cash!==before.cash||after.balance!==before.balance||
    after.nonce!==before.nonce||after.positionId!==before.positionId||after.epoch!==before.epoch||after.mode!==before.mode||
    receipt.logs.some(log=>same(log.address,token)&&log.topics?.[0]===ethers.id("Transfer(address,address,uint256)")))
    throw Error("청산·ADL 회계 불일치");
  const scope=await futuresState(provider,profile,ethers);
  if(scope.scope.key!==current.scope.key||!same((await blockAt(provider,finalized.number))?.hash,finalized.hash)||
    !same((await blockAt(provider,block.number))?.hash,block.hash))throw Error("검증 중 지갑 또는 체인 변경");
  return {status:"CONFIRMED",kind:adl?"ADL":partial?"PARTIAL":"FULL",size,price,margin:after.margin,
    realized,reportedPnl:adl?undefined:partial?args[7]:args[4],fee,covered,debt,absorbed,after};
}
