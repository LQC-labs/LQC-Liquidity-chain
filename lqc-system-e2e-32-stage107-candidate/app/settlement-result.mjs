import { ORDER, ROUTE, checkedProfile, verifySettlementStack } from "./signed-intent-order.mjs";

// Use the proof commitment recorded by this transaction. An emergency action
// later in the same block may change the Hub's live epoch-dependent digest.
export function recordedOrderDigest(profile,order,route,recordedQuoteHash,ethers) {
  const abi=ethers.AbiCoder.defaultAbiCoder();
  const calldataHash=ethers.keccak256(abi.encode(
    ["bytes32","address","address","address","uint256","uint256","address","uint256","bytes32"],
    [route.dexId,order.adapter,route.tokenIn,route.tokenOut,route.amountIn,route.amountOutMinimum,
      route.recipient,route.deadline,ethers.keccak256(route.routeData)]
  ));
  const domain={name:"LQC Execution Intent",version:"1",chainId:profile.chainId,verifyingContract:profile.hub};
  const types={ExecutionIntent:[
    {name:"proofHash",type:"bytes32"},{name:"sender",type:"address"},{name:"target",type:"address"},
    {name:"calldataHash",type:"bytes32"},{name:"value",type:"uint256"},{name:"nonce",type:"uint256"},{name:"deadline",type:"uint256"}
  ]};
  return ethers.TypedDataEncoder.hash(domain,types,{proofHash:recordedQuoteHash,sender:order.user,target:profile.router,
    calldataHash,value:0n,nonce:order.nonce,deadline:route.deadline});
}

export async function readSettlementResult(provider, profile, envelope, transactionHash, ethers) {
  checkedProfile(profile, ethers);
  if (!envelope || envelope.chainId !== profile.chainId ||
      ethers.getAddress(envelope.verifyingContract) !== ethers.getAddress(profile.hub) ||
      !ethers.isHexString(transactionHash, 32)) throw Error("Invalid settlement context");
  const same = (a,b) => ethers.getAddress(a) === ethers.getAddress(b);
  if (BigInt(await provider.request({method:"eth_chainId"})) !== BigInt(profile.chainId)) {
    throw Error("Wallet chain mismatch");
  }
  const receipt = await provider.request({method:"eth_getTransactionReceipt",params:[transactionHash]});
  if (!receipt) return {status:"PENDING"};
  if (receipt.transactionHash?.toLowerCase() !== transactionHash.toLowerCase() || !receipt.blockHash) {
    throw Error("Transaction receipt mismatch");
  }
  const [block, finalized] = await Promise.all([
    provider.request({method:"eth_getBlockByNumber",params:[receipt.blockNumber,false]}),
    provider.request({method:"eth_getBlockByNumber",params:["finalized",false]})
  ]);
  if (block?.transactions?.[Number(BigInt(receipt.transactionIndex))]?.toLowerCase() !== transactionHash.toLowerCase() ||
      block?.hash !== receipt.blockHash) throw Error("Receipt block changed");
  if (!finalized?.number || !finalized.hash) throw Error("Finalized block unavailable");
  if (BigInt(finalized.number) < BigInt(receipt.blockNumber)) return {status:"PENDING"};
  if (receipt.status !== "0x0" && receipt.status !== "0x1") throw Error("Unknown transaction status");

  const { order, route, digest, signature } = envelope;
  const execute = new ethers.Interface([`function execute(${ORDER},${ROUTE},bytes)`]);
  // Ethers requires names for encoding plain objects, so serialize ordered tuples.
  const orderTuple = [order.user,order.nonce,order.selectedSolver,order.adapter,order.quoteExpiry];
  const routeTuple = [route.intentHash,route.dexId,route.tokenIn,route.tokenOut,route.amountIn,
    route.amountOutMinimum,route.recipient,route.deadline,route.routeData];
  const tx = await provider.request({method:"eth_getTransactionByHash",params:[transactionHash]});
  if (!tx?.input || tx.hash?.toLowerCase() !== transactionHash.toLowerCase() || tx.blockHash !== receipt.blockHash ||
      !same(tx.to,profile.hub) || !same(tx.from,order.selectedSolver) || !same(order.selectedSolver,profile.solver) ||
      BigInt(tx.value) !== 0n ||
      tx.input.toLowerCase() !== execute.encodeFunctionData("execute",[orderTuple,routeTuple,signature]).toLowerCase() ||
      route.intentHash !== digest) throw Error("Transaction does not execute the reviewed order");
  if (receipt.status === "0x0") return {status:"FAILED"};

  const event = (address, declaration) => {
    const iface = new ethers.Interface([declaration]);
    const fragment = iface.fragments[0];
    const matches = receipt.logs.filter(log => same(log.address,address) && log.topics[0] === fragment.topicHash);
    if (matches.length !== 1 || matches[0].removed ||
        matches[0].transactionHash?.toLowerCase() !== transactionHash.toLowerCase() ||
        matches[0].blockHash !== receipt.blockHash) throw Error(`Expected one ${fragment.name} event`);
    return iface.decodeEventLog(fragment,matches[0].data,matches[0].topics);
  };
  const hubEvent = event(profile.hub,
    "event IntentSettled(bytes32 indexed intentHash,address indexed selectedSolver,bytes32 indexed receiptHash,bytes32 quoteHash,bytes32 settlementHash,uint256 amountOut)");
  const record = event(profile.receipt,
    "event ReceiptRecorded(bytes32 indexed intentHash,bytes32 indexed executionHash,address indexed solver,bytes32 routeId,uint256 amountOut,uint256 recordedAt)");
  const verified = event(profile.verifier,
    "event SettlementVerified(bytes32 indexed settlementId,bytes32 indexed intentHash,bytes32 indexed receiptHash,address solver,uint256 amountOut)");

  const abi = ethers.AbiCoder.defaultAbiCoder();
  const receiptHash = ethers.keccak256(abi.encode(
    ["uint256","address","bytes32","bytes32","address","bytes32","uint256","uint256"],
    [profile.chainId,profile.receipt,digest,record.executionHash,record.solver,record.routeId,record.amountOut,record.recordedAt]
  ));
  const settlementId = ethers.keccak256(abi.encode(
    ["bytes32","uint256","address","address","bytes32","bytes32"],
    [ethers.id("LQC Atomic Settlement V1"),profile.chainId,profile.verifier,profile.hub,digest,receiptHash]
  ));
  const amount = verified.amountOut;
  const executionHash = ethers.keccak256(abi.encode(
    ["bytes32","bytes32","address","address","uint256","uint256","address","uint256","bytes32"],
    [digest,route.dexId,route.tokenIn,route.tokenOut,route.amountIn,route.amountOutMinimum,route.recipient,
      route.deadline,ethers.keccak256(route.routeData)]
  ));
  const quoteHash = hubEvent.quoteHash;
  if (recordedOrderDigest(profile,order,route,quoteHash,ethers)!==digest) throw Error("Execution-time digest mismatch");
  const commitment = ethers.keccak256(abi.encode(["bytes32","bytes32","address","bytes32","uint256"],
    [digest,quoteHash,order.selectedSolver,receiptHash,amount]));
  if (hubEvent.intentHash !== digest || record.intentHash !== digest || verified.intentHash !== digest ||
      hubEvent.receiptHash !== receiptHash || verified.receiptHash !== receiptHash ||
      verified.settlementId !== settlementId || !same(hubEvent.selectedSolver,order.selectedSolver) ||
      !same(verified.solver,order.selectedSolver) || !same(record.solver,profile.internalSolver) ||
      record.routeId !== route.dexId || record.executionHash !== executionHash || record.recordedAt !== BigInt(block.timestamp) ||
      amount <= 0n || amount < BigInt(route.amountOutMinimum) || amount !== hubEvent.amountOut || amount !== record.amountOut ||
      hubEvent.settlementHash !== commitment) throw Error("Settlement events mismatch");

  async function call(to, signature, args = []) {
    const iface = new ethers.Interface([`function ${signature}`]);
    const method = iface.fragments[0];
    const result = await provider.request({method:"eth_call",params:[
      {to,data:iface.encodeFunctionData(method,args)},{blockHash:receipt.blockHash,requireCanonical:true}
    ]});
    const decoded = iface.decodeFunctionResult(method,result);
    return decoded.length === 1 ? decoded[0] : decoded;
  }
  await verifySettlementStack(provider,profile,receipt.blockNumber,ethers,call);
  const [byIntent, byReceipt, onchainCommitment, onchainReceipt, verifiedState] = await Promise.all([
    call(profile.verifier,"settlementForIntent(bytes32) view returns(bytes32)",[digest]),
    call(profile.verifier,"settlementForReceipt(bytes32) view returns(bytes32)",[receiptHash]),
    call(profile.hub,"settlements(bytes32) view returns(bytes32)",[digest]),
    call(profile.receipt,"getReceiptHash(bytes32) view returns(bytes32)",[digest]),
    call(profile.verifier,"verifications(bytes32) view returns(bytes32,bytes32,bytes32,address,uint256)",[settlementId])
  ]);
  if (byIntent !== settlementId || byReceipt !== settlementId ||
      onchainCommitment !== commitment || onchainReceipt !== receiptHash ||
      verifiedState[0] !== digest || verifiedState[1] !== receiptHash || verifiedState[2] !== quoteHash ||
      !same(verifiedState[3],order.selectedSolver) || verifiedState[4] !== amount) throw Error("Settlement state mismatch");
  const again = await provider.request({method:"eth_getBlockByNumber",params:[receipt.blockNumber,false]});
  const anchor = await provider.request({method:"eth_getBlockByNumber",params:[finalized.number,false]});
  if (again?.hash !== receipt.blockHash || anchor?.hash !== finalized.hash ||
      BigInt(await provider.request({method:"eth_chainId"})) !== BigInt(profile.chainId)) throw Error("Settlement context changed");
  return { status:"CONFIRMED", transactionHash, blockNumber:receipt.blockNumber, settlementId,
    receiptHash, amountOut:amount, recipient:route.recipient, gasUsed:BigInt(receipt.gasUsed) };
}

export function settlementDisplay(result, decimals, ethers) {
  if (result.status === "PENDING") return "정산 확인 대기 중입니다.";
  if (result.status === "FAILED") return "거래가 실패했습니다.";
  if (result.status !== "CONFIRMED") throw Error("Unknown settlement result");
  return `정산 완료\n수령량 ${ethers.formatUnits(result.amountOut,decimals)}\n수령인 ${result.recipient}\nReceipt ${result.receiptHash}\nSettlement ${result.settlementId}`;
}
