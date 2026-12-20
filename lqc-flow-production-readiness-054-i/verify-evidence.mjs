import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import {proofAt} from "../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs";

const read=file=>JSON.parse(readFileSync(new URL(file,import.meta.url)));
const proof=read("PARLIA-EVIDENCE.json");
const result=read("RESULT.json");
const ledger=result.accounting;
const empty=ethers.keccak256("0x80");
const number=hex=>hex==="0x"?0n:BigInt(hex);
const measured=new Map(result.transactions.map(row=>[row.hash,row]));
assert.equal(measured.size,result.transactions.length);
for(const chain of [97,31337]){
  const data=proof[chain];
  let previous=data.checkpoint.hash;
  let finalized=497;
  for(const item of data.records){
    const fields=ethers.decodeRlp(item.Header);
    assert.equal(fields[0],previous,"continuous parent");
    assert.equal(ethers.keccak256(item.Header),item.Hash);
    assert.equal(Number(number(fields[8])),item.Height);
    const extra=fields[12];
    const split=ethers.dataLength(extra)-65;
    const signature=ethers.Signature.from({r:ethers.dataSlice(extra,split,split+32),
      s:ethers.dataSlice(extra,split+32,split+64),yParity:Number(number(ethers.dataSlice(extra,split+64)))});
    const unsigned=[ethers.toBeHex(chain),...fields];
    unsigned[13]=ethers.dataSlice(extra,0,split);
    const signer=ethers.recoverAddress(ethers.keccak256(ethers.encodeRlp(unsigned)),signature);
    assert.equal(signer.toLowerCase(),fields[2],"correct Parlia chain seal domain");
    assert.ok(item.Finalized>=finalized&&item.Finalized<=item.Height);
    finalized=item.Finalized;
    const receipts=data.receipts.filter(receipt=>receipt.Height===item.Height);
    const txs=receipts.map(row=>row.Raw);
    const raws=receipts.map(row=>row.Encoded);
    let cumulative=0n;
    for(const [i,row] of receipts.entries()){
      const tx=ethers.Transaction.from(row.Raw);
      const label=measured.get(row.Hash);
      assert.equal(tx.chainId,BigInt(chain));
      assert.equal(tx.hash,row.Hash);
      assert.ok(label);
      assert.equal(label.gas,row.GasUsed);
      assert.equal(label.limit,Number(tx.gasLimit));
      assert.ok(BigInt(row.GasUsed)<=tx.gasLimit&&tx.gasLimit<=16_777_216n);
      assert.ok((row.Logs??[]).every(log=>log.blockHash===item.Hash));
      const receipt=ethers.decodeRlp(row.Encoded);
      assert.equal(number(receipt[0]),1n);
      cumulative+=BigInt(row.GasUsed);
      assert.equal(number(receipt[1]),cumulative);
      assert.equal(ethers.keccak256(proofAt(txs,i)[0]),fields[4]);
      assert.equal(ethers.keccak256(proofAt(raws,i)[0]),fields[5]);
      measured.delete(row.Hash);
    }
    assert.equal(number(fields[10]),cumulative);
    if(receipts.length===0) assert.deepEqual([fields[4],fields[5]],[empty,empty]);
    previous=item.Hash;
  }
  assert.ok(data.elected.every(row=>Object.keys(row).join(",")==="address,publicKey"));
}
assert.equal(measured.size,0);
assert.equal(BigInt(ledger.costWei)+BigInt(ledger.returnedWei),BigInt(ledger.reservedWei));
assert.equal(BigInt(result.transactions.find(row=>row.hash===ledger.execution).gas)*2_000_000_000n,BigInt(ledger.costWei));
assert.equal(ledger.sourceEscrow,"0");
assert.equal(ledger.solverExposure,"0");
assert.equal(ledger.reserve[0],"0");
console.log("Verified both Parlia chains, 90 transaction and receipt proofs, signed gas bounds, and settlement ledger totals.");
