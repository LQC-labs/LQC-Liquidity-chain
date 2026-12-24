import { inspectCompetition } from "./solver-competition.mjs";

const cancellable = new Set(["OPEN", "AWAITING_SELECTION", "SELECTED"]);
const retryable = new Set(["CANCELLED", "EXPIRED"]);

function recoveryAbi(ethers) {
  return new ethers.Interface([
    "function cancel(bytes32 id)",
    "function retry(bytes32 id,uint256 close)",
    "event RequestOpened(bytes32 indexed requestId,address indexed user)",
    "event RequestCancelled(bytes32 indexed requestId)",
    "event RequestRetried(bytes32 indexed previousId,bytes32 indexed newId)",
  ]);
}

export function competitionActions(result, ethers) {
  return {
    cancel: cancellable.has(result.phase),
    retry: retryable.has(result.phase) && result.retryFor === ethers.ZeroHash &&
      result.request.deadline > result.timestamp + 1n,
  };
}

async function walletAccount(provider, chainId, ethers) {
  const chain = await provider.request({ method: "eth_chainId" });
  const accounts = await provider.request({ method: "eth_accounts" });
  if (BigInt(chain) !== BigInt(chainId) || !accounts?.[0]) throw Error("Connect the reviewed wallet and chain");
  return ethers.getAddress(accounts[0]);
}

export async function submitCompetitionAction(provider, profile, requestId, action, close, ethers, dispatch) {
  const account = await walletAccount(provider, profile.chainId, ethers);
  const result = await inspectCompetition(provider, profile, requestId, ethers);
  const allowed = competitionActions(result, ethers);
  if (!["cancel", "retry"].includes(action) || !allowed[action] ||
      account !== ethers.getAddress(result.request.user)) throw Error("Competition action unavailable for this wallet");
  const args = [requestId];
  if (action === "retry") {
    if (!/^\d+$/.test(String(close)) || BigInt(close) <= result.timestamp ||
        BigInt(close) >= result.request.deadline) throw Error("New close must be after the block time and before the original deadline");
    args.push(BigInt(close));
  }
  const tx = { from: account, to: ethers.getAddress(profile.quoteBook),
    data: recoveryAbi(ethers).encodeFunctionData(action, args), value: "0x0" };
  await provider.request({ method: "eth_call", params: [tx, "latest"] });
  if (await walletAccount(provider, profile.chainId, ethers) !== account) throw Error("Wallet changed before submission");
  const draft = {tx,action,requestId,chainId:profile.chainId,nonce:String(result.request.nonce)};
  const send = async () => {
    const hash = await provider.request({ method: "eth_sendTransaction", params: [tx] });
    if (!ethers.isHexString(hash, 32)) throw Error("Wallet did not return a transaction hash");
    return hash;
  };
  return dispatch ? dispatch(draft,send) : {...draft,hash:await send()};
}

export async function readCompetitionAction(provider, submission, ethers) {
  const { hash, tx, action, requestId, chainId } = submission;
  const request = (method, params = []) => provider.request({ method, params });
  if (BigInt(await request("eth_chainId")) !== BigInt(chainId)) throw Error("Wallet chain mismatch");
  const receipt = await request("eth_getTransactionReceipt", [hash]);
  if (!receipt) return { status: "PENDING" };
  const finalized = await request("eth_getBlockByNumber", ["finalized", false]);
  if (!ethers.isHexString(finalized?.hash, 32) || !finalized.number) throw Error("Finalized block unavailable");
  if (BigInt(finalized.number) < BigInt(receipt.blockNumber)) return { status: "PENDING" };
  const [block, actual] = await Promise.all([
    request("eth_getBlockByNumber", [receipt.blockNumber, false]),
    request("eth_getTransactionByHash", [hash]),
  ]);
  const equal = (a, b) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
  if (!block || !actual || !equal(receipt.transactionHash, hash) || !equal(actual.hash, hash) ||
      !equal(block.hash, receipt.blockHash) || !equal(block.hash, actual.blockHash) ||
      !equal(block.transactions?.[Number(BigInt(receipt.transactionIndex))], hash) ||
      !equal(actual.to, tx.to) || !equal(actual.from, tx.from) ||
      !equal(actual.input, tx.data) || actual.value !== "0x0") throw Error("Competition transaction evidence mismatch");
  if (receipt.status === "0x0") return { status: "FAILED" };
  if (receipt.status !== "0x1") throw Error("Competition receipt status unavailable");
  const abi = recoveryAbi(ethers);
  const event = {open:"RequestOpened", cancel:"RequestCancelled", retry:"RequestRetried"}[action];
  const logs = receipt.logs.filter((log) => equal(log.address, tx.to) && log.topics[0] === abi.getEvent(event).topicHash);
  if (logs.length !== 1 || logs[0].removed || !equal(logs[0].blockHash, block.hash) ||
      !equal(logs[0].transactionHash, hash)) throw Error("Competition event evidence mismatch");
  const [id, subject] = abi.parseLog(logs[0]).args;
  if (action === "open" && !equal(subject, tx.from)) throw Error("Competition owner evidence mismatch");
  const next = action === "retry" ? subject : undefined;
  if (!equal(id, requestId) || (action === "retry" && (next === ethers.ZeroHash || equal(next, id))))
    throw Error("Competition event targets a different request");
  const anchor = await request("eth_getBlockByNumber", [finalized.number, false]);
  if (!equal(anchor?.hash, finalized.hash) || BigInt(await request("eth_chainId")) !== BigInt(chainId))
    throw Error("Competition finality changed");
  return { status: "CONFIRMED", next, blockHash:block.hash };
}
