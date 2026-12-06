const RAY = 10n ** 27n;
const YEAR = 31_536_000n;
const min = (...xs) => xs.reduce((a,b)=>a<b?a:b);
const max = (a,b) => a>b?a:b;
const ceil = (a,b) => (a+b-1n)/b;
const same = (a,b) => typeof a==="string" && typeof b==="string" && a.toLowerCase()===b.toLowerCase();
const marketTuple = "tuple(address collateralAsset,address debtAsset,uint8 collateralDecimals,uint8 debtDecimals,uint16 maxLtvBps,uint16 liquidationThresholdBps,uint16 liquidationBonusBps,uint128 supplyCap,uint128 borrowCap,uint128 minBorrow,bool enabled)";
const riskTuple = "tuple(uint256 collateralValue,uint256 debtValue,uint256 maxDebtValue,uint256 liquidationDebtValue,uint256 healthFactor,bool borrowAllowed,bool liquidatable)";
const getters = ["collateralOf","debtOf","liquidityOf","debtSharesOf","liquiditySharesOf","badDebtSharesOf"];
const actions = {
  supply: {method:"supplyLiquidity",event:"LiquiditySupplied(bytes32 indexed marketId,address indexed account,uint256 amount,uint256 shares)",asset:"debt",supply:1n,cash:1n},
  withdraw: {method:"withdrawLiquidity",event:"LiquidityWithdrawn(bytes32 indexed marketId,address indexed account,address indexed receiver,uint256 amount,uint256 shares)",asset:"debt",supply:-1n,cash:-1n,receiver:true},
  deposit: {method:"depositCollateral",event:"CollateralDeposited(bytes32 indexed marketId,address indexed account,uint256 amount)",asset:"collateral",collateral:1n},
  release: {method:"withdrawCollateral",event:"CollateralWithdrawn(bytes32 indexed marketId,address indexed account,address indexed receiver,uint256 amount)",asset:"collateral",collateral:-1n,receiver:true},
  borrow: {method:"borrow",event:"Borrowed(bytes32 indexed marketId,address indexed account,address indexed receiver,uint256 amount,uint256 shares)",asset:"debt",debt:1n,cash:-1n,receiver:true},
  repay: {method:"repay",event:"Repaid(bytes32 indexed marketId,address indexed payer,address indexed account,uint256 amount,uint256 shares)",asset:"debt",debt:-1n,cash:1n,receiver:true}
};

export async function lendingScope(provider, profile, ethers) {
  const [chain, accounts] = await Promise.all(["eth_chainId","eth_accounts"].map(method=>provider.request({method})));
  if (profile?.status!=="READY" || BigInt(chain)!==BigInt(profile.chainId) || !accounts?.[0])
    throw Error("Connect the reviewed deployment chain and wallet");
  const wallet = ethers.getAddress(accounts[0]);
  const book = ethers.getAddress(profile.core);
  if (!ethers.isHexString(profile.marketId,32) || !ethers.isHexString(profile.hashes?.core,32)) throw Error("Lending profile incomplete");
  return {wallet,book,chainId:profile.chainId,
    key:["lqc.lending.v1",profile.chainId,wallet,book,profile.marketId,profile.hashes.core].join(":")};
}

export function reader(provider, ethers, at) {
  return async (to, declaration, args=[]) => {
    const abi = new ethers.Interface([`function ${declaration}`]);
    const fragment = abi.fragments[0];
    const result = await provider.request({method:"eth_call",params:[{to,data:abi.encodeFunctionData(fragment,args)},at]});
    const decoded = abi.decodeFunctionResult(fragment,result);
    return decoded.length===1?decoded[0]:decoded;
  };
}
export const pinned = block => ({blockHash:block.hash,requireCanonical:true});
export const blockAt = (provider, number) => provider.request({method:"eth_getBlockByNumber",params:[number,false]});

export async function readLendingPosition(provider, profile, ethers) {
  const scope = await lendingScope(provider,profile,ethers);
  const block = await blockAt(provider,"latest");
  if (!ethers.isHexString(block?.hash,32)) throw Error("Lending block unavailable");
  const call = reader(provider,ethers,pinned(block));
  const {core,registry,index,rate,oracle,marketId:id} = profile;
  for (const name of ["core","registry","index","rate","oracle","liquidation"]) {
    const code = await provider.request({method:"eth_getCode",params:[profile[name],pinned(block)]});
    if (code==="0x" || ethers.keccak256(code)!==profile.hashes[name]) throw Error(`Deployment runtime mismatch: ${name}`);
  }
  const connections = [[core,"registry",registry],[core,"interestIndex",index],[core,"liquidationEngine",profile.liquidation],
    [registry,"oracle",oracle],[index,"rateModel",rate],[index,"core",core]];
  await Promise.all(connections.map(async ([contract,getter,expected])=>{
    if (!same(await call(contract,`${getter}() view returns(address)`),expected)) throw Error(`Lending binding mismatch: ${getter}`);
  }));
  const market = await call(registry,`getMarket(bytes32) view returns(${marketTuple})`,[id]);
  if (!same(market.collateralAsset,profile.collateral) || !same(market.debtAsset,profile.debt) ||
      market.collateralDecimals!==await call(profile.collateral,"decimals() view returns(uint8)") ||
      market.debtDecimals!==await call(profile.debt,"decimals() view returns(uint8)"))
    throw Error("Unsupported market tokens or precision");
  for (const name of ["collateral","debt"]) {
    const code = await provider.request({method:"eth_getCode",params:[profile[name],pinned(block)]});
    if (code==="0x" || ethers.keccak256(code)!==profile.hashes[name]) throw Error("Token runtime mismatch");
  }
  const account=[id,scope.wallet];
  const [collateral,debt,claim,debtShares,supplyShares,badShares,state,indexes,cash,collateralBalance,debtBalance,collateralAllowance,debtAllowance,reserves,badDebtShares] =
    await Promise.all([
      ...getters.map(g=>call(core,`${g}(bytes32,address) view returns(uint256)`,account)),
      call(core,"marketStates(bytes32) view returns(uint128,uint128,uint128)",[id]),
      call(index,"indexStates(bytes32) view returns(uint128,uint128,uint64)",[id]),
      call(core,"availableLiquidity(bytes32) view returns(uint256)",[id]),
      ...[profile.collateral,profile.debt].map(t=>call(t,"balanceOf(address) view returns(uint256)",[scope.wallet])),
      ...[profile.collateral,profile.debt].map(t=>call(t,"allowance(address,address) view returns(uint256)",[scope.wallet,core])),
      call(core,"accruedReserves(bytes32) view returns(uint256)",[id]),
      call(core,"totalBadDebtShares(bytes32) view returns(uint256)",[id])
    ]);
  const [lastBorrowIndex,lastSupplyIndex] = indexes;
  const oldDebt=state[2]*lastBorrowIndex/RAY, oldSupply=state[1]*lastSupplyIndex/RAY;
  const rateDenominator=max(oldDebt,oldSupply);
  const [[borrowIndex],rates] = await Promise.all([
    call(index,"preview(bytes32,uint256,uint256) view returns(uint256,uint256)",[id,oldDebt,rateDenominator]),
    call(rate,"rates(bytes32,uint256,uint256) view returns(uint256,uint256,uint256)",[id,oldDebt,rateDenominator])
  ]);
  const riskFor=(collateralValue,debtValue)=>call(registry,`accountRisk(bytes32,uint256,uint256) view returns(${riskTuple})`,[id,collateralValue,debtValue]);
  let risk=null, borrowable=0n;
  try {
    risk=await riskFor(collateral,debt);
    const prices=await call(oracle,"getPrices(address) view returns(uint256,uint256)",[market.debtAsset]);
    if (market.enabled && !badShares && prices[1]>0n) {
      const debtBudget=risk.maxDebtValue*10n**market.debtDecimals/prices[1];
      const total=state[2]*borrowIndex/RAY;
      // Invert the Core's floor/ceil conversions for both limit checks.
      const sharesFor=limit=>((limit+1n)*RAY-1n)/borrowIndex;
      const shareRoom=min(max(0n,sharesFor(debtBudget)-debtShares),max(0n,sharesFor(market.borrowCap)-state[2]),
        (1n<<128n)-1n-state[2]);
      borrowable=min(cash,shareRoom*borrowIndex/RAY);
      if (total>=market.borrowCap || (debtShares+ceil(borrowable*RAY,borrowIndex))*borrowIndex/RAY<market.minBorrow) borrowable=0n;
    }
  } catch { risk=null; borrowable=0n; }
  if ((await blockAt(provider,block.number))?.hash!==block.hash || (await lendingScope(provider,profile,ethers)).key!==scope.key)
    throw Error("Lending snapshot changed");
  return {scope,block,market,collateral,debt,claim,debtShares,supplyShares,borrowIndex,cash,borrowable,risk,riskFor,
    borrowRate:rates[0],supplyRate:rates[1],utilization:rates[2],unbookedInterest:debt-debtShares*lastBorrowIndex/RAY,
    collateralBalance,debtBalance,collateralAllowance,debtAllowance,reserves,badDebtShares,withdrawable:min(claim,cash)};
}

export async function reviewLendingAction(provider,profile,action,raw,ethers) {
  const state = await readLendingPosition(provider,profile,ethers);
  const {scope,market,collateral,debt,debtShares,borrowIndex,borrowRate}=state;
  const approval = action==="approveCollateral" || action==="approveDebt";
  const kind = action==="repayAll"?"repay":action==="withdrawAll"?"withdraw":action;
  const spec = actions[kind];
  if (!approval && !spec) throw Error("Unsupported lending action");
  const asset = approval?(action==="approveCollateral"?"collateral":"debt"):spec.asset;
  if (!/^\d+(\.\d+)?$/.test(raw)) throw Error("Enter a positive amount or maximum repayment");
  const amount=ethers.parseUnits(raw,Number(market[asset+"Decimals"]));
  if (amount<=0n) throw Error("Amount must be positive");
  if ((action==="borrow" || (action==="release" && debt!==0n)) && !state.risk) throw Error("Oracle unavailable for risk increase");
  if (action==="borrow" && amount>state.borrowable) throw Error("Amount exceeds available borrowing");
  if (action==="release" && amount>collateral) throw Error("Amount exceeds your collateral");
  if (action==="withdrawAll" && amount!==state.claim) throw Error("Supply claim changed; review the current full amount");
  if (kind==="withdraw" && amount>state.withdrawable) throw Error("Amount exceeds your liquid supply");
  if (["repay","repayAll"].includes(action) && (!debt || (action==="repayAll" ? amount<debt : amount>=debt)))
    throw Error("Repayment cap does not match partial or full repayment");
  let afterDebt=debt, afterCollateral=collateral;
  if (spec?.debt===1n) afterDebt=(debtShares+ceil(amount*RAY,borrowIndex))*borrowIndex/RAY;
  let predictedTransfer=amount;
  if (spec?.debt===-1n) {
    const burned=amount>=debt?debtShares:amount*RAY/borrowIndex;
    afterDebt=(debtShares-burned)*borrowIndex/RAY;
    predictedTransfer=burned*borrowIndex/RAY;
  }
  if (spec?.collateral) afterCollateral+=amount*spec.collateral;
  const afterRisk=state.risk?await state.riskFor(afterCollateral,afterDebt):null;
  if ((action==="borrow" || (action==="release" && afterDebt>0n)) && !afterRisk?.borrowAllowed)
    throw Error("Projected collateral is insufficient");
  if (["deposit","supply","repay","repayAll"].includes(action) &&
      (state[asset+"Balance"]<predictedTransfer || state[asset+"Allowance"]<predictedTransfer))
    throw Error("Token balance or approval is insufficient");
  const abi=approval?new ethers.Interface(["function approve(address,uint256) returns(bool)"]):
    new ethers.Interface([`function ${spec.method}(bytes32,uint256${spec.receiver?",address":""})`]);
  const args=approval?[profile.core,amount]:[profile.marketId,amount,...(spec.receiver?[scope.wallet]:[])];
  const tx={from:scope.wallet,to:approval?profile[asset]:profile.core,
    data:abi.encodeFunctionData(approval?"approve":spec.method,args),value:"0x0"};
  const simulated=await provider.request({method:"eth_call",params:[tx,"latest"]});
  if (approval && !abi.decodeFunctionResult("approve",simulated)[0]) throw Error("Token approval simulation failed");
  const [gas,gasPrice]=await Promise.all([
    provider.request({method:"eth_estimateGas",params:[tx]}),provider.request({method:"eth_gasPrice",params:[]})
  ]);
  if ((await blockAt(provider,state.block.number))?.hash!==state.block.hash) throw Error("Review block changed");
  const intentId=ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address","address","bytes"],[tx.from,tx.to,tx.data]));
  return {state,tx,action,kind,asset,amount,predictedTransfer,afterDebt,afterCollateral,afterRisk,
    sevenDayInterest:afterDebt*borrowRate*604800n/RAY,aprBps:borrowRate*YEAR*10000n/RAY,
    supplyAprBps:state.supplyRate*YEAR*10000n/RAY,networkFee:BigInt(gas)*BigInt(gasPrice),requestId:intentId,gasLimit:BigInt(gas)*5n/4n+60_000n};
}

export async function submitLendingAction(provider,profile,review,journal,ethers) {
  const current = await reviewLendingAction(provider,profile,review.action,
    ethers.formatUnits(review.amount,review.state.market[review.asset+"Decimals"]),ethers);
  const scope = current.state.scope;
  if (scope.key!==review.state.scope.key || current.requestId!==review.requestId ||
      (review.afterRisk && ["borrow","release"].includes(review.action) &&
        (!current.afterRisk || current.afterRisk.healthFactor<review.afterRisk.healthFactor)))
    throw Error("Wallet, action or projected health changed; review again");
  const nonce = await provider.request({method:"eth_getTransactionCount",params:[scope.wallet,"pending"]});
  const tx = {...current.tx,nonce,gas:ethers.toQuantity(current.gasLimit)};
  const draft = {tx,chainId:scope.chainId,nonce:String(BigInt(nonce)),requestId:current.requestId,action:review.action};
  // Approval transactions target the reviewed token while sharing the market's wallet lock.
  const targetScope = {...scope,book:current.tx.to};
  return journal.submit(targetScope,draft,async ()=>{
    if ((await lendingScope(provider,profile,ethers)).key!==scope.key ||
        await provider.request({method:"eth_getTransactionCount",params:[scope.wallet,"pending"]})!==nonce)
      throw Error("Wallet or transaction nonce changed");
    const hash=await provider.request({method:"eth_sendTransaction",params:[tx]});
    if (!ethers.isHexString(hash,32)) throw Error("Wallet response missing transaction hash");
    return hash;
  }, previous=>verifyLendingReceipt(provider,profile,previous,ethers));
}

export async function verifyLendingReceipt(provider,profile,row,ethers,overrideHash) {
  const scope=await lendingScope(provider,profile,ethers);
  if (!same(row.wallet??row.tx?.from,scope.wallet) || row.chainId!==scope.chainId) throw Error("Transaction belongs to another wallet");
  const hash=overrideHash || row.hash;
  if (!hash) return {status:row.rejected?"REJECTED":"UNKNOWN"};
  if (!ethers.isHexString(hash,32)) throw Error("Invalid transaction hash");
  const rpc=(method,params)=>provider.request({method,params});
  const receipt=await rpc("eth_getTransactionReceipt",[hash]);
  if (!receipt) return {status:"PENDING"};
  const [head,at,tx]=await Promise.all([blockAt(provider,"finalized"),blockAt(provider,receipt.blockNumber),
    rpc("eth_getTransactionByHash",[hash])]);
  if (!head?.hash || !at?.hash) throw Error("Finality evidence unavailable");
  if (BigInt(head.number)<BigInt(at.number)) return {status:"PENDING"};
  if (!same(receipt.transactionHash,hash) || !same(at.hash,receipt.blockHash) || !same(tx?.blockHash,at.hash) ||
      !same(tx.hash,hash) || !same(at.transactions?.[Number(BigInt(receipt.transactionIndex))],hash) ||
      !same(tx.from,scope.wallet) || !same(tx.to,row.tx.to) || !same(tx.input,row.tx.data) ||
      BigInt(tx.value)!==0n || BigInt(tx.nonce)!==BigInt(row.nonce)) throw Error("Transaction evidence does not match review");
  const ensureCanonical = async () => {
    if ((await blockAt(provider,at.number))?.hash!==at.hash ||
        (await blockAt(provider,head.number))?.hash!==head.hash ||
        (await lendingScope(provider,profile,ethers)).key!==scope.key) throw Error("Finalized transaction context changed");
  };
  if (receipt.status==="0x0") { await ensureCanonical(); return {status:"FAILED",hash}; }
  if (receipt.status!=="0x1") throw Error("Unknown receipt status");
  const prior=await blockAt(provider,ethers.toQuantity(BigInt(at.number)-1n));
  if (!same(prior?.hash,at.parentHash)) throw Error("Missing parent accounting state");
  const before=reader(provider,ethers,pinned(prior)), after=reader(provider,ethers,pinned(at));
  const find=(target,declaration)=>{
    const abi=new ethers.Interface([`event ${declaration}`]);
    const fragment=abi.fragments[0];
    return receipt.logs.filter(log=>same(log.address,target) && !log.removed && same(log.transactionHash,hash) &&
      same(log.blockHash,at.hash) && same(log.topics[0],fragment.topicHash))
      .map(log=>abi.decodeEventLog(fragment,log.data,log.topics));
  };
  const approval=["approveDebt","approveCollateral"].includes(row.action);
  const spec=actions[row.action==="repayAll"?"repay":row.action==="withdrawAll"?"withdraw":row.action];
  if (!approval && !spec) throw Error("Unrecognized action");
  const token=profile[approval?(row.action==="approveDebt"?"debt":"collateral"):spec.asset];
  const expectedTarget=approval?token:profile.core;
  const expectedRole=approval?(row.action==="approveDebt"?"debt":"collateral"):"core";
  const code=await rpc("eth_getCode",[expectedTarget,pinned(at)]);
  if (!same(tx.to,expectedTarget) || ethers.keccak256(code)!==profile.hashes[expectedRole])
    throw Error("Execution target mismatch");
  const signature=approval?"approve(address,uint256)":`${spec.method}(bytes32,uint256${spec.receiver?",address":""})`;
  const abi=new ethers.Interface([`function ${signature}`]);
  const [arg,requested,receiver]=abi.decodeFunctionData(abi.fragments[0],tx.input);
  let amount=requested;
  let remainingDebt, remainingClaim;
  if (approval) {
    const events=find(token,"Approval(address indexed owner,address indexed spender,uint256 value)");
    if (!same(arg,profile.core) || events.length!==1 || !same(events[0].owner,scope.wallet) ||
        !same(events[0].spender,profile.core) || events[0].value!==requested ||
        await after(token,"allowance(address,address) view returns(uint256)",[scope.wallet,profile.core])!==requested)
      throw Error("Approval event and allowance mismatch");
  } else {
    if (!same(arg,profile.marketId) || (spec.receiver && !same(receiver,scope.wallet))) throw Error("Lending calldata mismatch");
    const events=find(profile.core,spec.event);
    const event=events[0];
    if (events.length!==1 || !same(event.marketId,arg) || !same(event.account,scope.wallet) ||
        (event.receiver && !same(event.receiver,scope.wallet)) ||
        (event.payer && !same(event.payer,scope.wallet)) || event.amount<=0n ||
        (spec.debt===-1n ? event.amount>requested : event.amount!==requested))
      throw Error("Lending event mismatch");
    amount=event.amount;
    const incoming=(spec.cash??spec.collateral)>0n;
    const direction=incoming?1n:-1n;
    const transfers=find(token,"Transfer(address indexed from,address indexed to,uint256 value)")
      .filter(log=>same(log.from,incoming?scope.wallet:profile.core) && same(log.to,incoming?profile.core:scope.wallet));
    if (transfers.length!==1 || transfers[0].value!==amount) throw Error("Token transfer evidence mismatch");
    const delta = async (target,declaration,args,expected)=>{
      const [old,next]=await Promise.all([before(target,declaration,args),after(target,declaration,args)]);
      if (next-old!==expected) throw Error("Lending accounting delta mismatch");
    };
    const ledger=spec.collateral?"collateralOf":spec.debt?"debtSharesOf":"liquiditySharesOf";
    const signedChange=spec.collateral?amount*spec.collateral:event.shares*(spec.debt??spec.supply);
    await Promise.all([
      delta(profile.core,`${ledger}(bytes32,address) view returns(uint256)`,[arg,scope.wallet],signedChange),
      delta(profile.core,"accountedTokenBalance(address) view returns(uint256)",[token],direction*amount),
      delta(token,"balanceOf(address) view returns(uint256)",[profile.core],direction*amount),
      delta(token,"balanceOf(address) view returns(uint256)",[scope.wallet],-direction*amount),
      ...(spec.cash?[delta(profile.core,"marketCash(bytes32) view returns(uint256)",[arg],spec.cash*amount)]:[])
    ]);
    remainingDebt=await after(profile.core,"debtOf(bytes32,address) view returns(uint256)",[arg,scope.wallet]);
    if (row.action==="withdrawAll") remainingClaim=await after(profile.core,"liquidityOf(bytes32,address) view returns(uint256)",[arg,scope.wallet]);
  }
  await ensureCanonical();
  return {status:"CONFIRMED",hash,amount,remainingDebt,remainingClaim};
}

