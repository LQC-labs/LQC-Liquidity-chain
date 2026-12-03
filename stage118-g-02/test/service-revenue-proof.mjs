// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as e from '../../dex/node_modules/ethers/lib.esm/index.js';
import {encodeHeader,encodeReceipt} from '../../lqc-system-e2e-32-stage118-e-01/indexed-trie.mjs';
import {proofAt} from '../../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';

const endpoint=process.argv[2];
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const node=new e.JsonRpcProvider(endpoint,97,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
const rpc=(method,params=[])=>node.send(method,params);
const artifact=(name,file=name)=>JSON.parse(readFileSync(new URL('../out/'+file+'.sol/'+name+'.json',import.meta.url)));
const wait=async tx=>{const receipt=await (await tx).wait();assert.equal(receipt.status,1);return receipt;};
try {
    assert.equal(await rpc('eth_chainId'),'0x61');
    assert.match(await rpc('web3_clientVersion'),/anvil/i);
    const signer=await node.getSigner(0);
    async function deploy(name,args=[],file=name) {
        const a=artifact(name,file);
        const c=await new e.ContractFactory(a.abi,a.bytecode.object,signer).deploy(...args);
        await wait(c.deploymentTransaction());return c;
    }
    const emitter=await deploy('RevenueEmitterFixture',[],'ServiceRevenueProof.t');
    const token=await deploy('MockERC20',['Fixture','FIX']);
    const verifier=await deploy('LQCServiceRevenueProof',[emitter.target,e.keccak256(await node.getCode(emitter.target)),97,e.id('local fixture only'),2]);
    const tx=await wait(emitter.emitRevenue(7,token.target,100,{type:0}));
    const receipt=await rpc('eth_getTransactionReceipt',[tx.hash]);
    const block=await rpc('eth_getBlockByNumber',[receipt.blockNumber,false]);
    assert.deepEqual(block.transactions,[tx.hash]);
    const rawTx=await rpc('eth_getRawTransactionByHash',[tx.hash]);
    const rawReceipt=encodeReceipt(receipt);
    const logIndex=receipt.logs.findIndex(l=>l.topics[0]===emitter.interface.getEvent('ServiceRevenueReceived').topicHash);
    assert.equal(logIndex,0);
    const proof={height:receipt.blockNumber,txIndex:0,logIndex,header:encodeHeader(block),transaction:rawTx,receipt:rawReceipt,
        transactionNodes:proofAt([rawTx],0),receiptNodes:proofAt([rawReceipt],0)};
    await rpc('anvil_mine',['0x2']);
    const v=await verifier.verify(proof);
    const expected=e.keccak256(e.AbiCoder.defaultAbiCoder().encode(['uint256','bytes32','uint256'],[97,tx.hash,logIndex]));
    assert.equal(v.id,expected);assert.equal(v.transactionHash,tx.hash);
    assert.equal(v.project,7n);assert.equal(v.asset.toLowerCase(),token.target.toLowerCase());
    assert.equal(v.gross,100n);assert.equal(v.blockHash,block.hash);
    await assert.rejects(verifier.verify({...proof,transaction:'0x01'}));
    await assert.rejects(verifier.verify({...proof,receipt:'0x01'}));
    await assert.rejects(verifier.verify({...proof,header:'0x01'}));
    await assert.rejects(verifier.verify({...proof,txIndex:1}));
    await assert.rejects(verifier.verify({...proof,logIndex:1}));
    console.log(JSON.stringify({stage:'118-I-01.4.2-A-FIX-02',status:'PASS',positiveInclusion:1,negativeCases:5,scope:'Anvil event fixture; no real fee or Ledger binding'}));
} finally {node.destroy();}
