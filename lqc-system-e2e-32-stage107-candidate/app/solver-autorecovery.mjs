import { ORDER, ROUTE } from "./signed-intent-order.mjs";

const same = (a,b) => typeof a==="string" && typeof b==="string" && a.toLowerCase()===b.toLowerCase();
const events = {
  open:"RequestOpened(bytes32,address)",
  cancel:"RequestCancelled(bytes32)",
  retry:"RequestRetried(bytes32,bytes32)",
  settlement:"IntentSettled(bytes32,address,bytes32,bytes32,bytes32,uint256)"
};
const pageSize = 16n;
const windowSize = 256n;
const candidateLimit = 8;

export async function recoveryAnchor(provider) {
  const block = await provider.request({method:"eth_getBlockByNumber",params:["latest",false]});
  if (!block?.hash || !block.number) throw Error("Recovery anchor unavailable");
  return {number:block.number,hash:block.hash};
}

// Check each block's transaction list as well as the event index. An incomplete index
// cannot turn a matching transaction into a silently empty page.
export async function discoverSolverTransaction(provider, scope, row, ethers) {
  const rpc = (method,params) => provider.request({method,params});
  const blockAt = (number,full=false) => rpc("eth_getBlockByNumber",[ethers.toQuantity(number),full]);
  const {anchor, scan} = row;
  if (!anchor) return {status:"SUBMISSION_UNKNOWN"};
  const action = row.kind==="settlement" ? "settlement" : row.action;
  const declaration = events[action];
  if (!declaration || !ethers.isHexString(anchor.hash,32) || !/^0x[0-9a-f]+$/i.test(anchor.number))
    throw Error("Invalid search scope");
  if (row.kind==="submission" && (!same(row.tx?.from,scope.wallet) || !same(row.tx?.to,scope.book)))
    throw Error("Recorded transaction differs from wallet scope");
  const base = BigInt(anchor.number);
  const pinned = await blockAt(base);
  if (!same(pinned?.hash,anchor.hash)) throw Error("Recovery anchor reorged");
  let last = base;
  let lastHash = anchor.hash;
  let found = [];
  if (scan) {
    last = BigInt(scan.last);
    if (last <= base || last > base+windowSize || !Array.isArray(scan.matches) || scan.matches.length>candidateLimit ||
        !scan.matches.every(hash=>ethers.isHexString(hash,32))) throw Error("Invalid recovery checkpoint");
    const checkpoint = await blockAt(last);
    if (!same(checkpoint?.hash,scan.hash)) throw Error("Recovery checkpoint reorged");
    lastHash = scan.hash;
    found = [...new Set(scan.matches)];
  }
  const finalized = await rpc("eth_getBlockByNumber",["finalized",false]);
  if (!ethers.isHexString(finalized?.hash,32) || !finalized.number) throw Error("Finalized head unavailable");
  const head = BigInt(finalized.number);
  if (head < last && scan) throw Error("Finalized head regressed");
  const cap = head < base+windowSize ? head : base+windowSize;
  const end = cap < last+pageSize ? cap : last+pageSize;
  const target = action==="settlement" ? scope.hub : scope.book;
  const topic = ethers.id(declaration);
  const identity = action==="settlement" ? row.digest : row.requestId;
  if (!ethers.isHexString(identity,32)) throw Error("Invalid order identity");
  const execute = action==="settlement" ? new ethers.Interface([`function execute(${ORDER},${ROUTE},bytes)`]) : null;
  if (end>last) {
    const logs = await rpc("eth_getLogs",[{address:target,topics:[topic,identity],
      fromBlock:ethers.toQuantity(last+1n),toBlock:ethers.toQuantity(end)}]);
    if (!Array.isArray(logs) || logs.length>candidateLimit) throw Error("Recovery event index unavailable or too many candidates");
    const logByTx = new Map();
    for (const log of logs) {
      if (log.removed || !same(log.address,target) || !same(log.topics?.[0],topic) || !same(log.topics?.[1],identity) ||
          !ethers.isHexString(log.transactionHash,32) || logByTx.has(log.transactionHash))
        throw Error("Inconsistent recovery event index");
      logByTx.set(log.transactionHash,log);
    }
    let receiptCount = 0;
    for (let height=last+1n;height<=end;height++) {
      const block = await blockAt(height,true);
      if (!ethers.isHexString(block?.hash,32) || block.number!==ethers.toQuantity(height) ||
          !same(block.parentHash,lastHash) || !Array.isArray(block.transactions) || block.transactions.length>2000)
        throw Error("Recovery block unavailable, oversized, or reorged");
      lastHash = block.hash;
      for (const [index,tx] of block.transactions.entries()) {
        if (!ethers.isHexString(tx?.hash,32) || !same(tx.blockHash,block.hash))
          throw Error("Incomplete transaction detail");
        const log = logByTx.get(tx.hash);
        if (log) {
          if (!same(log.blockHash,block.hash) || BigInt(log.blockNumber)!==height || BigInt(log.transactionIndex)!==BigInt(index))
            throw Error("Recovery log does not match its transaction block");
          logByTx.delete(tx.hash);
        }
        if (!same(tx.to,target) || tx.value!=="0x0") continue;
        let matches;
        if (execute) {
          try {
            const [order,route] = execute.decodeFunctionData("execute",tx.input);
            matches = same(order[0],scope.wallet) && String(order[1])===row.nonce && same(route[0],identity);
          } catch { matches = false; }
        } else matches = same(tx.from,scope.wallet) && same(tx.input,row.tx.data);
        if (!matches) continue;
        if (++receiptCount>candidateLimit) throw Error("Recovery receipt budget exceeded");
        if (tx.chainId && BigInt(tx.chainId)!==BigInt(scope.chainId)) throw Error("Recovery transaction chain mismatch");
        const receipt = await rpc("eth_getTransactionReceipt",[tx.hash]);
        if (!receipt || !same(receipt.transactionHash,tx.hash) || !same(receipt.blockHash,block.hash) ||
            BigInt(receipt.transactionIndex)!==BigInt(index) || !["0x0","0x1"].includes(receipt.status))
          throw Error("Recovery receipt evidence unavailable");
        const matching = receipt.logs?.filter(item=>same(item.address,target) &&
          same(item.topics?.[0],topic) && same(item.topics?.[1],identity));
        if (receipt.status==="0x0" && !log && matching?.length===0) continue;
        if (receipt.status!=="0x1" || !log || matching?.length!==1 ||
            matching[0].removed || !same(matching[0].transactionHash,tx.hash) ||
            !same(matching[0].blockHash,block.hash) ||
            matching[0].logIndex!==log.logIndex || matching[0].data!==log.data ||
            JSON.stringify(matching[0].topics)!==JSON.stringify(log.topics))
          throw Error("Missing or inconsistent recovery event");
        found.push(tx.hash);
        if (found.length>candidateLimit) throw Error("Too many recovery candidates");
      }
    }
    if (logByTx.size) throw Error("Recovery log transaction missing");
    if (!same((await blockAt(end))?.hash,lastHash)) throw Error("Recovery page reorged");
  }
  if (!same((await blockAt(head))?.hash,finalized.hash)) throw Error("Recovery finality changed");
  const checkpoint = end>last ? {last:String(end),hash:lastHash,matches:found} : scan;
  if (found.length>1) return {status:"AMBIGUOUS",scan:checkpoint};
  if (end<head) return {status:end===base+windowSize?"SEARCH_LIMIT":"SEARCHING",scan:checkpoint};
  return {status:"SUBMISSION_UNKNOWN",candidate:found[0],scan:checkpoint};
}
