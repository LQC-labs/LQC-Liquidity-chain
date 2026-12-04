// SPDX-License-Identifier: MIT
import {Interface,getAddress,keccak256,toQuantity} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {requestWitnessBundle,verifyWitnessBundle} from '../a06-6-1/witness-client.mjs';

const abi=new Interface(['function payoutEpoch() view returns (uint256)']);
const serial=value=>JSON.stringify(value,(_key,item)=>typeof item==='bigint'?String(item):item);
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/i.test(value);

export function createLocalFinanceCutover({store,lease,rpc,witness,policy,endpoints,pins}) {
  if(rpc===witness)throw Error('Two RPC views required');
  const {genesisHash,vaultRuntimeHash}=pins;
  const vault=getAddress(pins.vault),finance=getAddress(pins.finance),batch=getAddress(pins.batch);
  const floor=BigInt(pins.firstNonce);
  if(floor<0n||policy.scope!==`31337:${vault.toLowerCase()}:${genesisHash}`||!hash(vaultRuntimeHash))
    throw Error('Invalid Finance cutover pins');
  const binding=serial({vault,finance,batch,floor,genesisHash,vaultRuntimeHash});
  async function paired(method,params) {
    const [a,b]=await Promise.all([rpc(method,params),witness(method,params)]);
    if(serial(a)!==serial(b))throw Error('Cutover RPC disagreement');
    return a;
  }
  async function inspect() {
    const [chain,genesis,block]=await Promise.all([
      paired('eth_chainId',[]),paired('eth_getBlockByNumber',['0x0',false]),
      paired('eth_getBlockByNumber',['finalized',false]),
    ]);
    if(chain!=='0x7a69'||genesis.hash!==genesisHash||!hash(block?.hash))throw Error('Cutover chain or finality mismatch');
    const at={blockHash:block.hash,requireCanonical:true};
    const [code,epochResult,finalNonce,latestNonce,pendingNonce]=await Promise.all([
      paired('eth_getCode',[vault,at]),paired('eth_call',[{to:vault,data:abi.encodeFunctionData('payoutEpoch')},at]),
      paired('eth_getTransactionCount',[finance,at]),paired('eth_getTransactionCount',[finance,'latest']),
      paired('eth_getTransactionCount',[finance,'pending']),
    ]);
    if(keccak256(code)!==vaultRuntimeHash)throw Error('Wrong cutover Vault runtime');
    const [epoch]=abi.decodeFunctionResult('payoutEpoch',epochResult);
    return {block,epoch,finalNonce:BigInt(finalNonce),latestNonce:BigInt(latestNonce),pendingNonce:BigInt(pendingNonce)};
  }
  function inventory(state,tip) {
    const rows=[...state.financeTransactions?.values()??[]].sort((a,b)=>Number(BigInt(a.tx.nonce)-BigInt(b.tx.nonce)));
    let nonce=floor;
    for(const row of rows){
      const tx=row.tx;
      if(row.chainId!==31337||getAddress(tx.from)!==finance||getAddress(tx.to)!==batch||
        BigInt(tx.nonce)!==nonce++||!hash(row.hash))throw Error('Finance nonce inventory gap');
      if(!['FINALIZED_APPROVAL','FINALIZED_REVERT','CONFLICT_CLOSED'].includes(row.status))
        throw Error('Unresolved Finance nonce');
    }
    if(tip.finalNonce!==nonce||tip.latestNonce!==nonce||tip.pendingNonce!==nonce)
      throw Error('Unknown or unfinalized Finance nonce');
    return rows;
  }
  return Object.freeze({
    async freeze(expectedEpoch) {
      const tip=await inspect();
      if(tip.epoch!==BigInt(expectedEpoch))throw Error('Old epoch not finalized');
      store.mutate(lease,'finance-cutover',state=>{
        if(state.financeCutover)throw Error('Cutover already frozen');
        state.financeCutover={binding,status:'FROZEN',epoch:String(tip.epoch),blockHash:tip.block.hash,
          blockNumber:tip.block.number,generation:lease.generation,token:lease.token,checkpoint:lease.checkpoint};
      });
    },
    async review() {
      const before=store.load();
      const cutover=before.state.financeCutover;
      if(!cutover||cutover.generation!==lease.generation||cutover.checkpoint!==lease.checkpoint||cutover.binding!==binding)throw Error('Cutover pin mismatch or not frozen');
      const tip=await inspect();
      if(tip.epoch<=BigInt(cutover.epoch)||BigInt(tip.block.number)<=BigInt(cutover.blockNumber))
        throw Error('New epoch not finalized');
      const rows=inventory(before.state,tip);
      for(const row of rows){
        const conflict=row.status==='CONFLICT_CLOSED';
        const evidence=conflict?row.conflict:row.receipt;
        const txHash=conflict?evidence?.replacementHash:evidence?.hash;
        if(!hash(txHash)||(conflict&&!row.confirmation))throw Error('Finance terminal evidence missing');
        const number=toQuantity(BigInt(conflict?evidence.blockNumber:evidence.number));
        const [receipt,body]=await Promise.all([
          paired('eth_getTransactionReceipt',[txHash]),paired('eth_getBlockByNumber',[number,true]),
        ]);
        const tx=body?.transactions[Number(BigInt(receipt?.transactionIndex??-1))];
        const matches=conflict
          ? tx?.to===evidence.replacement.to&&tx?.input===evidence.replacement.data&&BigInt(tx.value)===BigInt(evidence.replacement.value)
          : tx?.to?.toLowerCase()===batch.toLowerCase()&&tx.input===row.tx.data&&BigInt(tx.value)===BigInt(row.tx.value);
        const expectedStatus=conflict?evidence.execution:row.status==='FINALIZED_APPROVAL'?'0x1':'0x0';
        if(BigInt(number)>BigInt(tip.block.number)||receipt?.transactionHash!==txHash||
          receipt.blockHash!==evidence.blockHash||body?.hash!==evidence.blockHash||
          receipt.status!==expectedStatus||tx?.hash!==txHash||!matches||
          tx.from.toLowerCase()!==finance.toLowerCase()||BigInt(tx.nonce)!==BigInt(row.tx.nonce))
          throw Error('Finance terminal canonical evidence mismatch');
      }
      const observed=await requestWitnessBundle(endpoints);
      const [frozenBlock,rechecked]=await Promise.all([
        paired('eth_getBlockByNumber',[cutover.blockNumber,false]),inspect(),
      ]);
      if(frozenBlock?.hash!==cutover.blockHash||serial(tip)!==serial(rechecked))throw Error('Cutover chain view changed');
      return store.mutate(lease,'finance-cutover',(state,{consume})=>{
        if(store.load().revision!==before.revision)throw Error('Finance inventory changed during review');
        const checkpoint=verifyWitnessBundle(policy,observed);
        if(checkpoint.version!==lease.version||checkpoint.sha256!==lease.checkpoint)throw Error('Cutover witness changed');
        consume('finance-cutover-review',observed.nonce);
        return state.financeCutover={...state.financeCutover,status:'REVIEW_ONLY',
          review:{epoch:String(tip.epoch),blockHash:tip.block.hash,blockNumber:tip.block.number,nonceCount:rows.length,
            activation:'BLOCKED_NO_ATOMIC_WITNESS_COORDINATION'}};
      });
    },
  });
}
