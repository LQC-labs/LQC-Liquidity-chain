export const ORDER = "tuple(address user,uint256 nonce,address selectedSolver,address adapter,uint256 quoteExpiry)";
export const ROUTE = "tuple(bytes32 intentHash,bytes32 dexId,address tokenIn,address tokenOut,uint256 amountIn,uint256 amountOutMinimum,address recipient,uint256 deadline,bytes routeData)";

function safeInteger(value, label) {
  const n = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(n)) throw Error(`Invalid ${label}`);
  return n;
}

export function buildSignedOrder(profile, inputs, sdk, ethers) {
  const address = value => {
    const result = ethers.getAddress(value);
    if (result === ethers.ZeroAddress) throw Error("Zero address");
    return result;
  };
  const nonce = safeInteger(inputs.nonce, "intent nonce");
  const deadline = safeInteger(inputs.deadline, "deadline");
  const quoteExpiry = safeInteger(inputs.quoteExpiry, "quote expiry");
  const tokenIn = address(inputs.tokenIn);
  const tokenOut = address(inputs.tokenOut);
  const amountIn = BigInt(inputs.amountIn);
  const minimum = BigInt(inputs.minimum);
  const recipient = address(inputs.recipient);
  const dexId = profile.dexId;
  if (tokenIn === tokenOut || amountIn <= 0n || minimum <= 0n ||
      quoteExpiry > deadline || quoteExpiry <= 0 || !ethers.isHexString(dexId, 32) ||
      dexId === ethers.ZeroHash) throw Error("Invalid route terms");
  const order = { user: address(inputs.user), nonce, selectedSolver: address(profile.solver),
    adapter: address(profile.adapter), quoteExpiry };
  const abi = ethers.AbiCoder.defaultAbiCoder();
  const routeData = inputs.routeData ?? abi.encode(["address[]"], [[tokenIn, tokenOut]]);
  const [path] = abi.decode(["address[]"], routeData);
  if (path.length < 2 || address(path[0]) !== tokenIn || address(path[path.length - 1]) !== tokenOut ||
      abi.encode(["address[]"],[path]).toLowerCase() !== routeData.toLowerCase()) throw Error("Invalid signed route data");
  const calldataHash = ethers.keccak256(abi.encode(
    ["bytes32","address","address","address","uint256","uint256","address","uint256","bytes32"],
    [dexId, order.adapter, tokenIn, tokenOut, amountIn, minimum, recipient, deadline, ethers.keccak256(routeData)]
  ));
  if (!ethers.isHexString(inputs.executionEpoch,32)) throw Error("Missing execution epoch");
  const proofHash = ethers.keccak256(abi.encode(["bytes32","bytes32","address","uint256","bytes32"],
    [ethers.id("LQC Signed Route Quote V1"), calldataHash, order.selectedSolver, quoteExpiry, inputs.executionEpoch]));
  const typed = sdk.executionIntentTypedData({
    chainId: profile.chainId, proofHash, sender: order.user, target: address(profile.router),
    calldataHash, value: 0n, nonce, deadline
  }, address(profile.hub), ethers);
  const digest = ethers.TypedDataEncoder.hash(typed.domain, typed.types, typed.message);
  const route = { intentHash: digest, dexId, tokenIn, tokenOut, amountIn, amountOutMinimum: minimum,
    recipient, deadline, routeData };
  return { order, route, typed, digest };
}

export function checkedProfile(profile, ethers) {
  if (!profile || profile.status !== "READY" || !Number.isSafeInteger(profile.chainId) || profile.chainId <= 0 ||
      !ethers.isHexString(profile.hubRuntimeKeccak256, 32) ||
      !ethers.isHexString(profile.verifierRuntimeKeccak256, 32)) throw Error("Deployment profile BLOCKED");
  const roles = ["hub","verifier","escrow","binding","assignments","solverRegistry","receipt","router","internalSolver",
    "riskRegistry","dexRegistry","assigner","solver","adapter"];
  for (const role of roles) {
    if (ethers.getAddress(profile[role]) === ethers.ZeroAddress) throw Error(`Missing deployment role: ${role}`);
  }
}

async function verifyWallet(provider, expectedChain) {
  const [chain, accounts] = await Promise.all([
    provider.request({method:"eth_chainId"}), provider.request({method:"eth_accounts"})
  ]);
  if (BigInt(chain) !== BigInt(expectedChain)) throw Error("Wallet chain mismatch");
  if (!accounts?.[0]) throw Error("Connect the intended wallet first");
  return accounts[0];
}

export async function verifySettlementStack(provider, profile, blockNumber, ethers, call) {
  const same = (a,b) => ethers.getAddress(a) === ethers.getAddress(b);
  const identities = [
    ["hub","settlementVerifier","verifier"], ["verifier","hub","hub"],
    ["hub","escrow","escrow"], ["hub","binding","binding"], ["hub","assignments","assignments"],
    ["hub","receipt","receipt"], ["hub","router","router"], ["hub","internalSolver","internalSolver"],
    ["hub","solverRegistry","solverRegistry"], ["assignments","assigner","assigner"],
    ["assignments","intentHub","hub"], ["receipt","recorder","binding"],
    ["router","riskRegistry","riskRegistry"], ["router","registry","dexRegistry"],
    ["riskRegistry","executor","router"], ["internalSolver","executionBinding","binding"],
    ["internalSolver","executionRouter","router"], ["escrow","intentHub","hub"]
  ];
  const [code, verifierCode, ...observed] = await Promise.all([
    provider.request({method:"eth_getCode", params:[profile.hub, blockNumber]}),
    provider.request({method:"eth_getCode", params:[profile.verifier, blockNumber]}),
    ...identities.map(([target, method]) => call(profile[target], `${method}() view returns(address)`))
  ]);
  if (code === "0x" || ethers.keccak256(code) !== profile.hubRuntimeKeccak256) throw Error("Hub runtime mismatch");
  if (verifierCode === "0x" || ethers.keccak256(verifierCode) !== profile.verifierRuntimeKeccak256) {
    throw Error("Settlement verifier runtime mismatch");
  }
  for (const [i, [target, method, expected]] of identities.entries()) {
    if (!same(observed[i], profile[expected])) throw Error(`Role mismatch: ${target}.${method}`);
  }

}

export async function reviewSignedOrder(provider, profile, inputs, sdk, ethers) {
  checkedProfile(profile, ethers);
  const user = await verifyWallet(provider, profile.chainId);
  const block = await provider.request({ method:"eth_getBlockByNumber", params:["latest", false] });
  if (!block?.hash || !block.number || !block.timestamp) throw Error("Missing block snapshot");
  const now = Number(BigInt(block.timestamp));
  const same = (a,b) => ethers.getAddress(a) === ethers.getAddress(b);

  async function call(to, signature, args = []) {
    const iface = new ethers.Interface([`function ${signature}`]);
    const name = iface.fragments[0].name;
    const data = await provider.request({
      method:"eth_call", params:[{to, data:iface.encodeFunctionData(name,args)}, block.number]
    });
    const decoded = iface.decodeFunctionResult(name, data);
    return decoded.length === 1 ? decoded[0] : decoded;
  }

  await verifySettlementStack(provider, profile, block.number, ethers, call);
  const [adapter, enabled] = await call(profile.dexRegistry,
    "getDex(bytes32) view returns(address,bool,uint32)", [profile.dexId]);
  if (!enabled || !same(adapter, profile.adapter)) throw Error("Adapter mismatch");
  const [inDecimals, outDecimals] = await Promise.all([inputs.tokenIn, inputs.tokenOut]
    .map(token => call(ethers.getAddress(token), "decimals() view returns(uint8)")));
  const prepared = buildSignedOrder(profile, {
    ...inputs, user, executionEpoch: await call(profile.hub, "executionEpoch() view returns(bytes32)"),
    amountIn: ethers.parseUnits(inputs.amount, Number(inDecimals)),
    minimum: ethers.parseUnits(inputs.minOut, Number(outDecimals))
  }, sdk, ethers);
  if (prepared.order.quoteExpiry <= now || prepared.route.deadline <= now) throw Error("Order or quote expired");

  const [{ order, route }, nonceInUse, paused] = await Promise.all([
    prepared,
    call(profile.escrow, "intentForNonce(address,uint256) view returns(bytes32)", [user, prepared.order.nonce]),
    call(profile.hub, "executionPaused() view returns(bool)")
  ]);
  if (paused || nonceInUse !== ethers.ZeroHash) throw Error("Hub paused or intent nonce already used");
  const [digest, currentQuote, allowance, riskPaused, solverState, solverPaused, minBond, exposureLimit] = await Promise.all([
    call(profile.hub, `digest(${ORDER},${ROUTE}) view returns(bytes32)`, [order, route]),
    call(profile.adapter, "quoteExactInput(address,address,uint256,bytes) view returns(uint256)",
      [route.tokenIn, route.tokenOut, route.amountIn, route.routeData]),
    call(route.tokenIn, "allowance(address,address) view returns(uint256)", [user, profile.escrow]),
    call(profile.riskRegistry, "swapsPaused() view returns(bool)"),
    call(profile.solverRegistry, "solvers(address) view returns(uint256,uint256,bool)", [order.selectedSolver]),
    call(profile.solverRegistry, "paused() view returns(bool)"),
    call(profile.solverRegistry, "minimumBond() view returns(uint256)"),
    call(profile.solverRegistry, "exposureLimit() view returns(uint256)")
  ]);
  const [bond, exposure, active] = solverState;
  if (digest !== prepared.digest || currentQuote < route.amountOutMinimum || riskPaused ||
      solverPaused || !active || bond < minBond || exposure >= bond || exposure >= exposureLimit) {
    throw Error("Digest, quote, risk state or solver eligibility mismatch");
  }
  const again = await provider.request({ method:"eth_getBlockByNumber", params:[block.number, false] });
  if (again?.hash !== block.hash) throw Error("Reviewed block changed");
  return { ...prepared, blockHash:block.hash, wallet:ethers.getAddress(user),
    inDecimals:Number(inDecimals), outDecimals:Number(outDecimals), currentQuote, allowance };
}

export async function signReviewedOrder(provider, profile, inputs, reviewed, sdk, ethers) {
  const current = await reviewSignedOrder(provider, profile, inputs, sdk, ethers);
  if (current.digest !== reviewed.digest || current.wallet !== reviewed.wallet) throw Error("Order changed after review");
  const payload = ethers.TypedDataEncoder.getPayload(current.typed.domain, current.typed.types, current.typed.message);
  const signature = await provider.request({
    method:"eth_signTypedData_v4", params:[current.wallet, JSON.stringify(payload)]
  });
  const account = await verifyWallet(provider, profile.chainId);
  if (ethers.getAddress(account) !== current.wallet ||
      ethers.verifyTypedData(current.typed.domain,current.typed.types,current.typed.message,signature) !== current.wallet) {
    throw Error("Signature or wallet mismatch");
  }
  const after = await reviewSignedOrder(provider, profile, inputs, sdk, ethers);
  if (after.digest !== current.digest || after.wallet !== current.wallet) throw Error("Order changed during signing");
  return { order:current.order, route:current.route, digest:current.digest,
    verifyingContract:current.typed.domain.verifyingContract, chainId:profile.chainId, signature };
}
