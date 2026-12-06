import { inspectCompetition } from "./solver-competition.mjs";
import { readCompetitionAction } from "./solver-recovery.mjs";
import { readSettlementResult } from "./settlement-result.mjs";
import { discoverSolverTransaction } from "./solver-autorecovery.mjs";
import { ORDER, ROUTE } from "./signed-intent-order.mjs";

const same = (a,b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
const request = (provider, method, params = []) => provider.request({method,params});

export async function journalScope(provider, profile, ethers) {
  const [chain, accounts] = await Promise.all([request(provider,"eth_chainId"),request(provider,"eth_accounts")]);
  if (BigInt(chain) !== BigInt(profile.chainId) || !accounts?.[0]) throw Error("Connect the reviewed chain and wallet");
  const wallet = ethers.getAddress(accounts[0]);
  const book = ethers.getAddress(profile.quoteBook);
  const hub = ethers.getAddress(profile.hub);
  if (profile.status !== "READY" || !ethers.isHexString(profile.quoteBookRuntimeKeccak256,32) ||
      !ethers.isHexString(profile.hubRuntimeKeccak256,32)) throw Error("Deployment unavailable");
  return {wallet, book, hub, chainId:profile.chainId,
    key:["lqc.solver.v1",profile.chainId,wallet,book,hub,
      profile.quoteBookRuntimeKeccak256,profile.hubRuntimeKeccak256].join(":")};
}

export function createSolverJournal(storage, locks, ethers) {
  function read(scope) {
    const rows = JSON.parse(storage.getItem(scope.key) ?? "[]");
    if (!Array.isArray(rows) || rows.some(row => row.chainId !== scope.chainId ||
      !same(row.wallet,scope.wallet) || !ethers.isHexString(row.requestId,32) || !/^\d+$/.test(row.nonce)))
      throw Error("Local order history has an invalid scope");
    return rows;
  }
  function save(scope, rows) { storage.setItem(scope.key, JSON.stringify(rows)); }
  function lock(scope, work) {
    if (!locks?.request) throw Error("Browser transaction lock unavailable");
    return locks.request(scope.key,work);
  }
  return {
    read,
    submit(scope, draft, send, revalidate, options) {
      return lock(scope, async () => {
        const rows = read(scope);
        options?.assertReady?.();
        if (!same(draft.tx.from,scope.wallet) || !same(draft.tx.to,scope.book) || draft.chainId !== scope.chainId)
          throw Error("Wallet changed before submission");
        if (options?.requireClear && rows.some(row=>row.kind==="submission"&&!row.finalized&&!row.rejected))
          throw Error("An earlier submission is unresolved; check its status before sending");
        const nonce = String(draft.nonce);
        const conflicts = rows.filter(row => row.kind === "submission" && !row.rejected && row.submissionStatus !== "NOT_SUBMITTED" &&
          (row.nonce === nonce || row.requestId === draft.requestId));
        for (const previous of conflicts) {
          if (!previous.finalized) throw Error("An earlier submission is unresolved; check its status before sending");
          if (revalidate && !["CONFIRMED","CANCELLED","FAILED"].includes((await revalidate(previous)).status))
            throw Error("An earlier submission is no longer finalized");
        }
        const row = {kind:"submission", id:globalThis.crypto.randomUUID(), chainId:scope.chainId, wallet:scope.wallet,
          requestId:draft.requestId, nonce, action:draft.action, tx:draft.tx, anchor:draft.anchor};
        rows.push(row);
        save(scope,rows);
        try {
          row.hash = await send();
          save(scope,rows);
          return {...draft,hash:row.hash};
        } catch (error) {
          if (options?.isNotSubmitted?.(error)) {
            row.submissionStatus = "NOT_SUBMITTED";
            row.finalized = true;
            save(scope,rows);
          } else if (error?.code === 4001) { row.finalized = true; row.rejected = true; save(scope,rows); }
          throw error;
        }
      });
    },
    reconcile(scope, work) {
      return lock(scope, () => {
        const rows = read(scope);
        return work(rows, (id, fields) => {
          const row = rows.find(entry => entry.id === id);
          if (!row) throw Error("Order tracking entry is unavailable");
          Object.assign(row,fields);
          save(scope,rows);
        }, entry => {
          const row = {...entry,id:globalThis.crypto.randomUUID()};
          rows.push(row);
          save(scope,rows);
          return row.id;
        });
      });
    },
    trackSigned(scope, requestId, envelope, anchor) {
      return lock(scope, async () => {
        if (envelope.chainId !== scope.chainId || !same(envelope.order.user,scope.wallet) ||
            !same(envelope.verifyingContract,scope.hub)) throw Error("Signed order does not belong to this wallet");
        const rows = read(scope);
        if (!rows.some(row=>row.kind === "settlement" && row.digest === envelope.digest)) {
          rows.push({kind:"settlement", id:globalThis.crypto.randomUUID(), chainId:scope.chainId,wallet:scope.wallet,
            requestId,nonce:String(envelope.order.nonce),digest:envelope.digest,anchor});
          save(scope,rows);
        }
      });
    },
    update(scope, id, fields) {
      return lock(scope, async () => {
        const rows = read(scope);
        const row = rows.find(entry=>entry.id===id);
        if (!row) throw Error("Order tracking entry is unavailable");
        Object.assign(row,fields);
        save(scope,rows);
      });
    },
  };
}

export async function inspectTrackedOrder(provider, profile, row, overrideHash, ethers) {
  const scope = await journalScope(provider,profile,ethers);
  if (row.chainId !== scope.chainId || !same(row.wallet,scope.wallet)) throw Error("Order belongs to another wallet");
  const recordedHash = overrideHash || row.replacementHash || row.hash;
  if (!recordedHash && !row.rejected && row.anchor) {
    const search = await discoverSolverTransaction(provider,scope,row,ethers);
    if ((await journalScope(provider,profile,ethers)).key !== scope.key) throw Error("Wallet changed during recovery");
    if (search.candidate) {
      const verified = await inspectTrackedOrder(provider,profile,{...row,anchor:undefined},search.candidate,ethers);
      if (!["CONFIRMED","CANCELLED"].includes(verified.status)) throw Error("Recovered transaction did not verify");
      return {...verified,scan:search.scan};
    }
    return search;
  }
  const hash = recordedHash;
  if (hash && !ethers.isHexString(hash,32)) throw Error("Invalid transaction hash");
  // A local rejected flag describes the wallet prompt only.
  if (!hash && row.rejected) return {status:"REJECTED"};
  if (row.kind === "submission") {
    if (!hash) {
      const result = await inspectCompetition(provider,profile,row.requestId,ethers).catch(error => {
        if (error.message === "Competition unavailable") return null;
        throw error;
      });
      if (result && (!same(result.request.user,scope.wallet) || String(result.request.nonce)!==row.nonce))
        throw Error("Order identity mismatch");
      return {status:"SUBMISSION_UNKNOWN",phase:result?.phase};
    }
    if (!same(row.tx.from,scope.wallet) || !same(row.tx.to,scope.book)) throw Error("Stored transaction scope mismatch");
    let cancelled = false;
    if (row.hash && !same(row.hash,hash)) {
      const [old, replacement] = await Promise.all([row.hash,hash].map(id=>request(provider,"eth_getTransactionByHash",[id])));
      if (!replacement || !same(replacement.hash,hash) || !same(replacement.from,scope.wallet)) throw Error("Replacement transaction is unavailable");
      const matchingOld = old && same(old.hash,row.hash) && same(old.from,scope.wallet) &&
        same(old.to,scope.book) && same(old.input,row.tx.data) && old.value==="0x0";
      const originalNonce = row.walletNonce ?? (matchingOld ? old.nonce : undefined);
      if (!originalNonce || BigInt(originalNonce)!==BigInt(replacement.nonce)) throw Error("Replacement wallet nonce is unproven");
      cancelled = same(replacement.to,scope.wallet) && replacement.input==="0x" && replacement.value==="0x0";
      if (cancelled) {
        const receipt = await request(provider,"eth_getTransactionReceipt",[hash]);
        if (!receipt) return {status:"PENDING"};
        const [head,block] = await Promise.all([
          request(provider,"eth_getBlockByNumber",["finalized",false]),
          request(provider,"eth_getBlockByNumber",[receipt.blockNumber,false]),
        ]);
        if (!head?.hash || BigInt(head.number)<BigInt(receipt.blockNumber)) return {status:"PENDING"};
        if (!same(receipt.transactionHash,hash) || !same(replacement.blockHash,block?.hash) ||
            !same(receipt.blockHash,block?.hash) || !same(block.transactions?.[Number(BigInt(receipt.transactionIndex))],hash))
          throw Error("Cancellation block changed");
        const anchor = await request(provider,"eth_getBlockByNumber",[head.number,false]);
        if (!same(anchor?.hash,head.hash) || (await journalScope(provider,profile,ethers)).key !== scope.key)
          throw Error("Cancellation finality changed");
        if (!["0x0","0x1"].includes(receipt.status)) throw Error("Cancellation status unavailable");
        return {status:receipt.status==="0x1"?"CANCELLED":"FAILED",hash,walletNonce:replacement.nonce};
      }
    }
    const result = await readCompetitionAction(provider,{...row,hash},ethers);
    if (result.status==="CONFIRMED") {
      const detail = new ethers.Interface(["function requestDetails(bytes32) view returns(tuple(address user,address tokenIn,address tokenOut,address recipient,uint256 nonce,uint256 amountIn,uint256 minimum,uint256 close,uint256 deadline))"]);
      const at = {blockHash:result.blockHash,requireCanonical:true};
      const runtime = await request(provider,"eth_getCode",[scope.book,at]);
      if (ethers.keccak256(runtime)!==profile.quoteBookRuntimeKeccak256) throw Error("Recovered QuoteBook runtime mismatch");
      const raw = await request(provider,"eth_call",[{to:scope.book,data:detail.encodeFunctionData("requestDetails",[result.next ?? row.requestId])},at]);
      const [order] = detail.decodeFunctionResult("requestDetails",raw);
      if (!same(order.user,scope.wallet) || String(order.nonce)!==row.nonce)
        throw Error("Recovered order nonce or wallet mismatch");
    }
    const tx = await request(provider,"eth_getTransactionByHash",[hash]);
    const matches = tx && same(tx.hash,hash) && same(tx.from,scope.wallet) && same(tx.to,scope.book) &&
      same(tx.input,row.tx.data) && tx.value==="0x0";
    if (overrideHash && !tx) return {status:"PENDING"};
    if (tx && !matches) throw Error("Transaction does not match the recorded order");
    if ((await journalScope(provider,profile,ethers)).key !== scope.key) throw Error("Wallet changed during recovery");
    return {...result,status:row.action==="cancel" && result.status==="CONFIRMED"?"CANCELLED":result.status,
      hash,walletNonce:matches ? tx.nonce : undefined};
  }
  if (row.kind !== "settlement") throw Error("Unsupported order tracking entry");
  const listing = await inspectCompetition(provider,profile,row.requestId,ethers);
  if (!same(listing.request.user,scope.wallet) || String(listing.request.nonce)!==row.nonce ||
      !same(listing.selected?.route.intentHash,row.digest)) throw Error("Signed order identity mismatch");
  if (!hash) return {status:listing.phase==="CANCELLED"?"CANCELLED":listing.phase==="EXPIRED"?"EXPIRED":"SIGNED", phase:listing.phase};
  const tx = await request(provider,"eth_getTransactionByHash",[hash]);
  if (!tx) return {status:"PENDING"};
  const abi = new ethers.Interface([`function execute(${ORDER},${ROUTE},bytes)`]);
  const [, , signature] = abi.decodeFunctionData("execute",tx.input);
  const {order,route} = listing.selected;
  const winnerProfile = {...profile,solver:order.selectedSolver,adapter:order.adapter};
  const envelope = {order,route,signature,digest:row.digest,chainId:scope.chainId,verifyingContract:scope.hub};
  const result = await readSettlementResult(provider,winnerProfile,envelope,hash,ethers);
  if ((await journalScope(provider,profile,ethers)).key !== scope.key) throw Error("Wallet changed during recovery");
  return {...result,hash,decimals:listing.outDecimals};
}
