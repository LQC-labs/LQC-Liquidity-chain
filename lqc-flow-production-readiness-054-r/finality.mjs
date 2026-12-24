import assert from "node:assert/strict";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import {evidenceCache} from "../lqc-flow-production-readiness-054-l/proofs.mjs";

export async function reconcileFinalized({controller,lease,engine,verifier,submitted,job,check}){
  assert.ok(submitted,"MISSING_SUBMISSION");
  const header=engine.header(submitted.Height);
  assert.equal(await verifier.read("remoteFinality","isFinalized",engine.id,submitted.Height,header.hash),true,"FINALITY_HOLD");
  const block=engine.receipts.filter(row=>row.Height===submitted.Height);
  const index=block.findIndex(row=>row.Hash===submitted.Hash);
  assert.ok(index>=0,"MISSING_RECEIPT");
  const proof=evidenceCache().evidence(engine.id,header.raw,block,index);
  const tx=ethers.Transaction.from(block[index].Raw);
  const encoded=ethers.decodeRlp(block[index].Encoded);
  assert.equal(encoded[0],"0x01");
  assert.equal(tx.hash,submitted.Hash);
  assert.equal(tx.chainId,BigInt(engine.id));
  await check({tx,logs:encoded[3],header,proof});
  const state=controller.snapshot().chains.find(row=>row.chain===engine.id);
  controller.recordNode(lease,{chain:engine.id,height:submitted.Height,block:header.hash,descendsFrom:state.block,
    scope:"LOCAL_PARLIA_CUTOVER"});
  const nonce=Number(await engine.vm.nonce(tx.from));
  assert.ok(nonce>tx.nonce);
  assert.equal(controller.reconcile(lease,{id:job,chain:engine.id,hash:tx.hash,actor:tx.from.toLowerCase(),
    nonce:tx.nonce,accountNonceLowerBound:nonce,height:submitted.Height,block:header.hash,finalityAnchor:header.hash,
    scope:"LOCAL_PARLIA_CUTOVER",status:1}),"CONFIRMED");
  return {hash:tx.hash,block:header.hash,height:submitted.Height,gas:submitted.GasUsed,
    stateRoot:ethers.decodeRlp(header.raw)[3],receiptProof:ethers.keccak256(ethers.concat(proof.receiptNodes)),
    state:"CONFIRMED",witnessTip:engine.height};
}
