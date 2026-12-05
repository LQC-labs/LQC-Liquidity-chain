import { ORDER, ROUTE, reviewSignedOrder, signReviewedOrder, checkedProfile } from "./signed-intent-order.mjs";

export const phases = ["MISSING","OPEN","AWAITING_SELECTION","SELECTED","CANCELLED","EXPIRED","SETTLED","NONCE_USED"];

export async function inspectCompetition(provider, profile, requestId, ethers) {
  if (profile?.status !== "READY" || !ethers.isHexString(profile.quoteBookRuntimeKeccak256,32) ||
      !ethers.isHexString(requestId,32)) throw Error("Competition profile BLOCKED or invalid request ID");
  const same = (a,b) => ethers.getAddress(a) === ethers.getAddress(b);
  if (!same(profile.assigner,profile.quoteBook)) throw Error("QuoteBook is not the configured assigner");
  if (BigInt(await provider.request({method:"eth_chainId"})) !== BigInt(profile.chainId)) throw Error("Wallet chain mismatch");
  const block = await provider.request({method:"eth_getBlockByNumber",params:["latest",false]});
  if (!block?.hash || !block.number || !block.timestamp) throw Error("Missing competition block");

  async function call(to, sig, args = []) {
    const iface = new ethers.Interface([`function ${sig}`]);
    const fragment = iface.fragments[0];
    const result = await provider.request({method:"eth_call",params:[
      {to,data:iface.encodeFunctionData(fragment,args)},block.number
    ]});
    const decoded = iface.decodeFunctionResult(fragment,result);
    return decoded.length === 1 ? decoded[0] : decoded;
  }

  const [code, hubCode, hub, book, assigner, assignmentHub, bookAssignments, state, request, count, selectedIntent, retryFor] = await Promise.all([
    provider.request({method:"eth_getCode",params:[profile.quoteBook,block.number]}),
    provider.request({method:"eth_getCode",params:[profile.hub,block.number]}),
    call(profile.quoteBook,"hub() view returns(address)"),
    call(profile.hub,"quoteBook() view returns(address)"),
    call(profile.assignments,"assigner() view returns(address)"),
    call(profile.assignments,"intentHub() view returns(address)"),
    call(profile.quoteBook,"assignments() view returns(address)"),
    call(profile.quoteBook,"phase(bytes32) view returns(uint8)",[requestId]),
    call(profile.quoteBook,"requestDetails(bytes32) view returns(tuple(address user,address tokenIn,address tokenOut,address recipient,uint256 nonce,uint256 amountIn,uint256 minimum,uint256 close,uint256 deadline))",[requestId]),
    call(profile.quoteBook,"bidderCount(bytes32) view returns(uint256)",[requestId]),
    call(profile.quoteBook,"selectedIntent(bytes32) view returns(bytes32)",[requestId]),
    call(profile.quoteBook,"retryFor(bytes32) view returns(bytes32)",[requestId])
  ]);
  if (code === "0x" || hubCode === "0x" ||
      ethers.keccak256(code) !== profile.quoteBookRuntimeKeccak256 ||
      ethers.keccak256(hubCode) !== profile.hubRuntimeKeccak256 ||
      !same(hub,profile.hub) || !same(book,profile.quoteBook) || !same(assigner,profile.quoteBook) ||
      !same(assignmentHub,profile.hub) || !same(bookAssignments,profile.assignments)) throw Error("QuoteBook binding mismatch");
  const phase = phases[Number(state)];
  if (!phase || phase === "MISSING" || count > 8n) throw Error("Competition unavailable");
  const now = BigInt(block.timestamp);
  const rows = await Promise.all(Array.from({length:Number(count)},(_,i) =>
    call(profile.quoteBook,"bidAt(bytes32,uint256) view returns(address,tuple(bytes32 dexId,address adapter,uint256 guaranteedOut,uint256 solverFee,uint256 expiry,bytes routeData))",[requestId,i])
  ));
  const [inDecimals,outDecimals] = await Promise.all([request.tokenIn,request.tokenOut]
    .map(token => call(token,"decimals() view returns(uint8)")));
  const bids = rows.map(([solver,bid]) => ({solver,guaranteedOut:bid.guaranteedOut,fee:bid.solverFee,
    expiry:bid.expiry,status:bid.guaranteedOut === 0n ? "WITHDRAWN" : now >= bid.expiry ? "EXPIRED" : "SUBMITTED"}));
  let selected;
  if (selectedIntent !== ethers.ZeroHash) {
    const [order,route] = await call(profile.quoteBook,`selectedExecution(bytes32) view returns(${ORDER},${ROUTE})`,[requestId]);
    const [solver,assignedQuote,,assignmentExpiry,consumed] = await call(profile.assignments,
      "assignments(bytes32) view returns(address,bytes32,uint256,uint256,bool)",[selectedIntent]);
    const expectedQuote = await call(profile.hub,`quoteHash(${ORDER},${ROUTE}) view returns(bytes32)`,[order,route]);
    const matchingBid = rows.find(([bidder]) => same(bidder,order.selectedSolver))?.[1];
    if (!matchingBid || route.intentHash !== selectedIntent || !same(solver,order.selectedSolver) ||
        assignedQuote !== expectedQuote || assignmentExpiry !== order.quoteExpiry ||
        !same(order.user,request.user) || !same(route.recipient,request.recipient) ||
        !same(route.tokenIn,request.tokenIn) || !same(route.tokenOut,request.tokenOut) ||
        route.amountIn !== request.amountIn || order.nonce !== request.nonce || route.deadline !== request.deadline ||
        route.amountOutMinimum < request.minimum || route.amountOutMinimum !== matchingBid.guaranteedOut ||
        route.dexId !== matchingBid.dexId || !same(order.adapter,matchingBid.adapter) ||
        route.routeData !== matchingBid.routeData || order.quoteExpiry !== matchingBid.expiry ||
        matchingBid.solverFee !== 0n || (phase === "SELECTED" && consumed)) throw Error("Selected order mismatch");
    selected = {order:order.toObject(),route:route.toObject()};
    if (phase === "SELECTED") {
      const [adapter,enabled] = await call(profile.dexRegistry,
        "getDex(bytes32) view returns(address,bool,uint32)",[route.dexId]);
      if (!enabled || !same(adapter,order.adapter)) throw Error("Selected route is no longer enabled");
      const estimated = await call(adapter,"quoteExactInput(address,address,uint256,bytes) view returns(uint256)",
        [route.tokenIn,route.tokenOut,route.amountIn,route.routeData]);
      if (estimated < route.amountOutMinimum) throw Error("Live quote is below the signed minimum");
      const [path] = ethers.AbiCoder.defaultAbiCoder().decode(["address[]"],route.routeData);
      let poolFeeBps = null;
      try {
        const flow = await call(adapter,"flowRouter() view returns(address)");
        poolFeeBps = await call(flow,"SWAP_FEE_BPS() view returns(uint256)");
      } catch {
        // Adapters without a supported fee getter still expose the net route quote.
      }
      selected.quote = {estimated, poolFeeBps, path:[...path], solverFee:matchingBid.solverFee,
        slippageBps:(estimated-route.amountOutMinimum)*10_000n/estimated};
    }
  }
  const again = await provider.request({method:"eth_getBlockByNumber",params:[block.number,false]});
  if (again?.hash !== block.hash ||
      BigInt(await provider.request({method:"eth_chainId"})) !== BigInt(profile.chainId)) throw Error("Competition block changed");
  return { requestId, timestamp: now, phase, request:request.toObject(), bids, selected, retryFor,
    inDecimals:Number(inDecimals), outDecimals:Number(outDecimals) };
}

function signingContext(profile, result, ethers) {
  if (result.phase !== "SELECTED" || !result.selected) throw Error("Competition has no signable winner");
  const {order,route} = result.selected;
  const next = {...profile, solver:order.selectedSolver, adapter:order.adapter, dexId:route.dexId};
  checkedProfile(next,ethers);
  return { profile:next, inputs:{tokenIn:route.tokenIn,tokenOut:route.tokenOut,recipient:route.recipient,
    amount:ethers.formatUnits(route.amountIn,result.inDecimals),minOut:ethers.formatUnits(route.amountOutMinimum,result.outDecimals),
    nonce:String(order.nonce),quoteExpiry:String(order.quoteExpiry),deadline:String(route.deadline),routeData:route.routeData} };
}

export async function reviewCompetitionWinner(provider, profile, requestId, sdk, ethers) {
  const result = await inspectCompetition(provider,profile,requestId,ethers);
  const context = signingContext(profile,result,ethers);
  const reviewed = await reviewSignedOrder(provider,context.profile,context.inputs,sdk,ethers);
  if (reviewed.digest !== result.selected.route.intentHash ||
      ethers.getAddress(reviewed.wallet) !== ethers.getAddress(result.request.user)) throw Error("Selected digest or user mismatch");
  return { result, context, reviewed };
}

export async function signCompetitionWinner(provider, profile, accepted, sdk, ethers) {
  const current = await reviewCompetitionWinner(provider,profile,accepted.result.requestId,sdk,ethers);
  if (current.reviewed.digest !== accepted.reviewed.digest) throw Error("Winner changed after review");
  const currentQuote = current.result.selected.quote;
  const reviewedQuote = accepted.result.selected.quote;
  if (currentQuote.estimated !== reviewedQuote.estimated || currentQuote.poolFeeBps !== reviewedQuote.poolFeeBps)
    throw Error("Live quote changed; review the winner again");
  const envelope = await signReviewedOrder(provider,current.context.profile,current.context.inputs,current.reviewed,sdk,ethers);
  const after = await inspectCompetition(provider,profile,accepted.result.requestId,ethers);
  if (after.phase !== "SELECTED" || after.selected?.route.intentHash !== envelope.digest) throw Error("Winner changed during signing");
  return envelope;
}
