import {lendingScope} from "./lending-service.mjs";

const RAY=10n**27n;
const same=(a,b)=>typeof a==="string" && typeof b==="string" && a.toLowerCase()===b.toLowerCase();
const requireEvidence=(condition,message)=>{if(!condition) throw Error(message);};
const amount=(shares,index)=>shares*index/RAY;
const coreEvents=[
  "LiquiditySupplied(bytes32 indexed marketId,address indexed account,uint256 amount,uint256 shares)",
  "LiquidityWithdrawn(bytes32 indexed marketId,address indexed account,address indexed receiver,uint256 amount,uint256 shares)",
  "Borrowed(bytes32 indexed marketId,address indexed account,address indexed receiver,uint256 amount,uint256 shares)",
  "Repaid(bytes32 indexed marketId,address indexed payer,address indexed account,uint256 amount,uint256 shares)",
  "CollateralDeposited(bytes32 indexed marketId,address indexed account,uint256 amount)",
  "CollateralWithdrawn(bytes32 indexed marketId,address indexed account,address indexed receiver,uint256 amount)",
  "PositionLiquidated(bytes32 indexed marketId,address indexed account,address indexed liquidator,uint256 repaid,uint256 collateralSeized)",
  "BadDebtRecorded(bytes32 indexed marketId,address indexed account,uint256 debtShares)",
  "BadDebtCovered(bytes32 indexed marketId,address indexed account,uint8 indexed method,uint256 amount,uint256 debtShares)",
  "SupplierLossRealized(bytes32 indexed marketId,address indexed account,uint256 amount,uint256 cumulativeLoss)"
];
const indexEvents=[
  "MarketInitialized(bytes32 indexed marketId,uint256 timestamp)",
  "InterestAccrued(bytes32 indexed marketId,uint256 elapsed,uint256 borrowIndexRay,uint256 supplyIndexRay,uint256 utilizationRay)",
  "SupplyLossApplied(bytes32 indexed marketId,uint256 loss,uint256 supplyIndexRay)"
];

function bloomBits(value,ethers){
  const hash=ethers.getBytes(ethers.keccak256(value));
  return [0,2,4].reduce((bits,i)=>bits|(1n<<BigInt(((hash[i]<<8)|hash[i+1])&2047)),0n);
}
function ownEvents(ethers,profile,scope) {
  const owner=ethers.zeroPadValue(scope.wallet,32);
  const create=decls=>new ethers.Interface(decls.map(event=>"event "+event));
  const core=create(coreEvents), index=create(indexEvents);
  const repay=core.getEvent("Repaid").topicHash;
  const coreTopics=core.fragments.map(f=>f.topicHash).filter(topic=>topic!==repay);
  const indexTopics=index.fragments.map(f=>f.topicHash);
  return [
    {address:profile.core,abi:core,topics:[coreTopics,profile.marketId,owner]},
    {address:profile.core,abi:core,topics:[[repay],profile.marketId,null,owner]},
    {address:profile.index,abi:index,topics:[indexTopics,profile.marketId]}
  ];
}
function hasTopics(log,filter){
  return same(log.address,filter.address) && filter.topics.every((topic,i)=>
    topic===null || (Array.isArray(topic)?topic:[topic]).some(value=>same(value,log.topics[i])));
}

function reduce(ledger,event,log,block){
  const x=event.args, ray=ledger.borrowIndex;
  const debtBefore=amount(ledger.debtShares,ray), supplyBefore=amount(ledger.supplyShares,ledger.supplyIndex);
  let debtCash=null,supplyCash=null;
  const burn=(paid,known=0n)=>{
    requireEvidence(ray>=RAY,"Missing or invalid borrow index");
    const shares=known || (paid*RAY+ray-1n)/ray;
    requireEvidence(shares>0n && amount(shares,ray)===paid,"Debt burn precision mismatch");
    ledger.debtShares-=shares;
    return shares;
  };
  switch(event.name) {
    case "MarketInitialized":
      requireEvidence(ray===0n && x.timestamp===BigInt(block.timestamp),"Unexpected index initialization");
      ledger.borrowIndex=RAY; ledger.supplyIndex=RAY; ledger.lastAccrued=x.timestamp;
      break;
    case "InterestAccrued":
      requireEvidence(ray>=RAY && x.borrowIndexRay>=ray && x.supplyIndexRay>=ledger.supplyIndex &&
        BigInt(block.timestamp)===ledger.lastAccrued+x.elapsed,"Interest index continuity mismatch");
      ledger.borrowInterest+=amount(ledger.debtShares,x.borrowIndexRay)-amount(ledger.debtShares,ray);
      ledger.supplyInterest+=amount(ledger.supplyShares,x.supplyIndexRay)-amount(ledger.supplyShares,ledger.supplyIndex);
      ledger.borrowIndex=x.borrowIndexRay; ledger.supplyIndex=x.supplyIndexRay; ledger.lastAccrued=BigInt(block.timestamp);
      break;
    case "SupplyLossApplied":
      requireEvidence(x.supplyIndexRay>0n && x.supplyIndexRay<ledger.supplyIndex,"Invalid supply loss index");
      ledger.supplyLoss+=amount(ledger.supplyShares,ledger.supplyIndex)-amount(ledger.supplyShares,x.supplyIndexRay);
      ledger.supplyIndex=x.supplyIndexRay;
      break;
    case "LiquiditySupplied":
      supplyCash=x.amount; ledger.supplied+=x.amount; ledger.supplyShares+=x.shares; ledger.cycleDeposit+=x.amount;
      break;
    case "LiquidityWithdrawn":
      supplyCash=-x.amount; ledger.withdrawn+=x.amount; ledger.supplyShares-=x.shares; ledger.cycleWithdrawal+=x.amount;
      if (!ledger.supplyShares) {
        ledger.closedSupplyCash+=ledger.cycleWithdrawal-ledger.cycleDeposit;
        ledger.cycleDeposit=0n; ledger.cycleWithdrawal=0n;
      }
      break;
    case "Borrowed":
      debtCash=x.amount; ledger.borrowed+=x.amount; ledger.debtShares+=x.shares;
      break;
    case "Repaid": {
      debtCash=-x.amount; ledger.repaid+=x.amount;
      const shares=burn(x.amount,x.shares);
      ledger.badShares-=shares<ledger.badShares?shares:ledger.badShares;
      break;
    }
    case "CollateralDeposited": ledger.collateral+=x.amount; break;
    case "CollateralWithdrawn": ledger.collateral-=x.amount; break;
    case "BadDebtRecorded": ledger.badShares=x.debtShares; break;
    case "PositionLiquidated":
      debtCash=-x.repaid; ledger.liquidationRepaid+=x.repaid; ledger.collateral-=x.collateralSeized;
      burn(x.repaid);
      ledger.liquidations.push({hash:log.transactionHash,repaid:x.repaid,seized:x.collateralSeized});
      break;
    case "BadDebtCovered": {
      const bucket={1:"reserveCovered",2:"recapitalized",3:"writtenOff"}[String(x.method)];
      requireEvidence(bucket,"Unknown bad debt settlement method");
      debtCash=-x.amount; ledger[bucket]+=x.amount;
      ledger.badShares-=burn(x.amount,x.debtShares);
      break;
    }
    case "SupplierLossRealized": ledger.marketLossAttributed+=x.amount; break;
  }
  if (debtCash!==null) ledger.debtRounding+=amount(ledger.debtShares,ray)-debtBefore-debtCash;
  if (supplyCash!==null) ledger.supplyRounding+=amount(ledger.supplyShares,ledger.supplyIndex)-supplyBefore-supplyCash;
  requireEvidence(ledger.supplyShares>=0n && ledger.debtShares>=0n && ledger.badShares>=0n &&
    ledger.collateral>=0n,"Negative reconstructed account balance");
}

// In-memory checkpoints are issued only after block continuity, receipts and state all agree.
// Reloading starts a new scan. No browser-stored counter is accepted as verified evidence.
export function createLendingLedger(provider,profile,ethers,witness) {
  const checkpoints=new Map();
  const rpc=async(method,params)=>{
    const result=await provider.request({method,params});
    if (witness) {
      const other=await witness.request({method,params});
      const normalized=(value)=>JSON.stringify(value,(_key,field)=>
        field && typeof field==="object" && !Array.isArray(field)?
          Object.fromEntries(Object.keys(field).sort().map(key=>[key,field[key]])):field);
      requireEvidence(normalized(result)===normalized(other),"Lending RPC responses disagree");
    }
    return result;
  };
  const header=(height)=>rpc("eth_getBlockByNumber",[ethers.toQuantity(height),false]);
  async function reconcile(scope,ledger,block) {
    const at={blockHash:block.hash,requireCanonical:true};
    const call=async (target,signature,args)=>{
      const abi=new ethers.Interface([`function ${signature}`]);
      return abi.decodeFunctionResult(abi.fragments[0],await rpc("eth_call",
        [{to:target,data:abi.encodeFunctionData(abi.fragments[0],args)},at]));
    };
    const args=[profile.marketId,scope.wallet];
    const [borrowIndex,supplyIndex,last]=await call(profile.index,"indexStates(bytes32) view returns(uint128,uint128,uint64)",[profile.marketId]);
    const getters={debtShares:"debtSharesOf",supplyShares:"liquiditySharesOf",badShares:"badDebtSharesOf",collateral:"collateralOf"};
    const [debt,claim,badDebt]=await Promise.all([
      "debtOf","liquidityOf","badDebtOf"
    ].map(async name=>(await call(profile.core,`${name}(bytes32,address) view returns(uint256)`,args))[0]));
    for (const [field,name] of Object.entries(getters)) {
      const [actual]=await call(profile.core,`${name}(bytes32,address) view returns(uint256)`,args);
      requireEvidence(actual===ledger[field],"Lending shares or collateral disagree with chain");
    }
    requireEvidence(borrowIndex===ledger.borrowIndex && supplyIndex===ledger.supplyIndex &&
      last===ledger.lastAccrued && ledger.badShares<=ledger.debtShares,"Lending index or bad debt mismatch");
    const [,totalSupplyShares,totalDebtShares]=await call(profile.core,"marketStates(bytes32) view returns(uint128,uint128,uint128)",[profile.marketId]);
    const totalBorrow=amount(totalDebtShares,borrowIndex), totalSupply=amount(totalSupplyShares,supplyIndex);
    const [nextBorrow,nextSupply]=await call(profile.index,"preview(bytes32,uint256,uint256) view returns(uint256,uint256)",
      [profile.marketId,totalBorrow,totalBorrow>totalSupply?totalBorrow:totalSupply]);
    requireEvidence(debt===amount(ledger.debtShares,nextBorrow) && claim===amount(ledger.supplyShares,nextSupply) &&
      badDebt===amount(ledger.badShares,nextBorrow),"Lending projected balances disagree with index");
    requireEvidence(amount(ledger.debtShares,borrowIndex)===ledger.borrowed+ledger.borrowInterest-ledger.repaid-
      ledger.liquidationRepaid-ledger.reserveCovered-ledger.recapitalized-ledger.writtenOff+ledger.debtRounding &&
      amount(ledger.supplyShares,supplyIndex)===ledger.supplied-ledger.withdrawn+ledger.supplyInterest-
      ledger.supplyLoss+ledger.supplyRounding,"Account cash flows do not reconcile with indexed shares");
    return {debt,claim,badDebt,borrowInterest:ledger.borrowInterest+debt-amount(ledger.debtShares,borrowIndex),
      supplyInterest:ledger.supplyInterest+claim-amount(ledger.supplyShares,supplyIndex)};
  }

  async function page(scope,filters,ledger,previous,end){
    const from=BigInt(previous.number)+1n;
    const hashes=filters.map(filter=>({required:[filter.address,...filter.topics.filter(topic=>typeof topic==="string")]
      .map(value=>bloomBits(value,ethers)), either:filter.topics[0].map(topic=>bloomBits(topic,ethers))}));
    const options={fromBlock:ethers.toQuantity(from),toBlock:ethers.toQuantity(end)};
    const indexed=await Promise.all(filters.map(({address,topics})=>rpc("eth_getLogs",[{...options,address,topics}])));
    const key=log=>`${log.transactionHash}:${log.logIndex}`;
    const listed=new Map();
    for (const log of indexed.flat()) {
      requireEvidence(!log.removed && !listed.has(key(log)) && BigInt(log.blockNumber)>=from &&
        BigInt(log.blockNumber)<=end && filters.some(filter=>hasTopics(log,filter)),"Invalid or duplicate indexed lending event");
      listed.set(key(log),log);
    }
    let prior=previous, receiptsUsed=0;
    for (let n=from;n<=end;n++) {
      const block=await header(n);
      requireEvidence(block?.number===ethers.toQuantity(n) && same(block.parentHash,prior.hash) &&
        ethers.isHexString(block.logsBloom,256),"Lending block continuity unavailable");
      prior=block;
      const bloom=BigInt(block.logsBloom);
      if (!hashes.some(({required,either})=>required.every(bits=>(bloom&bits)===bits) &&
        either.some(bits=>(bloom&bits)===bits))) continue;
      requireEvidence(Array.isArray(block.transactions) && (receiptsUsed+=block.transactions.length)<=128,"Lending receipt budget exceeded");
      const callbacks=block.transactions.map(hash=>rpc("eth_getTransactionReceipt",[hash]));
      const receipts=await Promise.all(callbacks);
      let computed=0n, logIndex=0n;
      for (const [idx,receipt] of receipts.entries()) {
        requireEvidence(same(receipt?.transactionHash,block.transactions[idx]) && same(receipt.blockHash,block.hash) &&
          BigInt(receipt.transactionIndex)===BigInt(idx) && ["0x0","0x1"].includes(receipt.status),
        "Lending receipt does not belong to block");
        let receiptBloom=0n;
        for (const log of receipt.logs) {
          requireEvidence(!log.removed && receipt.status==="0x1" && same(log.blockHash,block.hash) &&
            same(log.transactionHash,receipt.transactionHash) && BigInt(log.logIndex)===logIndex++,
          "Lending receipt log ordering mismatch");
          receiptBloom|=bloomBits(log.address,ethers);
          for (const topic of log.topics) receiptBloom|=bloomBits(topic,ethers);
          const filter=filters.find(value=>hasTopics(log,value));
          if (!filter) continue;
          const point=listed.get(key(log));
          requireEvidence(point && same(point.blockHash,log.blockHash) && point.data===log.data &&
            JSON.stringify(point.topics)===JSON.stringify(log.topics),"Indexed lending event missing or disagrees with receipt");
          listed.delete(key(log));
          reduce(ledger,filter.abi.parseLog(log),log,block);
        }
        requireEvidence(ethers.isHexString(receipt.logsBloom,256) && BigInt(receipt.logsBloom)===receiptBloom,"Receipt bloom mismatch");
        computed|=receiptBloom;
      }
      requireEvidence(computed===bloom,"Block receipt bloom mismatch");
    }
    requireEvidence(listed.size===0,"Lending event has no receipt");
    return prior;
  }

  return async ({pageSize=64}={})=>{
    requireEvidence(Number.isInteger(pageSize) && pageSize>0 && pageSize<=128,"Invalid lending page size");
    const scope=await lendingScope(provider,profile,ethers);
    requireEvidence(BigInt(await rpc("eth_chainId",[]))===BigInt(scope.chainId),"Lending RPC chain mismatch");
    const head=await rpc("eth_getBlockByNumber",["finalized",false]);
    requireEvidence(ethers.isHexString(head?.hash,32) && Number.isSafeInteger(profile.deploymentBlock) &&
      profile.deploymentBlock>0 && ethers.isHexString(profile.deploymentTx,32),"Missing finalized Lending deployment");
    const start=BigInt(profile.deploymentBlock), limit=BigInt(head.number);
    requireEvidence(limit>=start,"Lending deployment is not finalized");
    const old=checkpoints.get(scope.key);
    let checkpoint=old?.block;
    if (checkpoint) {
      if (limit<BigInt(checkpoint.number) || !same((await header(BigInt(checkpoint.number)))?.hash,checkpoint.hash)) {
        checkpoints.delete(scope.key);
        throw Error("Lending checkpoint reorganized; restart required");
      }
    } else {
      const [deployment,block,parent]=await Promise.all([rpc("eth_getTransactionReceipt",[profile.deploymentTx]),header(start),header(start-1n)]);
      requireEvidence(deployment?.status==="0x1" && same(deployment.contractAddress,profile.core) &&
        same(deployment.transactionHash,profile.deploymentTx) && same(deployment.blockHash,block?.hash) &&
        same(block.parentHash,parent?.hash) && deployment.blockNumber===ethers.toQuantity(start) &&
        same(block.transactions?.[Number(BigInt(deployment.transactionIndex))],profile.deploymentTx),"Lending deployment proof mismatch");
      checkpoint=parent;
    }
    const ledger=old?structuredClone(old.ledger):Object.fromEntries(
      "supplied withdrawn borrowed repaid liquidationRepaid reserveCovered recapitalized writtenOff supplyInterest borrowInterest supplyLoss marketLossAttributed closedSupplyCash cycleDeposit cycleWithdrawal debtRounding supplyRounding debtShares supplyShares badShares collateral borrowIndex supplyIndex lastAccrued".split(" ").map(key=>[key,0n]));
    if (!old) ledger.liquidations=[];
    const upper=BigInt(checkpoint.number)+BigInt(pageSize);
    const end=upper<limit?upper:limit;
    const block=end>BigInt(checkpoint.number)?await page(scope,ownEvents(ethers,profile,scope),ledger,checkpoint,end):checkpoint;
    for (const role of ["core","index"]) {
      const code=await rpc("eth_getCode",[profile[role],{blockHash:block.hash,requireCanonical:true}]);
      requireEvidence(code!=="0x" && ethers.keccak256(code)===profile.hashes[role],"Lending ledger runtime mismatch");
    }
    // Initialization can follow Core deployment. Verify the zero account until initialization.
    let totals;
    if (ledger.borrowIndex!==0n) totals=await reconcile(scope,ledger,block);
    else requireEvidence(end<limit,"Lending market initialization not observed");
    requireEvidence(same((await header(end))?.hash,block.hash) && same((await header(limit))?.hash,head.hash) &&
      (await lendingScope(provider,profile,ethers)).key===scope.key,"Lending finality or wallet changed");
    checkpoints.set(scope.key,{block,ledger});
    return {status:end===limit?"VERIFIED":"SCANNING",last:end,target:limit,blockHash:block.hash,
      ledger:structuredClone(ledger),totals};
  };
}
