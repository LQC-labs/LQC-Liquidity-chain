import { verifySettlementStack } from "./signed-intent-order.mjs";

const requestType = "tuple(address user,address tokenIn,address tokenOut,address recipient,uint256 nonce,uint256 amountIn,uint256 minimum,uint256 close,uint256 deadline)";

async function wallet(provider, chainId, ethers) {
  const [chain, accounts] = await Promise.all(["eth_chainId","eth_accounts"].map(method => provider.request({method})));
  if (BigInt(chain) !== BigInt(chainId) || !accounts?.[0]) throw Error("Connect the intended wallet and chain");
  return ethers.getAddress(accounts[0]);
}

export async function prepareCompetitionOrder(provider, profile, input, ethers) {
  if (profile?.status !== "READY" || !ethers.isHexString(profile.quoteBookRuntimeKeccak256, 32))
    throw Error("Competition deployment is blocked");
  const account = await wallet(provider, profile.chainId, ethers);
  const address = value => {
    const result = ethers.getAddress(value);
    if (result === ethers.ZeroAddress) throw Error("Token or recipient is zero");
    return result;
  };
  const tokenIn = address(input.tokenIn), tokenOut = address(input.tokenOut), recipient = address(input.recipient);
  if (tokenIn === tokenOut) throw Error("Select two distinct tokens");
  const uint = value => {
    if (!/^\d+$/.test(String(value))) throw Error("Use a nonnegative integer for nonce and times");
    const result = BigInt(value);
    if (result > ethers.MaxUint256) throw Error("Integer exceeds uint256");
    return result;
  };
  const [nonce, close, deadline] = [input.nonce,input.close,input.deadline].map(uint);
  const request = (method,params) => provider.request({method,params});
  const block = await request("eth_getBlockByNumber", ["latest",false]);
  if (!block?.number || !ethers.isHexString(block.hash,32) || close <= BigInt(block.timestamp) || close >= deadline)
    throw Error("Require block time < quote close < order deadline");
  async function call(to, signature, args = []) {
    const abi = new ethers.Interface([`function ${signature}`]);
    const fragment = abi.fragments[0];
    const raw = await request("eth_call", [{to,data:abi.encodeFunctionData(fragment,args)},block.number]);
    return abi.decodeFunctionResult(fragment,raw)[0];
  }
  await verifySettlementStack(provider,profile,block.number,ethers,call);
  const [code, hub, book, stable, nonceIntent, decimalsIn, decimalsOut] = await Promise.all([
    request("eth_getCode",[profile.quoteBook,block.number]),
    call(profile.quoteBook,"hub() view returns(address)"),
    call(profile.hub,"quoteBook() view returns(address)"),
    call(profile.quoteBook,"stablecoin() view returns(address)"),
    call(profile.escrow,"intentForNonce(address,uint256) view returns(bytes32)",[account,nonce]),
    call(tokenIn,"decimals() view returns(uint8)"), call(tokenOut,"decimals() view returns(uint8)")
  ]);
  if (code === "0x" || ethers.keccak256(code) !== profile.quoteBookRuntimeKeccak256 ||
      address(hub) !== address(profile.hub) || address(book) !== address(profile.quoteBook) ||
      address(profile.assigner) !== address(book) || tokenIn !== address(stable)) throw Error("QuoteBook or token binding mismatch");
  if (nonceIntent !== ethers.ZeroHash) throw Error("Nonce already used");
  const amount = (raw, decimals) => {
    if (!/^\d+(\.\d+)?$/.test(String(raw))) throw Error("Enter a positive decimal amount");
    const value = ethers.parseUnits(raw,Number(decimals));
    if (value <= 0n || value > ethers.MaxUint256) throw Error("Invalid trade amount");
    return value;
  };
  const terms = [account, tokenIn, tokenOut, recipient, nonce, amount(input.amountIn,decimalsIn),
    amount(input.minimum,decimalsOut),close,deadline];
  const abi = new ethers.Interface([`function open(${requestType}) returns(bytes32)`]);
  const tx = {from:account,to:address(book),data:abi.encodeFunctionData("open",[terms]),value:"0x0"};
  const [requestId] = abi.decodeFunctionResult("open",await request("eth_call",[tx,block.number]));
  const again = await request("eth_getBlockByNumber",[block.number,false]);
  if (again?.hash !== block.hash || await wallet(provider,profile.chainId,ethers) !== account)
    throw Error("Wallet or review block changed");
  return { requestId, tx, nonce:String(nonce), action:"open",chainId:profile.chainId };
}

export async function submitCompetitionOrder(provider, profile, input, review, ethers, dispatch) {
  const current = await prepareCompetitionOrder(provider,profile,input,ethers);
  if (!review || current.requestId !== review.requestId || current.chainId !== review.chainId ||
      ["from","to","data"].some(key => current.tx[key] !== review.tx[key])) throw Error("Order changed after review");
  const send = async () => {
    const hash = await provider.request({method:"eth_sendTransaction",params:[current.tx]});
    if (!ethers.isHexString(hash,32)) throw Error("Wallet did not return a transaction hash");
    return hash;
  };
  return dispatch ? dispatch(current,send) : {...current,hash:await send()};
}
